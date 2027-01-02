/**
 * Pure slot selector, exact CSS object-fit: cover math, anatomical breathing
 * parameters, and character-mood palette helpers for Echo's live portrait engine.
 * Kept in plain .js (no JSX/DOM) so Node's built-in test runner verifies it directly.
 */

function hashString(str = '', seed = 0) {
  let hash = (2166136261 ^ seed) >>> 0
  const s = String(str || seed)
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash >>> 0
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * Guarantees at most `maxTotal` concurrent active slots (videos or live shaders).
 * Reserves up to `maxHero` slot for the visible Hero poster, then fills remaining
 * slots with visible cards prioritized by hover state and proximity to viewport center.
 */
export function selectLiveSlots(candidates = [], { maxTotal = 4, maxHero = 1 } = {}) {
  const winners = new Set()
  if (maxTotal <= 0 || !candidates.length) return winners

  const visibleHeroes = candidates
    .filter(c => c.kind === 'hero' && c.visible)
    .sort((a, b) => (b.ratio - a.ratio) || (a.distFromCenter - b.distFromCenter))

  for (const h of visibleHeroes.slice(0, Math.min(maxHero, maxTotal))) {
    winners.add(h.id)
  }

  const remaining = maxTotal - winners.size
  if (remaining <= 0) return winners

  const visibleCards = candidates
    .filter(c => c.kind !== 'hero' && c.visible && !winners.has(c.id))
    .sort((a, b) => {
      if (Boolean(b.hovered) !== Boolean(a.hovered)) return b.hovered ? 1 : -1
      if (Math.abs(a.distFromCenter - b.distFromCenter) > 24) return a.distFromCenter - b.distFromCenter
      return (b.ratio || 0) - (a.ratio || 0)
    })

  for (const card of visibleCards.slice(0, remaining)) {
    winners.add(card.id)
  }
  return winners
}

/**
 * Deterministic staggered breathing duration & negative phase delay per character/card
 * so adjacent cards breathe organically out of phase rather than in lockstep.
 */
export function breatheVars(key = '', index = 0) {
  const hash = hashString(key, index)
  const u1 = (hash % 1000) / 1000
  const u2 = (((hash >>> 10) ^ index * 131) >>> 0) % 1000 / 1000
  const dur = (7.8 + u1 * 3.8).toFixed(2)
  const delay = (-(u2 * Number(dur))).toFixed(2)
  return { '--breathe-dur': `${dur}s`, '--breathe-delay': `${delay}s` }
}

/**
 * Maximum concurrent MP4/WebM hardware video decoders based on accessibility,
 * network data-saver mode, and device hardware tier.
 */
export function detectLiveVideoCap({
  reducedMotion = false,
  saveData = false,
  effectiveType = '',
  hardwareConcurrency = 8,
  deviceMemory = 8,
} = {}) {
  if (reducedMotion || saveData || effectiveType === 'slow-2g' || effectiveType === '2g') return 0
  const lowEnd = (hardwareConcurrency > 0 && hardwareConcurrency <= 4) ||
    (deviceMemory > 0 && deviceMemory <= 4)
  return lowEnd ? 2 : 4
}

/**
 * Maximum concurrent procedural WebGL living portraits rendered via the single
 * shared context. Consumes zero extra network bandwidth (reuses loaded <img>),
 * so it only adapts to reduced motion, device tier, and viewport size.
 */
export function detectLiveCanvasCap({
  reducedMotion = false,
  hardwareConcurrency = 8,
  deviceMemory = 8,
  viewportWidth = 1280,
} = {}) {
  if (reducedMotion) return 0
  const lowEnd = (hardwareConcurrency > 0 && hardwareConcurrency <= 4) ||
    (deviceMemory > 0 && deviceMemory <= 4)
  if (lowEnd) return 3
  if (viewportWidth > 0 && viewportWidth <= 780) return 5
  return 10
}

const KEYWORD_POS = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 }

/**
 * Parses CSS `object-position` (e.g. "67% 46%", "center top", "50%") into normalized [0, 1]².
 */
export function parseObjectPosition(posStr, fallbackX = 0.5, fallbackY = 0.5) {
  if (!posStr || typeof posStr !== 'string') return { x: fallbackX, y: fallbackY, explicit: false }
  const parts = posStr.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!parts.length) return { x: fallbackX, y: fallbackY, explicit: false }
  const parseToken = (tok, fallback) => {
    if (tok in KEYWORD_POS) return KEYWORD_POS[tok]
    if (tok.endsWith('%')) {
      const n = parseFloat(tok)
      if (Number.isFinite(n)) return clamp(n / 100, 0, 1)
    }
    return fallback
  }
  const x = parseToken(parts[0], fallbackX)
  const y = parts.length > 1 ? parseToken(parts[1], fallbackY) : fallbackY
  return { x, y, explicit: true }
}

/**
 * Computes exact UV sub-rectangle matching CSS `object-fit: cover; object-position`.
 * Guarantees `imgUv = off + boxUv * vis` maps `(posX, posY)` in box space to `(posX, posY)` in image space.
 */
export function computeCoverTransform(imgW, imgH, boxW, boxH, posX = 0.5, posY = 0.5) {
  if (!(imgW > 0 && imgH > 0 && boxW > 0 && boxH > 0)) {
    return { visX: 1, visY: 1, offX: 0, offY: 0 }
  }
  const imgAspect = imgW / imgH
  const boxAspect = boxW / boxH
  if (imgAspect > boxAspect) {
    const visX = boxAspect / imgAspect
    return { visX, visY: 1, offX: (1 - visX) * posX, offY: 0 }
  }
  const visY = imgAspect / boxAspect
  return { visX: 1, visY, offX: 0, offY: (1 - visY) * posY }
}

