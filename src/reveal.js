import { useLayoutEffect } from 'react'

export function useScrollReveal(containerRef, key) {
  useLayoutEffect(() => {
    const root = containerRef.current
    if (!root) return
    const items = [...root.querySelectorAll('[data-reveal]')]
    if (!items.length) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)
    if (reduced) {
      root.classList.remove('reveal-ready')
      items.forEach(el => {
        el.style.removeProperty('--reveal-delay')
        el.classList.add('is-revealed')
      })
      return
    }

    // Measure natural layout positions BEFORE applying the initial pre-reveal translate offset.
    const rootRect = root.getBoundingClientRect()
    const inViewItems = []
    const pending = []
    for (const el of items) {
      if (el.classList.contains('is-revealed')) continue
      const rect = el.getBoundingClientRect()
      if (rect.top < rootRect.bottom + 24 && rect.bottom > rootRect.top - 24) inViewItems.push(el)
      else pending.push(el)
    }

    root.classList.add('reveal-ready')
    let cancelled = false
    let raf = 0
    if (inViewItems.length) {
      inViewItems.forEach((el, i) => {
        el.style.setProperty('--reveal-delay', `${Math.min(i * 22, 130)}ms`)
      })
      raf = requestAnimationFrame(() => {
        if (cancelled) return
        for (const el of inViewItems) el.classList.add('is-revealed')
      })
    }

    let observer = null
    if (pending.length) {
      observer = new IntersectionObserver(entries => {
        let batch = 0
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const el = entry.target
          el.style.setProperty('--reveal-delay', `${Math.min(batch * 24, 120)}ms`)
          batch++
          el.classList.add('is-revealed')
          observer.unobserve(el)
        }
      }, { root, rootMargin: '24px 0px 48px 0px', threshold: 0.01 })
      for (const el of pending) observer.observe(el)
    }

    return () => {
      cancelled = true
      if (raf) cancelAnimationFrame(raf)
      observer?.disconnect()
    }
  }, [containerRef, key])
}
