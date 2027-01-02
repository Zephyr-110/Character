import React, { useEffect, useRef } from 'react'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const rand = (lo, hi) => lo + Math.random() * (hi - lo)

function makeHarbor(w, h, compact) {
  const starCount = compact ? 28 : clamp(Math.round((w * h) / 14000), 42, 95)
  const stars = Array.from({ length: starCount }, () => {
    const bright = Math.random() < 0.16
    return {
      x: Math.random(),
      y: rand(0.02, 0.54),
      r: bright ? rand(1.4, 2.3) : rand(0.6, 1.4),
      base: bright ? rand(0.55, 0.95) : rand(0.25, 0.7),
      amp: rand(0.2, 0.45),
      speed: rand(0.8, 2.4),
      phase: rand(0, Math.PI * 2),
      hue: Math.random() < 0.3 ? '#cde8ff' : Math.random() < 0.5 ? '#ffe7d4' : '#ffffff',
      sparkle: bright,
    }
  })

  const cityCount = compact ? 14 : clamp(Math.round(w / 28), 22, 52)
  const city = Array.from({ length: cityCount }, () => ({
    x: rand(0.06, 0.94),
    y: rand(0.58, 0.69),
    r: rand(0.8, 1.8),
    speed: rand(0.5, 1.9),
    phase: rand(0, Math.PI * 2),
    color: Math.random() < 0.45 ? '#ffd69a' : Math.random() < 0.75 ? '#b3dcff' : '#ff9ec8',
  }))

  const rippleCount = compact ? 16 : clamp(Math.round(w / 26), 24, 54)
  const ripples = Array.from({ length: rippleCount }, () => {
    const depth = Math.random()
    return {
      x: rand(0.05, 0.95),
      y: 0.72 + depth * 0.25,
      len: rand(18, 56) * (0.65 + depth * 0.75),
      thick: rand(1.0, 2.1),
      speed: rand(0.5, 1.4),
      drift: rand(-8, 8),
      phase: rand(0, Math.PI * 2),
      color: Math.random() < 0.5 ? [178, 214, 255] : Math.random() < 0.8 ? [242, 186, 232] : [255, 224, 174],
    }
  })

  const meteors = []
  let nextMeteor = rand(0.6, 2.2)

  function spawnMeteor() {
    const angle = (152 + rand(-7, 7)) * (Math.PI / 180)
    const speed = rand(0.32, 0.55)
    meteors.push({
      x: rand(0.24, 0.98),
      y: rand(0.03, 0.28),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      len: rand(0.09, 0.17),
      life: 0,
      maxLife: rand(0.85, 1.45),
      width: rand(1.2, 2.2),
    })
  }

  return (ctx, cw, ch, dt, t) => {
    ctx.clearRect(0, 0, cw, ch)

    // Subtle moonlight & nebula breathing glow in the upper right sky.
    const moonX = cw * 0.65
    const moonY = ch * 0.23
    const moonPulse = 0.85 + 0.15 * Math.sin(t * 0.7)
    const moonGrad = ctx.createRadialGradient(moonX, moonY, 0, moonX, moonY, Math.max(cw, ch) * 0.28)
    moonGrad.addColorStop(0, `rgba(218, 236, 255, ${0.16 * moonPulse})`)
    moonGrad.addColorStop(0.45, `rgba(142, 168, 255, ${0.07 * moonPulse})`)
    moonGrad.addColorStop(1, 'rgba(142, 168, 255, 0)')
    ctx.fillStyle = moonGrad
    ctx.fillRect(0, 0, cw, ch * 0.65)

    // Soft violet-rose horizon shimmer behind the skyline.
    const horPulse = 0.8 + 0.2 * Math.sin(t * 0.45 + 1.1)
    const horGrad = ctx.createRadialGradient(cw * 0.56, ch * 0.58, 0, cw * 0.56, ch * 0.58, cw * 0.48)
    horGrad.addColorStop(0, `rgba(235, 148, 210, ${0.11 * horPulse})`)
    horGrad.addColorStop(1, 'rgba(235, 148, 210, 0)')
    ctx.fillStyle = horGrad
    ctx.fillRect(0, ch * 0.35, cw, ch * 0.45)

    // Twinkling starfield.
    for (const s of stars) {
      const a = clamp(s.base + Math.sin(t * s.speed + s.phase) * s.amp, 0.08, 1)
      const px = s.x * cw
      const py = s.y * ch
      ctx.globalAlpha = a
      ctx.fillStyle = s.hue
      ctx.beginPath()
      ctx.arc(px, py, s.r, 0, Math.PI * 2)
      ctx.fill()
      if (s.sparkle && a > 0.68) {
        const arm = s.r * (2.6 + (a - 0.68) * 5)
        ctx.strokeStyle = s.hue
        ctx.lineWidth = 0.8
        ctx.globalAlpha = (a - 0.55) * 0.85
        ctx.beginPath()
        ctx.moveTo(px - arm, py)
        ctx.lineTo(px + arm, py)
        ctx.moveTo(px, py - arm)
        ctx.lineTo(px, py + arm)
        ctx.stroke()
      }
    }

    // Periodic shooting stars aligned with the artwork's diagonal meteors.
    nextMeteor -= dt
    if (nextMeteor <= 0 && meteors.length < (compact ? 2 : 3)) {
      spawnMeteor()
      nextMeteor = compact ? rand(2.2, 4.2) : rand(1.4, 3.6)
    }
    for (let i = meteors.length - 1; i >= 0; i--) {
      const m = meteors[i]
      m.life += dt
      m.x += m.vx * dt
      m.y += m.vy * dt
      if (m.life >= m.maxLife || m.x < -0.2 || m.y > 0.72) {
        meteors.splice(i, 1)
        continue
      }
      const p = m.life / m.maxLife
      const fade = p < 0.2 ? p / 0.2 : Math.pow(1 - (p - 0.2) / 0.8, 1.35)
      const hx = m.x * cw
      const hy = m.y * ch
      const scale = Math.min(cw, ch)
      const tx = hx - (m.vx / Math.hypot(m.vx, m.vy)) * m.len * scale
      const ty = hy - (m.vy / Math.hypot(m.vx, m.vy)) * m.len * scale
      const grad = ctx.createLinearGradient(hx, hy, tx, ty)
      grad.addColorStop(0, `rgba(255, 255, 255, ${0.95 * fade})`)
      grad.addColorStop(0.28, `rgba(176, 224, 255, ${0.58 * fade})`)
      grad.addColorStop(1, 'rgba(136, 178, 255, 0)')
      ctx.globalAlpha = 1
      ctx.strokeStyle = grad
      ctx.lineWidth = m.width
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(hx, hy)
      ctx.lineTo(tx, ty)
      ctx.stroke()

      ctx.fillStyle = `rgba(255, 255, 255, ${0.95 * fade})`
      ctx.beginPath()
      ctx.arc(hx, hy, m.width * 0.9, 0, Math.PI * 2)
      ctx.fill()
    }

    // Subtle skyline sparkle & radio tower beacon pulse.
    const beacon = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * 2.1), 2)
    ctx.globalAlpha = 0.55 * beacon
    const bx = cw * 0.655
    const by = ch * 0.485
    const bGrad = ctx.createRadialGradient(bx, by, 0, bx, by, 16)
    bGrad.addColorStop(0, 'rgba(255, 165, 198, 0.95)')
    bGrad.addColorStop(1, 'rgba(255, 130, 178, 0)')
    ctx.fillStyle = bGrad
    ctx.beginPath()
    ctx.arc(bx, by, 16, 0, Math.PI * 2)
    ctx.fill()

    for (const c of city) {
      const a = 0.16 + 0.34 * (0.5 + 0.5 * Math.sin(t * c.speed + c.phase))
      ctx.globalAlpha = a
      ctx.fillStyle = c.color
      ctx.beginPath()
      ctx.arc(c.x * cw, c.y * ch, c.r, 0, Math.PI * 2)
      ctx.fill()
    }

    // Shimmering harbor water reflections (zero per-ripple gradient allocations).
    ctx.lineCap = 'round'
    for (const r of ripples) {
      const wave = Math.sin(t * r.speed + r.phase)
      const a = 0.07 + 0.16 * (0.5 + 0.5 * wave)
      const rx = r.x * cw + Math.sin(t * 0.45 + r.phase) * r.drift
      const ry = r.y * ch
      const half = r.len * (0.8 + 0.25 * wave) * 0.5
      const [cr, cg, cb] = r.color
      ctx.globalAlpha = a * 0.55
      ctx.strokeStyle = `rgb(${cr},${cg},${cb})`
      ctx.lineWidth = r.thick
      ctx.beginPath()
      ctx.moveTo(rx - half, ry)
      ctx.lineTo(rx + half, ry)
      ctx.stroke()
      ctx.globalAlpha = a
      ctx.beginPath()
      ctx.moveTo(rx - half * 0.48, ry)
      ctx.lineTo(rx + half * 0.48, ry)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
}

