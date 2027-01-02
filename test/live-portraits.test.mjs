import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createEchoServer } from '../server.mjs'
import { setOwnerPassword } from '../auth.mjs'
import {
  breatheVars,
  computeCoverTransform,
  detectLiveCanvasCap,
  detectLiveVideoCap,
  parseObjectPosition,
  portraitBreathConfig,
  portraitCssVars,
  portraitMood,
  selectLiveSlots,
} from '../src/live-portraits-core.js'

function sendHttp(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c)).on('end', () => {
        const buffer = Buffer.concat(chunks)
        resolve({
          status: res.statusCode,
          headers: res.headers,
          buffer,
          text: buffer.toString('utf8'),
          json: () => JSON.parse(buffer.toString('utf8')),
        })
      })
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

test('selectLiveSlots caps concurrency at 4 (1 hero + 3 center cards, or 4 cards when hero offscreen)', () => {
  const withHero = [
    { id: 'hero-mio', kind: 'hero', visible: true, ratio: 0.9, distFromCenter: 220 },
    { id: 'card-a', kind: 'card', visible: true, ratio: 1, distFromCenter: 300 },
    { id: 'card-b', kind: 'card', visible: true, ratio: 1, distFromCenter: 40 },
    { id: 'card-c', kind: 'card', visible: true, ratio: 0.8, distFromCenter: 90 },
    { id: 'card-d', kind: 'card', visible: true, ratio: 1, distFromCenter: 150 },
    { id: 'card-e', kind: 'card', visible: true, ratio: 1, distFromCenter: 420 },
    { id: 'card-off', kind: 'card', visible: false, ratio: 0, distFromCenter: 10 },
  ]
  const picked = selectLiveSlots(withHero, { maxTotal: 4, maxHero: 1 })
  assert.deepEqual([...picked], ['hero-mio', 'card-b', 'card-c', 'card-d'])

  // Once hero scrolls out, all 4 slots go to the 4 visible cards closest to center
  const heroOff = withHero.map(item => (item.kind === 'hero' ? { ...item, visible: false, ratio: 0 } : item))
  const pickedCards = selectLiveSlots(heroOff, { maxTotal: 4, maxHero: 1 })
  assert.deepEqual([...pickedCards], ['card-b', 'card-c', 'card-d', 'card-a'])

  // Hovered card takes priority over closer idle cards
  const hovered = heroOff.map(item => (item.id === 'card-e' ? { ...item, hovered: true } : item))
  const pickedHovered = selectLiveSlots(hovered, { maxTotal: 4, maxHero: 1 })
  assert.ok(pickedHovered.has('card-e'))
  assert.equal(pickedHovered.size, 4)

  // Low-end device cap (maxTotal = 2) keeps 1 hero + 1 closest card
  const lowEnd = selectLiveSlots(withHero, { maxTotal: 2, maxHero: 1 })
  assert.deepEqual([...lowEnd], ['hero-mio', 'card-b'])

  // Disabled cap or empty candidates returns empty set
  assert.equal(selectLiveSlots(withHero, { maxTotal: 0 }).size, 0)
  assert.equal(selectLiveSlots([]).size, 0)
})

test('breatheVars generates deterministic staggered durations and negative phase delays', () => {
  const a1 = breatheVars('mio', 0)
  const a2 = breatheVars('mio', 0)
  const b = breatheVars('lu', 1)
  assert.deepEqual(a1, a2)
  assert.notDeepEqual(a1, b)

  for (const vars of [a1, b, breatheVars('syl', 2), breatheVars('tangli', 3)]) {
    const dur = parseFloat(vars['--breathe-dur'])
    const delay = parseFloat(vars['--breathe-delay'])
    assert.ok(dur >= 7.8 && dur <= 11.6, `duration ${dur} out of [7.8, 11.6]`)
    assert.ok(delay <= 0 && delay >= -dur, `delay ${delay} out of [-${dur}, 0]`)
  }
})

