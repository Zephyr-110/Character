#!/usr/bin/env node
/**
 * Offline incremental 2.5D portrait layer generator for Echo.
 *
 * Splits static character portraits (`public/portraits/<id>.webp`) into:
 *   - `<id>.fg.webp`: de-fringed foreground subject cutout (largest connected component)
 *   - `<id>.bg.webp`: deterministically inpainted clean static background (Pull-Push pyramid)
 *
 * Keeps Echo's production package.json lean — install the two optional dev tools once
 * in any temporary folder or globally when splitting new portraits:
 *   npm install --no-save @huggingface/transformers sharp
 *
 * Usage:
 *   node scripts/split-portraits.mjs                 # incremental: only new/unsplit portraits
 *   node scripts/split-portraits.mjs mio tangli      # split specific character IDs
 *   node scripts/split-portraits.mjs --force         # re-split all portraits
 */

import { existsSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

let sharp, AutoModel, AutoProcessor, RawImage, env
try {
  ;({ default: sharp } = await import('sharp'))
  ;({ AutoModel, AutoProcessor, RawImage, env } = await import('@huggingface/transformers'))
} catch {
  console.error('Missing optional offline matting tools. Install them once with:')
  console.error('  npm install --no-save @huggingface/transformers sharp')
  process.exit(1)
}

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const portraitsDir = join(root, 'public', 'portraits')

env.allowLocalModels = true
env.cacheDir = join(root, '.echo-local', 'matting-cache')
env.remoteHost = process.env.HF_ENDPOINT || 'https://hf-mirror.com/'

function dilateMask(mask, w, h, radius) {
  const tmp = new Uint8Array(w * h)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let count = 0
    for (let x = 0; x <= Math.min(radius, w - 1); x++) count += mask[row + x]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = count > 0 ? 1 : 0
      const rem = x - radius
      const add = x + radius + 1
      if (rem >= 0) count -= mask[row + rem]
      if (add < w) count += mask[row + add]
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0
    for (let y = 0; y <= Math.min(radius, h - 1); y++) count += tmp[y * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = count > 0 ? 1 : 0
      const rem = y - radius
      const add = y + radius + 1
      if (rem >= 0) count -= tmp[rem * w + x]
      if (add < h) count += tmp[add * w + x]
    }
  }
  return out
}