function makeAurora(w, h, compact) {
  const starCount = compact ? 24 : clamp(Math.round((w * h) / 16000), 36, 80)
  const stars = Array.from({ length: starCount }, () => ({
    x: Math.random(),
    y: rand(0.02, 0.36),
    r: rand(0.6, 1.7),
    base: rand(0.25, 0.78),
    speed: rand(0.9, 2.3),
    phase: rand(0, Math.PI * 2),
  }))

  const ribbons = [
    { yBase: 0.22, height: 0.34, speed: 0.28, freq: 2.3, phase: 0.2, colors: ['rgba(68, 255, 194, 0.26)', 'rgba(84, 218, 255, 0.14)'] },
    { yBase: 0.16, height: 0.30, speed: -0.21, freq: 3.1, phase: 2.1, colors: ['rgba(94, 224, 255, 0.22)', 'rgba(154, 128, 255, 0.12)'] },
    { yBase: 0.27, height: 0.25, speed: 0.19, freq: 1.7, phase: 4.0, colors: ['rgba(92, 255, 184, 0.18)', 'rgba(122, 240, 255, 0.08)'] },
  ]

  const lakeCount = compact ? 14 : clamp(Math.round(w / 28), 22, 48)
  const lake = Array.from({ length: lakeCount }, () => ({
    x: rand(0.18, 0.86),
    y: rand(0.73, 0.94),
    len: rand(22, 68),
    speed: rand(0.5, 1.3),
    phase: rand(0, Math.PI * 2),
    warm: Math.random() < 0.16,
  }))

  return (ctx, cw, ch, _dt, t) => {
    ctx.clearRect(0, 0, cw, ch)

    // Flowing vertical aurora curtains across the mountain skyline.
    const steps = compact ? 22 : 38
    for (const band of ribbons) {
      const colW = cw / steps
      for (let i = 0; i <= steps; i++) {
        const u = i / steps
        const sway = Math.sin(u * Math.PI * band.freq + t * band.speed + band.phase) * 0.055 +
          Math.cos(u * Math.PI * (band.freq * 0.6) - t * band.speed * 1.4) * 0.03
        const shimmer = 0.45 + 0.55 * Math.sin(u * 14 + t * 0.9 + band.phase)
        const edgeFade = Math.sin(u * Math.PI)
        const alpha = shimmer * Math.pow(edgeFade, 0.55)
        const x = u * cw
        const bottom = (band.yBase + band.height + sway) * ch
        const top = Math.max(0, (band.yBase + sway - 0.12) * ch)
        const grad = ctx.createLinearGradient(x, bottom, x, top)
        grad.addColorStop(0, 'rgba(60, 255, 190, 0)')
        grad.addColorStop(0.28, band.colors[0])
        grad.addColorStop(0.68, band.colors[1])
        grad.addColorStop(1, 'rgba(120, 140, 255, 0)')
        ctx.globalAlpha = alpha
        ctx.fillStyle = grad
        ctx.fillRect(x - colW * 0.85, top, colW * 1.7, bottom - top)
      }
    }

    // Northern stars twinkling through the curtains.
    for (const s of stars) {
      ctx.globalAlpha = clamp(s.base + Math.sin(t * s.speed + s.phase) * 0.3, 0.1, 0.95)
      ctx.fillStyle = '#e5f8ff'
      ctx.beginPath()
      ctx.arc(s.x * cw, s.y * ch, s.r, 0, Math.PI * 2)
      ctx.fill()
    }

    // Cozy amber glow pulsing gently around the lakeside cabins.
    const cabinPulse = 0.78 + 0.22 * Math.sin(t * 1.6)
    const cx = cw * 0.68
    const cy = ch * 0.69
    const cGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(cw, ch) * 0.12)
    cGrad.addColorStop(0, `rgba(255, 206, 128, ${0.28 * cabinPulse})`)
    cGrad.addColorStop(1, 'rgba(255, 180, 96, 0)')
    ctx.globalAlpha = 1
    ctx.fillStyle = cGrad
    ctx.fillRect(cx - cw * 0.15, cy - ch * 0.15, cw * 0.3, ch * 0.3)

    // Aurora reflection ripples on the lake.
    for (const l of lake) {
      const wave = 0.5 + 0.5 * Math.sin(t * l.speed + l.phase)
      const lx = l.x * cw + Math.sin(t * 0.35 + l.phase) * 7
      const ly = l.y * ch
      const half = l.len * (0.75 + 0.35 * wave) * 0.5
      const grad = ctx.createLinearGradient(lx - half, ly, lx + half, ly)
      const rgb = l.warm ? '255, 214, 148' : '116, 252, 214'
      const a = (l.warm ? 0.18 : 0.22) * wave
      grad.addColorStop(0, `rgba(${rgb},0)`)
      grad.addColorStop(0.5, `rgba(${rgb},${a})`)
      grad.addColorStop(1, `rgba(${rgb},0)`)
      ctx.strokeStyle = grad
      ctx.lineWidth = 1.6
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(lx - half, ly)
      ctx.lineTo(lx + half, ly)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
}

function makeSakura(w, h, compact) {
  const petalCount = compact ? 16 : clamp(Math.round((w * h) / 26000), 22, 42)
  const makePetal = (initial = false) => {
    const depth = rand(0.35, 1)
    return {
      x: initial ? rand(-0.05, 1.05) : rand(-0.08, 1.12),
      y: initial ? rand(-0.1, 1.05) : rand(-0.14, -0.02),
      size: rand(3.2, 6.8) * depth,
      vx: rand(-0.032, -0.008) * (0.6 + depth * 0.7),
      vy: rand(0.028, 0.068) * (0.6 + depth * 0.65),
      swayAmp: rand(0.008, 0.022),
      swaySpeed: rand(0.9, 2.0),
      rot: rand(0, Math.PI * 2),
      rotSpeed: rand(-1.4, 1.4),
      flip: rand(0, Math.PI * 2),
      flipSpeed: rand(1.1, 2.6),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.45, 0.85) * (0.55 + depth * 0.45),
      color: Math.random() < 0.5 ? '#ffc4dc' : Math.random() < 0.8 ? '#ff9fc2' : '#ffe3ed',
    }
  }
  const petals = Array.from({ length: petalCount }, () => makePetal(true))

  const moteCount = compact ? 12 : 24
  const motes = Array.from({ length: moteCount }, () => ({
    x: rand(0.18, 0.85),
    y: rand(0.25, 0.9),
    r: rand(1.2, 3.2),
    vy: -rand(0.006, 0.016),
    speed: rand(0.6, 1.6),
    phase: rand(0, Math.PI * 2),
  }))

  return (ctx, cw, ch, dt, t) => {
    ctx.clearRect(0, 0, cw, ch)

    // Warm golden-rose sunset breathing glow through the blossom canopy.
    const sunX = cw * 0.52
    const sunY = ch * 0.62
    const pulse = 0.85 + 0.15 * Math.sin(t * 0.65)
    const sunGrad = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, Math.max(cw, ch) * 0.42)
    sunGrad.addColorStop(0, `rgba(255, 224, 168, ${0.22 * pulse})`)
    sunGrad.addColorStop(0.45, `rgba(255, 146, 178, ${0.11 * pulse})`)
    sunGrad.addColorStop(1, 'rgba(255, 120, 162, 0)')
    ctx.fillStyle = sunGrad
    ctx.fillRect(0, 0, cw, ch)

    // Soft rose-gold lake shimmer in the lower horizon band.
    for (let i = 0; i < (compact ? 7 : 14); i++) {
      const u = (i + 0.5) / (compact ? 7 : 14)
      const ry = ch * (0.72 + u * 0.23)
      const rx = cw * (0.5 + Math.sin(t * 0.4 + i * 1.3) * 0.14)
      const half = cw * (0.05 + (1 - u) * 0.07)
      const a = 0.06 + 0.11 * (0.5 + 0.5 * Math.sin(t * 0.9 + i * 2.1))
      const grad = ctx.createLinearGradient(rx - half, ry, rx + half, ry)
      grad.addColorStop(0, 'rgba(255, 206, 176, 0)')
      grad.addColorStop(0.5, `rgba(255, 206, 176, ${a})`)
      grad.addColorStop(1, 'rgba(255, 206, 176, 0)')
      ctx.strokeStyle = grad
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.moveTo(rx - half, ry)
      ctx.lineTo(rx + half, ry)
      ctx.stroke()
    }

    // Floating warm sunlit bokeh motes.
    for (const m of motes) {
      m.y += m.vy * dt
      if (m.y < 0.15) { m.y = 0.95; m.x = rand(0.18, 0.85) }
      const mx = m.x * cw + Math.sin(t * m.speed + m.phase) * 14
      const my = m.y * ch
      const a = 0.12 + 0.24 * (0.5 + 0.5 * Math.sin(t * m.speed * 1.3 + m.phase))
      const g = ctx.createRadialGradient(mx, my, 0, mx, my, m.r * 3)
      g.addColorStop(0, `rgba(255, 232, 198, ${a})`)
      g.addColorStop(1, 'rgba(255, 180, 196, 0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(mx, my, m.r * 3, 0, Math.PI * 2)
      ctx.fill()
    }

    // Drifting, tumbling cherry blossom petals.
    for (let i = 0; i < petals.length; i++) {
      const p = petals[i]
      p.x += (p.vx + Math.sin(t * p.swaySpeed + p.phase) * p.swayAmp) * dt
      p.y += p.vy * dt
      p.rot += p.rotSpeed * dt
      p.flip += p.flipSpeed * dt
      if (p.y > 1.08 || p.x < -0.14) {
        petals[i] = makePetal(false)
        continue
      }
      const px = p.x * cw
      const py = p.y * ch
      const squash = 0.35 + 0.65 * Math.abs(Math.cos(p.flip))
      ctx.save()
      ctx.translate(px, py)
      ctx.rotate(p.rot)
      ctx.scale(1, squash)
      ctx.globalAlpha = p.alpha
      ctx.fillStyle = p.color
      // Organic notched sakura petal silhouette.
      const s = p.size
      ctx.beginPath()
      ctx.moveTo(0, -s)
      ctx.bezierCurveTo(s * 0.9, -s * 0.85, s * 1.05, s * 0.35, 0, s)
      ctx.bezierCurveTo(-s * 1.05, s * 0.35, -s * 0.9, -s * 0.85, 0, -s)
      ctx.fill()
      ctx.restore()
    }
    ctx.globalAlpha = 1
  }
}