test('detectLiveVideoCap adapts to reduced motion, data saver, slow networks, and low-end hardware', () => {
  assert.equal(detectLiveVideoCap({ hardwareConcurrency: 8, deviceMemory: 8 }), 4)
  assert.equal(detectLiveVideoCap({ hardwareConcurrency: 4, deviceMemory: 8 }), 2)
  assert.equal(detectLiveVideoCap({ hardwareConcurrency: 8, deviceMemory: 4 }), 2)
  assert.equal(detectLiveVideoCap({ reducedMotion: true }), 0)
  assert.equal(detectLiveVideoCap({ saveData: true }), 0)
  assert.equal(detectLiveVideoCap({ effectiveType: '2g' }), 0)
  assert.equal(detectLiveVideoCap({ effectiveType: 'slow-2g' }), 0)
})

test('detectLiveCanvasCap scales across desktop, mobile, low-end, and reduced motion', () => {
  assert.equal(detectLiveCanvasCap({ hardwareConcurrency: 8, deviceMemory: 8, viewportWidth: 1440 }), 10)
  assert.equal(detectLiveCanvasCap({ hardwareConcurrency: 8, deviceMemory: 8, viewportWidth: 390 }), 5)
  assert.equal(detectLiveCanvasCap({ hardwareConcurrency: 4, deviceMemory: 8, viewportWidth: 1440 }), 3)
  assert.equal(detectLiveCanvasCap({ hardwareConcurrency: 8, deviceMemory: 4, viewportWidth: 390 }), 3)
  assert.equal(detectLiveCanvasCap({ reducedMotion: true, viewportWidth: 1440 }), 0)
})

test('parseObjectPosition and computeCoverTransform match CSS object-fit: cover invariants', () => {
  assert.deepEqual(parseObjectPosition('67% 46%'), { x: 0.67, y: 0.46, explicit: true })
  assert.deepEqual(parseObjectPosition('left top'), { x: 0, y: 0, explicit: true })
  assert.deepEqual(parseObjectPosition('right bottom'), { x: 1, y: 1, explicit: true })
  assert.deepEqual(parseObjectPosition(undefined), { x: 0.5, y: 0.5, explicit: false })

  // Wide 16:9 portrait inside 0.78 vertical card: anchor (posX, posY) MUST map to (posX, posY)
  const cardCover = computeCoverTransform(1600, 900, 312, 400, 0.67, 0.46)
  assert.equal(cardCover.visY, 1)
  assert.ok(cardCover.visX > 0 && cardCover.visX < 1)
  const mappedCardX = cardCover.offX + 0.67 * cardCover.visX
  const mappedCardY = cardCover.offY + 0.46 * cardCover.visY
  assert.ok(Math.abs(mappedCardX - 0.67) < 1e-9)
  assert.ok(Math.abs(mappedCardY - 0.46) < 1e-9)

  // Square 1:1 portrait inside wide Hero banner: anchor (posX, posY) MUST map to (posX, posY)
  const heroCover = computeCoverTransform(1024, 1024, 900, 340, 0.54, 0.32)
  assert.equal(heroCover.visX, 1)
  assert.ok(heroCover.visY > 0 && heroCover.visY < 1)
  const mappedHeroX = heroCover.offX + 0.54 * heroCover.visX
  const mappedHeroY = heroCover.offY + 0.32 * heroCover.visY
  assert.ok(Math.abs(mappedHeroX - 0.54) < 1e-9)
  assert.ok(Math.abs(mappedHeroY - 0.32) < 1e-9)
})