function parseHexRgb(hex) {
  if (typeof hex !== 'string') return null
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return null
  let s = m[1]
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2]
  const n = parseInt(s, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function liftTintToGlow(rgb, fallback) {
  if (!rgb) return fallback
  // Lift dark character tints (like #191f3a or #39241f) into soft luminous atmospheric hues
  const maxC = Math.max(rgb[0], rgb[1], rgb[2], 0.001)
  const scale = 0.88 / maxC
  return [
    clamp(rgb[0] * scale * 0.72 + 0.28, 0.25, 1),
    clamp(rgb[1] * scale * 0.72 + 0.28, 0.25, 1),
    clamp(rgb[2] * scale * 0.72 + 0.28, 0.25, 1),
  ]
}

/**
 * Derives a subtle, character-faithful lighting & particle atmosphere automatically
 * from existing tags and tint — works for all 33 built-in roles and any custom role.
 */
export function portraitMood(c = {}) {
  const tags = Array.isArray(c.tags) ? c.tags : []
  const tintGlow = liftTintToGlow(parseHexRgb(c.tint), null)

  if (tags.includes('奇幻冒险')) {
    return {
      style: 1, // soft emerald / starlight glow
      accent: tintGlow || [0.64, 0.96, 0.85],
      secondary: [1.0, 0.93, 0.68],
      shimmer: 0.11,
      moteAlpha: 0.44,
    }
  }
  if (tags.includes('悬疑推理')) {
    return {
      style: 2, // calm moonlit mist & soft night specks
      accent: tintGlow || [0.68, 0.82, 1.0],
      secondary: [0.86, 0.78, 1.0],
      shimmer: 0.10,
      moteAlpha: 0.38,
    }
  }
  if (tags.includes('游戏搭子')) {
    return {
      style: 3, // crisp cyan/lavender soft motes
      accent: tintGlow || [0.54, 0.97, 0.85],
      secondary: [0.78, 0.68, 1.0],
      shimmer: 0.11,
      moteAlpha: 0.42,
    }
  }
  if (tags.includes('心动剧情')) {
    return {
      style: 0, // warm bokeh dust & gentle sunset/radio glow
      accent: tintGlow || [1.0, 0.85, 0.68],
      secondary: [1.0, 0.74, 0.84],
      shimmer: 0.11,
      moteAlpha: 0.44,
    }
  }
  return {
    style: 0, // calm midnight-radio warm dust
    accent: tintGlow || [0.72, 0.96, 0.88],
    secondary: [1.0, 0.89, 0.72],
    shimmer: 0.095,
    moteAlpha: 0.40,
  }
}

/**
 * Computes deterministic organic breathing rhythm, face/chest anchor, and mood
 * for any character (built-in or user-created).
 */
export function portraitBreathConfig(c = {}, { positionStr, index = 0 } = {}) {
  const key = c?.id || c?.name || String(index)
  const h = hashString(key, index)
  const u1 = (h % 1000) / 1000
  const u2 = ((h >>> 10) % 1000) / 1000
  const u3 = ((h >>> 20) % 1000) / 1000

  const crop = parseObjectPosition(positionStr || c?.position, 0.5, 0.5)
  // If no explicit position exists (e.g. user-uploaded custom portrait), CSS crops
  // around (0.5, 0.5) while faces typically occupy upper-center around y=0.35.
  const rawAnchorX = crop.explicit ? crop.x : 0.5
  const rawAnchorY = crop.explicit ? crop.y : 0.35

  return {
    cropX: crop.x,
    cropY: crop.y,
    anchorX: clamp(rawAnchorX, 0.24, 0.76),
    anchorY: clamp(rawAnchorY, 0.18, 0.50),
    period: Number((4.6 + u1 * 1.4).toFixed(3)), // 4.6s - 6.0s smooth resting breath
    phase: Number(u2.toFixed(4)),
    seed: Number((u3 * 100).toFixed(3)),
    mood: portraitMood(c),
  }
}

function rgbToCss(rgb, alpha) {
  const r = Math.round(clamp(rgb[0], 0, 1) * 255)
  const g = Math.round(clamp(rgb[1], 0, 1) * 255)
  const b = Math.round(clamp(rgb[2], 0, 1) * 255)
  return `rgba(${r},${g},${b},${alpha})`
}

/**
 * Pure CSS custom properties for zero-lag, compositor-thread living cards.
 * Sets each card's organic torso origin, staggered breath duration/phase,
 * and character-matched ambient glow tints without JS/WebGL overhead.
 */
export function portraitCssVars(c = {}, { positionStr, index = 0 } = {}) {
  const cfg = portraitBreathConfig(c, { positionStr, index })
  const lightDur = (cfg.period * 1.45).toFixed(2)
  const dustDur = (15.5 + (cfg.seed % 6.5)).toFixed(2)
  const dustDelay = (-(cfg.phase * Number(dustDur))).toFixed(2)
  return {
    '--breathe-dur': `${cfg.period.toFixed(2)}s`,
    '--breathe-delay': `${(-(cfg.phase * cfg.period)).toFixed(2)}s`,
    '--light-dur': `${lightDur}s`,
    '--dust-dur': `${dustDur}s`,
    '--dust-delay': `${dustDelay}s`,
    '--origin-x': `${Math.round(cfg.anchorX * 100)}%`,
    '--mood-a': rgbToCss(cfg.mood.accent, 0.24),
    '--mood-b': rgbToCss(cfg.mood.secondary, 0.16),
    '--dust-color': rgbToCss(cfg.mood.accent, 0.72),
  }
}