const builders = { harbor: makeHarbor, aurora: makeAurora, sakura: makeSakura }

export function SceneryLayer({ scene, active = true, variant = 'chat', compact = false }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const build = builders[scene]
    if (!canvas || !build || !active) return

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (reduced.matches) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = 0
    let height = 0
    let draw = null
    let frame = 0
    let timer = 0
    let last = 0
    let elapsed = 0
    let running = false

    function resize() {
      const rect = canvas.getBoundingClientRect()
      const nextW = Math.max(1, Math.round(rect.width))
      const nextH = Math.max(1, Math.round(rect.height))
      if (nextW === width && nextH === height) return
      width = nextW
      height = nextH
      // Browse backdrop sits behind cards & veil: 0.6x backing scale gives identical soft stars with 6x fewer pixels
      const dpr = variant === 'browse' ? 0.6 : Math.min(window.devicePixelRatio || 1, 1.25)
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw = build(width, height, compact || variant === 'browse')
    }

    const frameInterval = variant === 'browse' ? 50 : 34

    function scheduleNext(spentMs = 0) {
      if (!running || document.hidden || reduced.matches) return
      const wait = Math.max(16, frameInterval - spentMs)
      timer = setTimeout(() => {
        timer = 0
        if (running && !document.hidden && !reduced.matches) {
          frame = requestAnimationFrame(tick)
        }
      }, wait)
    }

    function tick(now) {
      frame = 0
      if (!running || document.hidden || reduced.matches) return
      const t0 = performance.now()
      const dt = last ? Math.min((now - last) / 1000, 0.1) : frameInterval / 1000
      last = now
      elapsed += dt
      draw?.(ctx, width, height, dt, elapsed)
      scheduleNext(performance.now() - t0)
    }

    function start() {
      if (running || document.hidden || reduced.matches) return
      running = true
      last = 0
      frame = requestAnimationFrame(tick)
    }

    function stop() {
      running = false
      if (timer) { clearTimeout(timer); timer = 0 }
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
    }

    const onVisibility = () => (document.hidden ? stop() : start())
    const onMotionChange = () => {
      if (reduced.matches) { stop(); ctx.clearRect(0, 0, width, height) }
      else start()
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    document.addEventListener('visibilitychange', onVisibility)
    reduced.addEventListener?.('change', onMotionChange)
    start()

    return () => {
      stop()
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      reduced.removeEventListener?.('change', onMotionChange)
    }
  }, [scene, active, compact, variant])

  if (!scene || !builders[scene]) return null
  return <div className={`scenery-layer scenery-${variant} ${active ? 'animated' : ''}`} data-scene={scene} aria-hidden="true">
    <div className="scenery-art"/>
    <div className="scenery-veil"/>
    {active && <canvas ref={canvasRef} className={`scenery-canvas ${scene === 'sakura' ? 'soft' : ''}`}/>}
  </div>
}