test('portraitBreathConfig and portraitMood generate safe anchors and deterministic moods for built-in and custom roles', () => {
  const mio = portraitBreathConfig({
    id: 'mio',
    position: '67% 46%',
    tint: '#191f3a',
    tags: ['日常陪伴', '心动剧情'],
  })
  const mio2 = portraitBreathConfig({
    id: 'mio',
    position: '67% 46%',
    tint: '#191f3a',
    tags: ['日常陪伴', '心动剧情'],
  })
  assert.deepEqual(mio, mio2)
  assert.equal(mio.cropX, 0.67)
  assert.equal(mio.cropY, 0.46)
  assert.ok(mio.period >= 4.6 && mio.period <= 6.0)
  assert.ok(mio.phase >= 0 && mio.phase < 1)
  assert.equal(mio.mood.style, 0)

  const css = portraitCssVars({ id: 'mio', position: '67% 46%', tint: '#191f3a', tags: ['日常陪伴'] })
  assert.equal(css['--origin-x'], '67%')
  assert.match(css['--breathe-dur'], /^\d+\.\d+s$/)
  assert.match(css['--mood-a'], /^rgba\(/)
  assert.match(css['--dust-dur'], /^\d+\.\d+s$/)

  // Fantasy character gets starlight style 1
  assert.equal(portraitMood({ tags: ['奇幻冒险'], tint: '#102d2b' }).style, 1)
  // Mystery character gets midnight mist style 2
  assert.equal(portraitMood({ tags: ['悬疑推理'], tint: '#301d23' }).style, 2)
  // Gaming character gets neon spark style 3
  assert.equal(portraitMood({ tags: ['游戏搭子'] }).style, 3)

  // Custom role with no explicit position crops at (0.5, 0.5) while centering face anchor at upper-center (0.5, 0.35)
  const custom = portraitBreathConfig({ id: 'custom-1', name: '新角色', tags: [] })
  assert.equal(custom.cropX, 0.5)
  assert.equal(custom.cropY, 0.5)
  assert.equal(custom.anchorX, 0.5)
  assert.equal(custom.anchorY, 0.35)
})

test('WebGL living portrait fragment shader obeys GLSL ES 1.00 smoothstep(edge0 < edge1) safety for mobile GPUs', async () => {
  const src = await readFile(new URL('../src/live-portrait-engine.js', import.meta.url), 'utf8')
  const matches = [...src.matchAll(/smoothstep\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,/g)]
  assert.ok(matches.length >= 4, 'expected literal smoothstep calls in fragment shader')
  for (const [, e0, e1] of matches) {
    assert.ok(Number(e0) < Number(e1), `GLSL ES 1.00 requires edge0 < edge1, found smoothstep(${e0}, ${e1}, ...)`)
  }
  assert.doesNotMatch(src, /smoothstep\(\s*radius\s*,\s*0\.0\s*,/)
})

test('server /api/portraits/live manifest and HTTP 206/416 video Range streaming', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'echo-live-data-'))
  const assetsDir = await mkdtemp(join(tmpdir(), 'echo-live-assets-'))
  const portraitsDir = join(assetsDir, 'portraits')
  await mkdir(portraitsDir, { recursive: true })
  await writeFile(join(assetsDir, 'index.html'), '<!doctype html><html><body>app</body></html>', 'utf8')
  await writeFile(join(assetsDir, 'owner.html'), '<!doctype html><html><body>login</body></html>', 'utf8')
  await writeFile(join(portraitsDir, 'mio.webp'), Buffer.from('fake-webp'))

  const password = randomBytes(16).toString('base64url')
  await setOwnerPassword(dir, password)

  const server = await createEchoServer({ directory: dir, assets: assetsDir })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await once(server, 'close').catch(() => {})
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    await rm(assetsDir, { recursive: true, force: true }).catch(() => {})
  })
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`

  // 1. Unauthenticated access to manifest & portrait videos must be rejected
  assert.equal((await sendHttp(port, '/api/portraits/live')).status, 401)
  assert.equal((await sendHttp(port, '/portraits/mio.mp4')).status, 401)

  // 2. Sign in as owner (default owner username is 'admin')
  const loginRes = await sendHttp(port, '/api/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  })
  assert.equal(loginRes.status, 200)
  const setCookie = loginRes.headers['set-cookie']
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie).split(';')[0]
  assert.ok(cookie)

  // 3. Before any video clips or 2.5D split layers exist, manifest returns empty maps
  const emptyManifest = await sendHttp(port, '/api/portraits/live', { headers: { cookie } })
  assert.equal(emptyManifest.status, 200)
  assert.deepEqual(emptyManifest.json(), { live: {}, layers: {} })

  // 4. Hot-drop mio.mp4 + mio.webm + lu.webm + paired 2.5D fg/bg layers (and unpaired orphan ignored)
  const fakeMp4 = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ')
  const fakeWebm = Buffer.from('webm-loop-payload')
  const fakeLayer = Buffer.from('fake-webp-layer')
  await writeFile(join(portraitsDir, 'mio.webm'), fakeWebm)
  await writeFile(join(portraitsDir, 'mio.mp4'), fakeMp4)
  await writeFile(join(portraitsDir, 'lu.webm'), fakeWebm)
  await writeFile(join(portraitsDir, 'tangli.fg.webp'), fakeLayer)
  await writeFile(join(portraitsDir, 'tangli.bg.webp'), fakeLayer)
  await writeFile(join(portraitsDir, 'orphan.fg.webp'), fakeLayer)

  const liveManifest = await sendHttp(port, '/api/portraits/live', { headers: { cookie } })
  assert.equal(liveManifest.status, 200)
  assert.deepEqual(liveManifest.json(), {
    live: {
      mio: '/portraits/mio.mp4',
      lu: '/portraits/lu.webm',
    },
    layers: {
      tangli: {
        fg: '/portraits/tangli.fg.webp',
        bg: '/portraits/tangli.bg.webp',
      },
    },
  })

  const headManifest = await sendHttp(port, '/api/portraits/live', { method: 'HEAD', headers: { cookie } })
  assert.equal(headManifest.status, 200)
  assert.equal(headManifest.buffer.length, 0)
  assert.equal(Number(headManifest.headers['content-length']), liveManifest.buffer.length)

  // 5. Full video GET returns 200 with media CSP, Accept-Ranges, caching, and exact payload
  const fullVideo = await sendHttp(port, '/portraits/mio.mp4', { headers: { cookie } })
  assert.equal(fullVideo.status, 200)
  assert.equal(fullVideo.headers['content-type'], 'video/mp4')
  assert.equal(fullVideo.headers['accept-ranges'], 'bytes')
  assert.equal(fullVideo.headers['cache-control'], 'private, max-age=604800')
  assert.match(fullVideo.headers['content-security-policy'] || '', /media-src 'self'/)
  assert.deepEqual(fullVideo.buffer, fakeMp4)

  // 6. Byte-range request returns 206 Partial Content
  const partial = await sendHttp(port, '/portraits/mio.mp4', {
    headers: { cookie, range: 'bytes=0-15' },
  })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers['content-range'], `bytes 0-15/${fakeMp4.length}`)
  assert.equal(partial.headers['content-length'], '16')
  assert.deepEqual(partial.buffer, fakeMp4.subarray(0, 16))

  // 7. Suffix range returns last 10 bytes
  const suffix = await sendHttp(port, '/portraits/mio.mp4', {
    headers: { cookie, range: 'bytes=-10' },
  })
  assert.equal(suffix.status, 206)
  assert.equal(suffix.headers['content-range'], `bytes ${fakeMp4.length - 10}-${fakeMp4.length - 1}/${fakeMp4.length}`)
  assert.deepEqual(suffix.buffer, fakeMp4.subarray(fakeMp4.length - 10))

  // 8. HEAD on byte range returns 206 with matching length and empty body
  const headRange = await sendHttp(port, '/portraits/mio.mp4', {
    method: 'HEAD',
    headers: { cookie, range: 'bytes=4-19' },
  })
  assert.equal(headRange.status, 206)
  assert.equal(headRange.headers['content-length'], '16')
  assert.equal(headRange.buffer.length, 0)

  // 9. Out-of-bounds or invalid range returns 416 Range Not Satisfiable
  const oob = await sendHttp(port, '/portraits/mio.mp4', {
    headers: { cookie, range: 'bytes=999999-' },
  })
  assert.equal(oob.status, 416)
  assert.equal(oob.headers['content-range'], `bytes */${fakeMp4.length}`)

  const badRange = await sendHttp(port, '/portraits/mio.mp4', {
    headers: { cookie, range: 'bytes=-' },
  })
  assert.equal(badRange.status, 416)

  // 10. WebM content type and static portrait / hashed asset Cache-Control headers
  const webmRes = await sendHttp(port, '/portraits/lu.webm', { headers: { cookie } })
  assert.equal(webmRes.status, 200)
  assert.equal(webmRes.headers['content-type'], 'video/webm')
  assert.deepEqual(webmRes.buffer, fakeWebm)

  const fgRes = await sendHttp(port, '/portraits/tangli.fg.webp', { headers: { cookie } })
  assert.equal(fgRes.status, 200)
  assert.equal(fgRes.headers['content-type'], 'image/webp')
  assert.equal(fgRes.headers['cache-control'], 'private, max-age=86400')

  const apiCacheCheck = await sendHttp(port, '/api/portraits/live', { headers: { cookie } })
  assert.equal(apiCacheCheck.headers['cache-control'], 'private, no-store')
  const htmlCacheCheck = await sendHttp(port, '/', { headers: { cookie } })
  assert.equal(htmlCacheCheck.headers['cache-control'], 'private, no-store')
})