function inpaintBackground(rgba, w, h, holeMask) {
  const n = w * h
  const levels = []
  const r0 = new Float32Array(n)
  const g0 = new Float32Array(n)
  const b0 = new Float32Array(n)
  const w0 = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (!holeMask[i]) {
      r0[i] = rgba[i * 4]
      g0[i] = rgba[i * 4 + 1]
      b0[i] = rgba[i * 4 + 2]
      w0[i] = 1
    }
  }
  levels.push({ w, h, r: r0, g: g0, b: b0, wt: w0 })

  while (levels[levels.length - 1].w > 2 && levels[levels.length - 1].h > 2) {
    const prev = levels[levels.length - 1]
    const nw = Math.max(1, Math.ceil(prev.w / 2))
    const nh = Math.max(1, Math.ceil(prev.h / 2))
    const nr = new Float32Array(nw * nh)
    const ng = new Float32Array(nw * nh)
    const nb = new Float32Array(nw * nh)
    const nwt = new Float32Array(nw * nh)
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let sr = 0, sg = 0, sb = 0, sw = 0
        for (let dy = 0; dy < 2; dy++) {
          const py = Math.min(prev.h - 1, y * 2 + dy)
          for (let dx = 0; dx < 2; dx++) {
            const px = Math.min(prev.w - 1, x * 2 + dx)
            const idx = py * prev.w + px
            const wt = prev.wt[idx]
            if (wt > 0) {
              sr += prev.r[idx] * wt
              sg += prev.g[idx] * wt
              sb += prev.b[idx] * wt
              sw += wt
            }
          }
        }
        const oi = y * nw + x
        if (sw > 1e-6) {
          nr[oi] = sr / sw
          ng[oi] = sg / sw
          nb[oi] = sb / sw
          nwt[oi] = Math.min(1, sw * 0.25)
        }
      }
    }
    levels.push({ w: nw, h: nh, r: nr, g: ng, b: nb, wt: nwt })
  }

  const top = levels[levels.length - 1]
  let avgR = 20, avgG = 24, avgB = 42, avgW = 0
  for (let i = 0; i < top.w * top.h; i++) {
    if (top.wt[i] > 0) {
      avgR += top.r[i] * top.wt[i]
      avgG += top.g[i] * top.wt[i]
      avgB += top.b[i] * top.wt[i]
      avgW += top.wt[i]
    }
  }
  if (avgW > 0) { avgR /= avgW; avgG /= avgW; avgB /= avgW }
  for (let i = 0; i < top.w * top.h; i++) {
    if (top.wt[i] <= 1e-6) {
      top.r[i] = avgR; top.g[i] = avgG; top.b[i] = avgB; top.wt[i] = 1
    }
  }

  for (let lv = levels.length - 2; lv >= 0; lv--) {
    const cur = levels[lv]
    const par = levels[lv + 1]
    for (let y = 0; y < cur.h; y++) {
      const py = (y + 0.5) * 0.5 - 0.5
      const y0 = Math.max(0, Math.min(par.h - 1, Math.floor(py)))
      const y1 = Math.min(par.h - 1, y0 + 1)
      const fy = Math.max(0, Math.min(1, py - y0))
      for (let x = 0; x < cur.w; x++) {
        const oi = y * cur.w + x
        if (cur.wt[oi] >= 0.999) continue
        const px = (x + 0.5) * 0.5 - 0.5
        const x0 = Math.max(0, Math.min(par.w - 1, Math.floor(px)))
        const x1 = Math.min(par.w - 1, x0 + 1)
        const fx = Math.max(0, Math.min(1, px - x0))
        const i00 = y0 * par.w + x0
        const i10 = y0 * par.w + x1
        const i01 = y1 * par.w + x0
        const i11 = y1 * par.w + x1
        const bilerp = arr =>
          (arr[i00] * (1 - fx) + arr[i10] * fx) * (1 - fy) +
          (arr[i01] * (1 - fx) + arr[i11] * fx) * fy
        const wCur = cur.wt[oi]
        cur.r[oi] = cur.r[oi] * wCur + bilerp(par.r) * (1 - wCur)
        cur.g[oi] = cur.g[oi] * wCur + bilerp(par.g) * (1 - wCur)
        cur.b[oi] = cur.b[oi] * wCur + bilerp(par.b) * (1 - wCur)
        cur.wt[oi] = 1
      }
    }
  }

  const rBuf = new Float32Array(r0)
  const gBuf = new Float32Array(g0)
  const bBuf = new Float32Array(b0)
  for (let pass = 0; pass < 8; pass++) {
    for (let y = 1; y < h - 1; y++) {
      const row = y * w
      for (let x = 1; x < w - 1; x++) {
        const i = row + x
        if (!holeMask[i]) continue
        rBuf[i] = (r0[i - 1] + r0[i + 1] + r0[i - w] + r0[i + w]) * 0.25
        gBuf[i] = (g0[i - 1] + g0[i + 1] + g0[i - w] + g0[i + w]) * 0.25
        bBuf[i] = (b0[i - 1] + b0[i + 1] + b0[i - w] + b0[i + w]) * 0.25
      }
    }
    r0.set(rBuf); g0.set(gBuf); b0.set(bBuf)
  }

  const out = Buffer.allocUnsafe(w * h * 4)
  for (let i = 0; i < n; i++) {
    const o = i * 4
    if (holeMask[i]) {
      out[o] = Math.max(0, Math.min(255, Math.round(r0[i])))
      out[o + 1] = Math.max(0, Math.min(255, Math.round(g0[i])))
      out[o + 2] = Math.max(0, Math.min(255, Math.round(b0[i])))
    } else {
      out[o] = rgba[o]
      out[o + 1] = rgba[o + 1]
      out[o + 2] = rgba[o + 2]
    }
    out[o + 3] = 255
  }
  return out
}

