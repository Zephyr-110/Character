import { useEffect, useRef } from 'react'
import { TOP_TABS } from './back-stack.js'

export const EDGE_SWIPE_WIDTH = 36

export function classifyHorizontalGesture({ startX, dx, page, mobileOpen, tabs = TOP_TABS, edgeWidth = EDGE_SWIPE_WIDTH }) {
  if (!dx) return { kind: 'none' }
  if (mobileOpen) {
    return dx < 0 ? { kind: 'close-sidebar' } : { kind: 'none' }
  }
  if (dx > 0 && (startX <= edgeWidth || page === 'home')) {
    return { kind: 'open-sidebar' }
  }
  const idx = tabs.indexOf(page)
  if (idx === -1) return { kind: 'none' }
  if (dx < 0) {
    const target = tabs[idx + 1]
    return target ? { kind: 'tab', dir: 1, target } : { kind: 'rubber', dir: 1 }
  }
  const prev = tabs[idx - 1]
  return prev ? { kind: 'tab', dir: -1, target: prev } : { kind: 'open-sidebar' }
}

export function shouldCommitSidebar(dx, velocity, width, opening) {
  const threshold = Math.max(56, width * 0.28)
  if (opening) return dx >= threshold || (dx >= 28 && velocity >= 0.35)
  return -dx >= threshold || (-dx >= 28 && velocity <= -0.35)
}

export function shouldCommitTab(dx, velocity, width) {
  const threshold = Math.min(82, Math.max(52, width * 0.2))
  return Math.abs(dx) >= threshold || (Math.abs(dx) >= 24 && Math.sign(dx) * velocity >= 0.38)
}

function insideHorizontalScroller(target, boundary) {
  for (let el = target; el && el !== boundary; el = el.parentElement) {
    if (el.matches?.('.hero, .filters, .targets, .studio-tools, .bag-tabs, input, textarea, select, [contenteditable="true"]')) {
      return true
    }
    const style = getComputedStyle(el)
    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2) {
      return true
    }
  }
  return false
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v))

