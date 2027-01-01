export function detectMotionProfile({
  reducedMotion = false,
  saveData = false,
  effectiveType = '',
  hardwareConcurrency = 8,
  deviceMemory = 8,
} = {}) {
  const staticBg = Boolean(saveData) || effectiveType === 'slow-2g' || effectiveType === '2g'
  const lowEnd = (hardwareConcurrency > 0 && hardwareConcurrency <= 4) ||
    (deviceMemory > 0 && deviceMemory <= 4)
  const calm = Boolean(reducedMotion) || staticBg || lowEnd
  return { reduced: Boolean(reducedMotion), saveData: Boolean(saveData), staticBg, lowEnd, calm }
}

export function createMotion() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)')
  const readProfile = () => {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    return detectMotionProfile({
      reducedMotion: reduced.matches,
      saveData: conn?.saveData,
      effectiveType: conn?.effectiveType,
      hardwareConcurrency: navigator.hardwareConcurrency || 8,
      deviceMemory: navigator.deviceMemory || 8,
    })
  }

  let profile = readProfile()
  const syncProfileClasses = () => {
    profile = readProfile()
    document.documentElement.classList.toggle('is-static-bg', profile.staticBg)
    document.documentElement.classList.toggle('is-lite-motion', profile.calm)
  }
  syncProfileClasses()
  reduced.addEventListener?.('change', syncProfileClasses)

  const calm = () => profile.calm
  const staticBg = () => profile.staticBg
  const hasLinear = typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', 'linear(0, 1)')
  const SPRING = hasLinear
    ? 'linear(0, .009, .035 2.1%, .141, .281 6.7%, .723 12.9%, .938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, .991, .977 51%, .974 53.8%, .975 57.1%, .997 69.8%, 1.003 76.9%, 1)'
    : 'cubic-bezier(.34, 1.56, .64, 1)'
  const SPRING_SOFT = hasLinear
    ? 'linear(0, .006, .025 2.8%, .101 6.1%, .539 18.9%, .721 25.3%, .849 31.5%, .937 38.1%, .968 41.8%, .991 45.7%, 1.006 50.1%, 1.015 55%, 1.017 63.9%, 1.001)'
    : 'cubic-bezier(.22, 1.18, .36, 1)'

  const shift = document.querySelector('.gallery-shift')
  const hero = document.querySelector('.hero')
  const panelWrap = document.querySelector('#panel-wrap')
  const panel = document.querySelector('#panel')
  const mark = document.querySelector('#mark')
  const bars = [...document.querySelectorAll('#mark .bar')]

  const spring = v => ({ v, t: v, vel: 0 })
  const S = { px: spring(0), py: spring(0), rx: spring(0), ry: spring(0) }
  let raf = 0
  let last = 0
  function step(now) {
    if (document.hidden || calm()) { raf = 0; last = 0; return }
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    let moving = false
    for (const s of Object.values(S)) {
      const force = (s.t - s.v) * 90 - s.vel * 15
      s.vel += force * dt
      s.v += s.vel * dt
      if (Math.abs(s.t - s.v) > 0.0005 || Math.abs(s.vel) > 0.0005) moving = true
    }
    if (shift) shift.style.transform = `translate3d(${(-S.px.v * 40).toFixed(2)}px, ${(-S.py.v * 26).toFixed(2)}px, 0)`
    if (hero) hero.style.translate = `${(S.px.v * 10).toFixed(2)}px ${(S.py.v * 6).toFixed(2)}px`
    if (panelWrap) panelWrap.style.transform = `perspective(1400px) rotateX(${S.rx.v.toFixed(3)}deg) rotateY(${S.ry.v.toFixed(3)}deg)`
    raf = moving ? requestAnimationFrame(step) : 0
    if (!raf) last = 0
  }
  const kick = () => { if (!raf && !document.hidden && !calm()) raf = requestAnimationFrame(step) }

  function onPointer(e) {
    if (calm() || !fine.matches || document.hidden) return
    const x = e.clientX, y = e.clientY
    S.px.t = x / innerWidth - 0.5
    S.py.t = y / innerHeight - 0.5
    if (panel) {
      const r = panel.getBoundingClientRect()
      panel.style.setProperty('--mx', `${x - r.left}px`)
      panel.style.setProperty('--my', `${y - r.top}px`)
      const dx = Math.max(r.left - x, 0, x - r.right)
      const dy = Math.max(r.top - y, 0, y - r.bottom)
      const inside = dx === 0 && dy === 0
      panel.style.setProperty('--glow', String(Math.max(0, 1 - Math.hypot(dx, dy) / 180)))
      const typing = panel.contains(document.activeElement) && document.activeElement.matches('input')
      const k = inside ? (typing ? 0.35 : 1) : 0
      S.ry.t = ((x - (r.left + r.width / 2)) / r.width) * 5 * k
      S.rx.t = -((y - (r.top + r.height / 2)) / r.height) * 4 * k
    }
    kick()
  }
  function onLeave() {
    S.px.t = S.py.t = S.rx.t = S.ry.t = 0
    panel?.style.setProperty('--glow', '0')
    kick()
  }

  let lastPulse = 0
  function pulse(input) {
    if (calm()) return
    const now = performance.now()
    if (now - lastPulse < 45) return
    lastPulse = now
    const boost = input.type === 'password' ? 1.2 : 1
    bars.forEach((bar, i) => {
      const peak = (0.55 + Math.random() * 0.95) * boost
      bar.animate([{ transform: `scaleY(${peak.toFixed(2)})` }, { transform: 'scaleY(.8)' }], { duration: 340 + i * 26, easing: SPRING })
    })
    if (mark && mark.querySelectorAll('.ring').length < 4) {
      const ring = document.createElement('span')
      ring.className = 'ring'
      mark.append(ring)
      ring.animate(
        [{ opacity: 0.78, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.9)' }],
        { duration: 720, easing: 'cubic-bezier(.2, .7, .3, 1)' },
      ).onfinish = () => ring.remove()
    }
    const icon = input.parentElement?.querySelector('.input-icon')
    if (icon) {
      icon.animate([{ transform: 'scale(1.2)' }, { transform: 'scale(1.08)' }], { duration: 280, easing: SPRING })
    }
    if (input.getAttribute('aria-invalid') !== 'true') {
      input.animate(
        [
          { boxShadow: '0 0 0 3px #8df2d248, 0 0 24px #8df2d236' },
          { boxShadow: '0 0 0 3px #8df2d21c, 0 8px 24px #03071645' },
        ],
        { duration: 420, easing: 'ease-out' },
      )
    }
  }

  function bindButton(btn) {
    btn.addEventListener('pointermove', e => {
      if (calm() || !fine.matches || btn.disabled) return
      const r = btn.getBoundingClientRect()
      const mx = e.clientX - r.left, my = e.clientY - r.top
      btn.style.setProperty('--sx', `${mx}px`)
      btn.style.setProperty('--sy', `${my}px`)
      const tx = Math.max(-6, Math.min(6, (mx - r.width / 2) * 0.05))
      const ty = Math.max(-3, Math.min(3, (my - r.height / 2) * 0.18))
      btn.style.translate = `${tx.toFixed(1)}px ${(ty - 1).toFixed(1)}px`
    })
    btn.addEventListener('pointerleave', () => { btn.style.translate = '' })
    btn.addEventListener('pointerdown', e => {
      if (calm() || btn.disabled) return
      const r = btn.getBoundingClientRect()
      const dot = document.createElement('span')
      dot.className = 'ripple'
      dot.style.left = `${e.clientX - r.left}px`
      dot.style.top = `${e.clientY - r.top}px`
      btn.append(dot)
      const size = (Math.hypot(r.width, r.height) / 18) * 2.2
      dot.animate(
        [{ transform: 'scale(0)', opacity: 0.55 }, { transform: `scale(${size})`, opacity: 0 }],
        { duration: 700, easing: 'cubic-bezier(.2, .7, .3, 1)' },
      ).onfinish = () => dot.remove()
    })
  }

  let flashTimer = 0
  function shake() {
    if (panel) {
      panel.classList.add('is-error-flash')
      clearTimeout(flashTimer)
      flashTimer = setTimeout(() => panel.classList.remove('is-error-flash'), 680)
      if (!calm()) {
        panel.animate(
          [
            { translate: '0 0' }, { translate: '-11px 0' }, { translate: '10px 0' },
            { translate: '-7px 0' }, { translate: '5px 0' }, { translate: '-2px 0' }, { translate: '0 0' },
          ],
          { duration: 480, easing: 'ease-out' },
        )
      }
    }
    if (!fine.matches) navigator.vibrate?.([16, 40, 16])
  }

  let flipAnim = null
  function flip(el, from) {
    if (!el || !from || calm()) return
    flipAnim?.cancel()
    const to = el.offsetHeight
    if (Math.abs(to - from) < 2) return
    el.style.overflow = 'hidden'
    flipAnim = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 520, easing: SPRING_SOFT })
    const clear = () => { el.style.overflow = ''; flipAnim = null }
    flipAnim.onfinish = clear
    flipAnim.oncancel = clear
  }

  function success(btn, label, setButtonState) {
    btn.classList.add('is-success')
    setButtonState(btn, { label, loading: false, disabled: true })
    const arrow = btn.querySelector('.btn-arrow')
    if (arrow) arrow.textContent = '✓'
    if (calm()) return Promise.resolve()
    return new Promise(resolve => {
      setTimeout(() => document.body.classList.add('is-leaving'), 260)
      setTimeout(resolve, 900)
    })
  }

  let suppressDepth = 0
  function suppressFocus(fn) {
    suppressDepth++
    try { return fn() } finally { suppressDepth-- }
  }

  function init() {
    addEventListener('pointermove', onPointer, { passive: true })
    document.documentElement.addEventListener('pointerleave', onLeave)
    addEventListener('blur', onLeave)
    panel?.addEventListener('input', e => {
      if (e.target.matches?.('input:not([type=checkbox])')) {
        document.body.classList.add('is-focus')
        pulse(e.target)
      }
    })
    const syncFocus = () => {
      if (suppressDepth > 0) return
      const el = document.activeElement
      document.body.classList.toggle('is-focus', !!(panel?.contains(el) && el.matches('input:not([type=checkbox])')))
    }
    panel?.addEventListener('focusin', syncFocus)
    panel?.addEventListener('focusout', () => setTimeout(syncFocus, 0))
    for (const btn of document.querySelectorAll('button.primary')) bindButton(btn)
    const forgotBtn = document.querySelector('#forgot-toggle')
    const helpDrawer = document.querySelector('#help-drawer')
    if (forgotBtn && helpDrawer) {
      forgotBtn.onclick = () => {
        const prev = panel?.offsetHeight || 0
        const nextOpen = helpDrawer.hidden
        helpDrawer.hidden = !nextOpen
        forgotBtn.setAttribute('aria-expanded', String(nextOpen))
        if (prev) flip(panel, prev)
      }
    }
    document.addEventListener('visibilitychange', () => {
      document.body.classList.toggle('is-hidden', document.hidden)
      if (document.hidden && raf) {
        cancelAnimationFrame(raf)
        raf = 0
        last = 0
      }
    })
  }

  return { init, flip, shake, success, suppressFocus, calm, staticBg, SPRING }
}