function keepMainSubject(alpha, w, h) {
  const n = w * h
  const binary = new Uint8Array(n)
  for (let i = 0; i < n; i++) binary[i] = alpha[i] >= 128 ? 1 : 0

  const labels = new Int32Array(n)
  const areas = [0]
  const queue = new Int32Array(n)
  let nextLabel = 1

  for (let i = 0; i < n; i++) {
    if (!binary[i] || labels[i]) continue
    const label = nextLabel++
    let head = 0, tail = 0, area = 0
    queue[tail++] = i
    labels[i] = label
    while (head < tail) {
      const cur = queue[head++]
      area++
      const x = cur % w
      const y = (cur - x) / w
      if (x > 0 && binary[cur - 1] && !labels[cur - 1]) { labels[cur - 1] = label; queue[tail++] = cur - 1 }
      if (x + 1 < w && binary[cur + 1] && !labels[cur + 1]) { labels[cur + 1] = label; queue[tail++] = cur + 1 }
      if (y > 0 && binary[cur - w] && !labels[cur - w]) { labels[cur - w] = label; queue[tail++] = cur - w }
      if (y + 1 < h && binary[cur + w] && !labels[cur + w]) { labels[cur + w] = label; queue[tail++] = cur + w }
    }
    areas.push(area)
  }

  let bestLabel = 0, bestArea = 0
  for (let l = 1; l < areas.length; l++) {
    if (areas[l] > bestArea) { bestArea = areas[l]; bestLabel = l }
  }
  if (!bestLabel) return new Uint8Array(alpha)

  const keptCore = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (labels[i] === bestLabel) keptCore[i] = 1
  }
  const keepZone = dilateMask(keptCore, w, h, 5)
  const cleaned = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (!keepZone[i]) { cleaned[i] = 0; continue }
    let a = alpha[i]
    if (a < 26) a = 0
    else if (a < 96) a = Math.round(((a - 26) / 70) * 96)
    else if (a > 246) a = 255
    cleaned[i] = a
  }
  return cleaned
}

function buildForegroundRgba(rgba, alpha, w, h) {
  const out = Buffer.allocUnsafe(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    const o = i * 4
    out[o] = rgba[o]
    out[o + 1] = rgba[o + 1]
    out[o + 2] = rgba[o + 2]
    out[o + 3] = alpha[i]
  }
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x
      const a = out[i * 4 + 3]
      if (a === 0 || a >= 215) continue
      let sr = 0, sg = 0, sb = 0, sw = 0
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const ni = (y + dy) * w + (x + dx)
          if (out[ni * 4 + 3] >= 220) {
            sr += rgba[ni * 4]
            sg += rgba[ni * 4 + 1]
            sb += rgba[ni * 4 + 2]
            sw += 1
          }
        }
      }
      if (sw > 0) {
        const mix = (1 - a / 215) * 0.65
        const o = i * 4
        out[o] = Math.round(rgba[o] * (1 - mix) + (sr / sw) * mix)
        out[o + 1] = Math.round(rgba[o + 1] * (1 - mix) + (sg / sw) * mix)
        out[o + 2] = Math.round(rgba[o + 2] * (1 - mix) + (sb / sw) * mix)
      }
    }
  }
  return out
}

const rawArgs = process.argv.slice(2)
const force = rawArgs.includes('--force')
const explicitIds = rawArgs.filter(a => !a.startsWith('-'))

const allFiles = (await readdir(portraitsDir))
  .filter(n => n.endsWith('.webp') && !/\.(fg|bg|thumb)\.webp$/i.test(n))
  .map(n => n.replace(/\.webp$/i, ''))
  .sort()

const targets = (explicitIds.length ? explicitIds : allFiles).filter(id => {
  if (force || explicitIds.length) return true
  return !(existsSync(join(portraitsDir, `${id}.fg.webp`)) && existsSync(join(portraitsDir, `${id}.bg.webp`)))
})