export function useMobileGestures({ appRef, mainRef, page, enabled, mobileOpen, setMobile, onSwitchTab }) {
  const stateRef = useRef({ page, enabled, mobileOpen, setMobile, onSwitchTab })
  stateRef.current = { page, enabled, mobileOpen, setMobile, onSwitchTab }

  useEffect(() => {
    const root = appRef.current
    if (!root) return
    const narrow = () => matchMedia('(max-width: 780px)').matches
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
    let drag = null

    function clearInline(sidebar, view, nav) {
      root.classList.remove('dragging-menu')
      root.style.removeProperty('--drag-progress')
      if (sidebar) {
        sidebar.style.transform = ''
        sidebar.style.transition = ''
      }
      if (view) {
        view.style.transform = ''
        view.style.transition = ''
      }
      if (nav) nav.style.removeProperty('--tab-drag')
    }

    function onStart(e) {
      const { enabled: ok, mobileOpen: open } = stateRef.current
      if (!ok || !narrow() || e.touches.length !== 1 || document.querySelector('dialog[open]')) {
        drag = null
        return
      }
      const touch = e.touches[0]
      const startX = touch.clientX
      const startY = touch.clientY
      if (!open && startX > EDGE_SWIPE_WIDTH && insideHorizontalScroller(e.target, root)) {
        drag = null
        return
      }
      drag = {
        startX,
        startY,
        lastX: startX,
        sampleX: startX,
        sampleTime: e.timeStamp,
        lastTime: e.timeStamp,
        locked: false,
        rejected: false,
        intent: null,
        sidebarW: 280,
      }
    }

    function onMove(e) {
      if (!drag || drag.rejected) return
      if (e.touches.length !== 1) { drag.rejected = true; return }
      const touch = e.touches[0]
      const dx = touch.clientX - drag.startX
      const dy = touch.clientY - drag.startY

      if (!drag.locked) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 11) return
        if (Math.abs(dx) < Math.abs(dy) * 1.35) {
          drag.rejected = true
          return
        }
        const { page: curPage, mobileOpen: open } = stateRef.current
        const intent = classifyHorizontalGesture({ startX: drag.startX, dx, page: curPage, mobileOpen: open })
        if (intent.kind === 'none') {
          drag.rejected = true
          return
        }
        drag.locked = true
        drag.intent = intent
        if (intent.kind === 'open-sidebar' || intent.kind === 'close-sidebar') {
          root.classList.add('dragging-menu')
          const sidebar = root.querySelector('.sidebar')
          drag.sidebarW = sidebar?.offsetWidth || Math.min(280, window.innerWidth * 0.85)
          if (sidebar) sidebar.style.transition = 'none'
        }
      }

      if (e.cancelable) e.preventDefault()

      if (e.timeStamp - drag.sampleTime > 80) {
        drag.sampleTime = drag.lastTime
        drag.sampleX = drag.lastX
      }
      drag.lastX = touch.clientX
      drag.lastTime = e.timeStamp

      const sidebar = root.querySelector('.sidebar')
      const view = mainRef.current?.firstElementChild
      const nav = root.querySelector('.bottom-nav')
      const isReduced = reduced()

      if (drag.intent.kind === 'open-sidebar' || drag.intent.kind === 'close-sidebar') {
        const opening = drag.intent.kind === 'open-sidebar'
        const progress = opening
          ? clamp(dx / drag.sidebarW, 0, 1)
          : clamp(1 + dx / drag.sidebarW, 0, 1)
        root.style.setProperty('--drag-progress', progress.toFixed(3))
        if (sidebar) {
          sidebar.style.transform = `translate3d(${((progress - 1) * drag.sidebarW).toFixed(1)}px, 0, 0)`
        }
      } else if (!isReduced) {
        const isTab = drag.intent.kind === 'tab'
        const factor = isTab ? 0.34 : 0.14
        const limited = clamp(dx * factor, -110, 110)
        if (view) {
          view.style.transition = 'none'
          view.style.transform = `translate3d(${limited.toFixed(1)}px, 0, 0)`
        }
        if (isTab && nav) {
          const offset = clamp(-dx / Math.max(260, window.innerWidth), -0.68, 0.68)
          nav.style.setProperty('--tab-drag', offset.toFixed(3))
        }
      }
    }

    function finish(e, cancelled = false) {
      if (!drag) return
      const current = drag
      drag = null
      if (!current.locked || !current.intent) return

      const dx = current.lastX - current.startX
      const elapsed = (e?.timeStamp || current.lastTime) - current.sampleTime
      const velocity = elapsed > 0 && elapsed < 140 ? (current.lastX - current.sampleX) / elapsed : 0
      const sidebar = root.querySelector('.sidebar')
      const view = mainRef.current?.firstElementChild
      const nav = root.querySelector('.bottom-nav')
      const { setMobile: setMenu, onSwitchTab: switchTab } = stateRef.current

      if (current.intent.kind === 'open-sidebar' || current.intent.kind === 'close-sidebar') {
        const opening = current.intent.kind === 'open-sidebar'
        const commit = !cancelled && shouldCommitSidebar(dx, velocity, current.sidebarW, opening)
        const nextOpen = opening ? commit : !commit
        if (sidebar && !reduced()) {
          sidebar.style.transition = 'transform .24s cubic-bezier(.22, 1, .36, 1)'
          sidebar.style.transform = nextOpen ? 'translate3d(0, 0, 0)' : `translate3d(${-current.sidebarW}px, 0, 0)`
          root.style.setProperty('--drag-progress', nextOpen ? '1' : '0')
          setTimeout(() => {
            clearInline(sidebar, view, nav)
            setMenu(nextOpen)
          }, 230)
        } else {
          clearInline(sidebar, view, nav)
          setMenu(nextOpen)
        }
        return
      }

      if (nav) nav.style.removeProperty('--tab-drag')
      if (!cancelled && current.intent.kind === 'tab' && shouldCommitTab(dx, velocity, window.innerWidth)) {
        clearInline(sidebar, view, nav)
        switchTab(current.intent.target)
        return
      }
      if (view && !reduced()) {
        view.style.transition = 'transform .26s cubic-bezier(.22, 1.08, .36, 1)'
        view.style.transform = 'translate3d(0, 0, 0)'
        setTimeout(() => clearInline(sidebar, view, nav), 260)
      } else {
        clearInline(sidebar, view, nav)
      }
    }

    const onEnd = e => finish(e, false)
    const onCancel = e => finish(e, true)

    root.addEventListener('touchstart', onStart, { passive: true })
    root.addEventListener('touchmove', onMove, { passive: false })
    root.addEventListener('touchend', onEnd, { passive: true })
    root.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      root.removeEventListener('touchstart', onStart)
      root.removeEventListener('touchmove', onMove)
      root.removeEventListener('touchend', onEnd)
      root.removeEventListener('touchcancel', onCancel)
    }
  }, [appRef, mainRef])
}
