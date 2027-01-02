import { useEffect } from 'react'

/**
 * Restrained, login-page-inspired ambient & tactile layer for the entire Echo app:
 * - Pauses all ambient CSS breathing when tab/app goes to background (zero battery drain)
 * - Adapts automatically to prefers-reduced-motion / saveData / low-end hardware
 * - Adds quiet pointer-origin tap ripples on primary buttons and interactive cards
 * - Adds subtle cursor proximity glass-rim glow (--mx/--my) on desktop cards & dialogs
 * - Adds a gentle keystroke echo pulse on chat / God / search inputs
 */
export function useTactileMotion(appRef) {
  useEffect(() => {
    if (typeof window === 'undefined') return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)')

    const readCalm = () => {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection
      const staticBg = Boolean(conn?.saveData) || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g'
      const lowEnd = ((navigator.hardwareConcurrency || 8) <= 4) || ((navigator.deviceMemory || 8) <= 4)
      return {
        reduced: Boolean(reduced?.matches),
        staticBg,
        calm: Boolean(reduced?.matches) || staticBg || lowEnd,
      }
    }

    let profile = readCalm()
    const syncProfile = () => {
      profile = readCalm()
      document.documentElement.classList.toggle('is-static-bg', profile.staticBg)
      document.documentElement.classList.toggle('is-calm-motion', profile.calm)
    }
    syncProfile()
    reduced?.addEventListener?.('change', syncProfile)

    const onVisibility = () => {
      document.body.classList.toggle('is-hidden', document.hidden)
    }
    onVisibility()
    document.addEventListener('visibilitychange', onVisibility)

    // 1. Quiet ripple from exact tap/click origin (no loud flash, never blocks clicks)
    const RIPPLE_SEL = 'button.primary, button.send:not(.stop), button.create, .scenario-card, .islander, .huideng-banner'
    const onPointerDown = e => {
      if (profile.reduced || !e.isPrimary || e.button !== 0) return
      const target = e.target?.closest?.(RIPPLE_SEL)
      if (!target || target.disabled) return
      const rect = target.getBoundingClientRect()
      if (rect.width < 12 || rect.height < 12) return
      const dot = document.createElement('span')
      dot.className = 'echo-ripple'
      dot.style.left = `${(e.clientX - rect.left).toFixed(1)}px`
      dot.style.top = `${(e.clientY - rect.top).toFixed(1)}px`
      target.append(dot)
      const scale = Math.min(24, (Math.hypot(rect.width, rect.height) / 14) * 1.9)
      const cleanup = () => { clearTimeout(fallbackTimer); dot.remove() }
      const fallbackTimer = setTimeout(cleanup, 720)
      const anim = dot.animate(
        [{ transform: 'translate(-50%,-50%) scale(0)', opacity: 0.34 }, { transform: `translate(-50%,-50%) scale(${scale.toFixed(2)})`, opacity: 0 }],
        { duration: 580, easing: 'cubic-bezier(.22, 1, .36, 1)' },
      )
      anim.onfinish = cleanup
      anim.oncancel = cleanup
    }

    // 2. Subtle desktop cursor rim glow on cards & open modals
    const GLOW_SEL = '.world-card, .thread, .scenario-card, .islander, .huideng-banner, dialog[open]'
    let lastGlowEl = null
    const clearGlow = () => {
      if (lastGlowEl) {
        lastGlowEl.style.setProperty('--glow', '0')
        lastGlowEl = null
      }
    }
    const onPointerMove = e => {
      if (profile.calm || !fine?.matches || document.hidden) return
      const el = e.target?.closest?.(GLOW_SEL)
      if (lastGlowEl && lastGlowEl !== el) {
        lastGlowEl.style.setProperty('--glow', '0')
      }
      if (!el) {
        lastGlowEl = null
        return
      }
      lastGlowEl = el
      const r = el.getBoundingClientRect()
      el.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`)
      el.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`)
      el.style.setProperty('--glow', '1')
    }

    // 3. Whisper keystroke echo pulse on chat, God-view, and search inputs
    let lastPulseAt = 0
    const onInput = e => {
      if (profile.calm || document.hidden) return
      const input = e.target
      if (!input?.matches?.('.composer textarea, .dir-compose textarea, .search input')) return
      const now = performance.now()
      if (now - lastPulseAt < 75) return
      lastPulseAt = now
      const isGod = input.matches('.dir-compose textarea')
      const shell = isGod ? input : input.closest('.composer, .search')
      if (!shell) return
      const accent = isGod ? 'rgba(167, 139, 250, .28)' : 'rgba(138, 244, 211, .24)'
      const rest = isGod ? 'rgba(167, 139, 250, .13)' : 'rgba(138, 244, 211, .10)'
      shell.animate(
        [
          { boxShadow: `0 0 0 4px ${accent}, 0 8px 24px rgba(4, 7, 22, .42)` },
          { boxShadow: `0 0 0 3px ${rest}, 0 8px 22px rgba(4, 7, 22, .32)` },
        ],
        { duration: 360, easing: 'ease-out' },
      )
    }

    const root = appRef?.current || document
    root.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.documentElement.addEventListener('pointerleave', clearGlow)
    root.addEventListener('input', onInput, true)

    return () => {
      reduced?.removeEventListener?.('change', syncProfile)
      document.removeEventListener('visibilitychange', onVisibility)
      root.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointermove', onPointerMove)
      document.documentElement.removeEventListener('pointerleave', clearGlow)
      root.removeEventListener('input', onInput, true)
      clearGlow()
    }
  }, [appRef])
}