if (!targets.length) {
  console.log('All portraits already have 2.5D layers. Pass --force or specific IDs to regenerate.')
  process.exit(0)
}

console.log(`Splitting ${targets.length} portrait(s) with briaai/RMBG-1.4 ...`)
const modelId = 'briaai/RMBG-1.4'
let model
try {
  model = await AutoModel.from_pretrained(modelId, { config: { model_type: 'custom' }, dtype: 'q8' })
} catch {
  model = await AutoModel.from_pretrained(modelId, { config: { model_type: 'custom' }, dtype: 'fp32' })
}
const processor = await AutoProcessor.from_pretrained(modelId, {
  config: {
    do_normalize: true,
    do_pad: false,
    do_rescale: true,
    do_resize: true,
    image_mean: [0.5, 0.5, 0.5],
    feature_extractor_type: 'ImageFeatureExtractor',
    image_std: [1, 1, 1],
    resample: 2,
    rescale_factor: 0.00392156862745098,
    size: { width: 1024, height: 1024 },
  },
})

const FEATURED_IDS = new Set(['mio', 'lu', 'syl', 'tangli', 'seven'])

for (const id of targets) {
  const inputPath = join(portraitsDir, `${id}.webp`)
  if (!existsSync(inputPath)) {
    console.warn(`Skip missing ${inputPath}`)
    continue
  }
  const t0 = performance.now()
  const maxEdge = FEATURED_IDS.has(id) ? 920 : 600
  const { data: rgba, info } = await sharp(inputPath)
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info

  const rawImg = new RawImage(new Uint8ClampedArray(rgba), w, h, 4).rgb()
  const { pixel_values } = await processor(rawImg)
  const { output } = await model({ input: pixel_values })

  const maskRaw = await RawImage.fromTensor(output[0].mul(255).to('uint8')).resize(w, h)
  const alpha = keepMainSubject(maskRaw.data, w, h)

  let fgPx = 0
  for (let i = 0; i < alpha.length; i++) if (alpha[i] > 128) fgPx++
  const fgRatio = fgPx / (w * h)

  const fgPath = join(portraitsDir, `${id}.fg.webp`)
  const bgPath = join(portraitsDir, `${id}.bg.webp`)

  if (fgRatio > 0.82 || fgRatio < 0.10) {
    await Promise.all([rm(fgPath, { force: true }).catch(() => {}), rm(bgPath, { force: true }).catch(() => {})])
    console.log(`[SKIP] ${id} fgRatio=${(fgRatio * 100).toFixed(1)}% (keeps single-layer smooth fallback)`)
    continue
  }

  const fgRgba = buildForegroundRgba(rgba, alpha, w, h)
  const baseHole = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) baseHole[i] = alpha[i] > 18 ? 1 : 0
  const holeMask = dilateMask(baseHole, w, h, 6)
  const bgRgba = inpaintBackground(rgba, w, h, holeMask)

  const thumbPath = join(portraitsDir, `${id}.thumb.webp`)
  const [fgInfo, bgInfo] = await Promise.all([
    sharp(fgRgba, { raw: { width: w, height: h, channels: 4 } })
      .webp({ quality: 86, alphaQuality: 92, effort: 5 })
      .toFile(fgPath),
    sharp(bgRgba, { raw: { width: w, height: h, channels: 4 } })
      .webp({ quality: 82, effort: 5 })
      .toFile(bgPath),
    sharp(inputPath)
      .resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82, effort: 5 })
      .toFile(thumbPath),
  ])

  const ms = Math.round(performance.now() - t0)
  console.log(
    `[OK] ${id} (${w}x${h}) fgRatio=${(fgRatio * 100).toFixed(1)}% | fg=${(fgInfo.size / 1024).toFixed(1)}KB bg=${(bgInfo.size / 1024).toFixed(1)}KB | ${ms}ms`,
  )
}
