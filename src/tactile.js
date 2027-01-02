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

    // 2. rAF-throttled desktop cursor rim glow on glass cards & open modals (cached rect, zero layout thrash)
    const GLOW_SEL = '.world-card, .thread, .scenario-card, .islander, .huideng-banner, dialog[open]'
    let lastGlowEl = null
    let lastGlowRect = null
    let glowRaf = 0
    let pendingX = 0, pendingY = 0
    const clearGlow = () => {
      if (glowRaf) { cancelAnimationFrame(glowRaf); glowRaf = 0 }
      if (lastGlowEl) {
        lastGlowEl.style.setProperty('--glow', '0')
        lastGlowEl = null
        lastGlowRect = null
      }
    }
    const flushGlow = () => {
      glowRaf = 0
      if (!lastGlowEl || !lastGlowRect) return
      lastGlowEl.style.setProperty('--mx', `${(pendingX - lastGlowRect.left).toFixed(1)}px`)
      lastGlowEl.style.setProperty('--my', `${(pendingY - lastGlowRect.top).toFixed(1)}px`)
      lastGlowEl.style.setProperty('--glow', '1')
    }
    const onPointerMove = e => {
      if (profile.calm || !fine?.matches || document.hidden) return
      const el = e.target?.closest?.(GLOW_SEL)
      if (lastGlowEl && lastGlowEl !== el) {
        lastGlowEl.style.setProperty('--glow', '0')
        lastGlowRect = null
      }
      if (!el) {
        lastGlowEl = null
        lastGlowRect = null
        return
      }
      if (lastGlowEl !== el) {
        lastGlowEl = el
        lastGlowRect = el.getBoundingClientRect()
      }
      pendingX = e.clientX
      pendingY = e.clientY
      if (!glowRaf) glowRaf = requestAnimationFrame(flushGlow)
    }

    const root = appRef?.current || document
    root.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.documentElement.addEventListener('pointerleave', clearGlow)

    return () => {
      reduced?.removeEventListener?.('change', syncProfile)
      document.removeEventListener('visibilitychange', onVisibility)
      root.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointermove', onPointerMove)
      document.documentElement.removeEventListener('pointerleave', clearGlow)
      clearGlow()
    }
  }, [appRef])
}
