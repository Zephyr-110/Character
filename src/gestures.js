import { useEffect, useLayoutEffect, useRef } from 'react'
import { TOP_TABS } from './back-stack.js'
import { triggerHaptic } from './native-bridge.js'

export const EDGE_SWIPE_WIDTH = 36

export function classifyChatGesture({ startX, dx, width, drawerOpen, canOpenDrawer, canBack, edgeWidth = EDGE_SWIPE_WIDTH }) {
  if (!dx) return { kind: 'none' }
  if (drawerOpen) {
    return dx > 0 ? { kind: 'close-drawer' } : { kind: 'none' }
  }
  if (dx < 0 && canOpenDrawer && startX >= width - edgeWidth) {
    return { kind: 'open-drawer' }
  }
  if (dx > 0 && canBack && startX <= Math.min(28, edgeWidth)) {
    return { kind: 'edge-back' }
  }
  return { kind: 'none' }
}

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

export function sidebarSnapDuration(progress, nextOpen) {
  const p = Math.max(0, Math.min(1, Number(progress) || 0))
  const remaining = nextOpen ? 1 - p : p
  if (remaining <= 0.01) return 0
  return Math.round(Math.max(115, Math.min(240, 105 + remaining * 135)))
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
  const pendingClearRef = useRef(null)
  const abortRef = useRef(null)

  function clearDragStyles(root, view = mainRef.current?.firstElementChild) {
    if (!root) return
    const sidebar = root.querySelector('.sidebar')
    const nav = root.querySelector('.bottom-nav')
    root.classList.remove('dragging-menu', 'dragging-snap')
    root.style.removeProperty('--drag-progress')
    root.style.removeProperty('--snap-ms')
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

  // Synchronize drag-layer teardown with React's DOM commit of `.menu-open`
  // so there is neither a 1-frame flicker nor a replay of CSS `drawer-in`.
  useLayoutEffect(() => {
    const root = appRef.current
    if (!root) return
    if (pendingClearRef.current === mobileOpen) {
      pendingClearRef.current = null
      clearDragStyles(root)
    }
    if (!mobileOpen) {
      root.classList.remove('menu-settled')
    }
  }, [mobileOpen, appRef])

  useLayoutEffect(() => {
    if (!enabled) {
      pendingClearRef.current = null
      abortRef.current?.()
    }
  }, [enabled])

  useEffect(() => {
    const root = appRef.current
    if (!root) return
    const narrow = () => matchMedia('(max-width: 780px)').matches
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
    let drag = null
    let cancelPendingSnap = null

    function stopSnap() {
      if (cancelPendingSnap) {
        const fn = cancelPendingSnap
        cancelPendingSnap = null
        fn()
      }
    }

    abortRef.current = () => {
      drag = null
      stopSnap()
      clearDragStyles(root)
    }

    function onStart(e) {
      const { enabled: ok, mobileOpen: open } = stateRef.current
      if (!ok || !narrow() || e.touches.length !== 1 || document.querySelector('dialog[open]')) {
        drag = null
        return
      }
      if (cancelPendingSnap) {
        stopSnap()
        pendingClearRef.current = null
        clearDragStyles(root)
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
        progress: open ? 1 : 0,
      }
    }

    function onMove(e) {
      if (!drag || drag.rejected) return
      if (!stateRef.current.enabled) {
        finish(e, true)
        return
      }
      if (e.touches.length !== 1) {
        if (drag.locked) finish(e, true)
        else drag.rejected = true
        return
      }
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
          root.classList.remove('dragging-snap')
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
        drag.progress = progress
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
        if (commit) triggerHaptic('tick')

        const settle = () => {
          if (!stateRef.current.enabled && nextOpen) {
            clearDragStyles(root, view)
            return
          }
          if (nextOpen) {
            // Suppress CSS `drawer-in` & backdrop `reveal` — the drawer is already open.
            root.classList.add('menu-settled')
          }
          if (nextOpen !== stateRef.current.mobileOpen) {
            pendingClearRef.current = nextOpen
            setMenu(nextOpen)
          } else {
            clearDragStyles(root, view)
          }
        }

        const ms = sidebar && !reduced() ? sidebarSnapDuration(current.progress, nextOpen) : 0
        if (ms > 0 && sidebar) {
          root.classList.add('dragging-snap')
          root.style.setProperty('--snap-ms', `${ms}ms`)
          sidebar.style.transition = `transform ${ms}ms cubic-bezier(.22, 1, .36, 1)`
          sidebar.style.transform = nextOpen ? 'translate3d(0, 0, 0)' : `translate3d(${-current.sidebarW}px, 0, 0)`
          root.style.setProperty('--drag-progress', nextOpen ? '1' : '0')

          let done = false
          let timer = 0
          const cleanup = () => {
            clearTimeout(timer)
            sidebar.removeEventListener('transitionend', onEndSnap)
            cancelPendingSnap = null
          }
          const finishSnap = () => {
            if (done) return
            done = true
            cleanup()
            settle()
          }
          const onEndSnap = ev => {
            if (ev.target === sidebar && ev.propertyName === 'transform') finishSnap()
          }
          cancelPendingSnap = () => {
            done = true
            cleanup()
          }
          sidebar.addEventListener('transitionend', onEndSnap)
          timer = setTimeout(finishSnap, ms + 45)
        } else {
          settle()
        }
        return
      }

      if (nav) nav.style.removeProperty('--tab-drag')
      if (!cancelled && current.intent.kind === 'tab' && shouldCommitTab(dx, velocity, window.innerWidth)) {
        triggerHaptic('tick')
        clearDragStyles(root, view)
        switchTab(current.intent.target)
        return
      }
      if (view && !reduced()) {
        view.style.transition = 'transform .26s cubic-bezier(.22, 1.08, .36, 1)'
        view.style.transform = 'translate3d(0, 0, 0)'
        const timer = setTimeout(() => {
          cancelPendingSnap = null
          clearDragStyles(root, view)
        }, 260)
        cancelPendingSnap = () => clearTimeout(timer)
      } else {
        clearDragStyles(root, view)
      }
    }

    const onEnd = e => finish(e, false)
    const onCancel = e => finish(e, true)

    root.addEventListener('touchstart', onStart, { passive: true })
    root.addEventListener('touchmove', onMove, { passive: false })
    root.addEventListener('touchend', onEnd, { passive: true })
    root.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      abortRef.current = null
      stopSnap()
      clearDragStyles(root)
      root.removeEventListener('touchstart', onStart)
      root.removeEventListener('touchmove', onMove)
      root.removeEventListener('touchend', onEnd)
      root.removeEventListener('touchcancel', onCancel)
    }
  }, [appRef, mainRef])
}

/**
 * Interactive follow-the-finger gestures inside the chat room (<= 1080px):
 * - Swipe right anywhere on the open right drawer (World / God chat) to dismiss
 * - Swipe left from the right edge to pull out the right drawer
 * - Swipe right from the left edge to go back with a tactile edge indicator
 */
export function useChatGestures({ roomRef, drawerRef, drawerOpen, setDrawerOpen, canOpenDrawer = true, onBack }) {
  const stateRef = useRef({ drawerOpen, setDrawerOpen, canOpenDrawer, onBack })
  stateRef.current = { drawerOpen, setDrawerOpen, canOpenDrawer, onBack }
  const pendingClearRef = useRef(null)
  const abortRef = useRef(null)

  function clearBioDragStyles(room) {
    if (!room) return
    const drawer = drawerRef?.current || room.querySelector('.bio')
    const main = room.querySelector('.chat-main')
    room.classList.remove('dragging-bio', 'dragging-bio-snap', 'dragging-back', 'dragging-back-ready')
    room.style.removeProperty('--bio-drag-progress')
    room.style.removeProperty('--bio-snap-ms')
    room.style.removeProperty('--back-progress')
    if (drawer) {
      drawer.style.transform = ''
      drawer.style.transition = ''
    }
    if (main) {
      main.style.transform = ''
      main.style.transition = ''
    }
  }

  useLayoutEffect(() => {
    const room = roomRef.current
    if (!room) return
    if (pendingClearRef.current === drawerOpen) {
      pendingClearRef.current = null
      clearBioDragStyles(room)
    }
    if (!drawerOpen) {
      room.classList.remove('bio-settled')
    }
  }, [drawerOpen, roomRef])

  useEffect(() => {
    const room = roomRef.current
    if (!room) return
    const narrow = () => matchMedia('(max-width: 1080px)').matches
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
    let drag = null
    let cancelPendingSnap = null

    function stopSnap() {
      if (cancelPendingSnap) {
        const fn = cancelPendingSnap
        cancelPendingSnap = null
        fn()
      }
    }

    abortRef.current = () => {
      drag = null
      stopSnap()
      clearBioDragStyles(room)
    }

    function onStart(e) {
      if (!narrow() || e.touches.length !== 1 || document.querySelector('dialog[open]')) {
        drag = null
        return
      }
      if (window.getSelection?.()?.toString()) {
        drag = null
        return
      }
      if (cancelPendingSnap) {
        stopSnap()
        pendingClearRef.current = null
        clearBioDragStyles(room)
      }
      const touch = e.touches[0]
      const { drawerOpen: open, canOpenDrawer: canOpen, onBack: backFn } = stateRef.current
      const target = e.target
      // Never hijack editable inputs or horizontal scrollers unless starting strictly from a screen edge
      const onEdge = touch.clientX <= 28 || touch.clientX >= window.innerWidth - EDGE_SWIPE_WIDTH
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) {
        drag = null
        return
      }
      if (!open && !onEdge) {
        drag = null
        return
      }
      if (!open && !canOpen && !backFn) {
        drag = null
        return
      }
      if (open && insideHorizontalScroller(target, room)) {
        drag = null
        return
      }
      drag = {
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        sampleX: touch.clientX,
        sampleTime: e.timeStamp,
        lastTime: e.timeStamp,
        locked: false,
        rejected: false,
        intent: null,
        drawerW: 320,
        progress: open ? 1 : 0,
        hapticFired: false,
      }
    }

    function onMove(e) {
      if (!drag || drag.rejected) return
      if (document.querySelector('dialog[open]')) {
        finish(e, true)
        return
      }
      if (e.touches.length !== 1) {
        if (drag.locked) finish(e, true)
        else drag.rejected = true
        return
      }
      const touch = e.touches[0]
      const dx = touch.clientX - drag.startX
      const dy = touch.clientY - drag.startY

      if (!drag.locked) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 11) return
        if (Math.abs(dx) < Math.abs(dy) * 1.35) {
          drag.rejected = true
          return
        }
        const { drawerOpen: open, canOpenDrawer: canOpen, onBack: backFn } = stateRef.current
        const intent = classifyChatGesture({
          startX: drag.startX,
          dx,
          width: window.innerWidth,
          drawerOpen: open,
          canOpenDrawer: canOpen,
          canBack: Boolean(backFn),
        })
        if (intent.kind === 'none') {
          drag.rejected = true
          return
        }
        drag.locked = true
        drag.intent = intent
        if (intent.kind === 'open-drawer' || intent.kind === 'close-drawer') {
          room.classList.remove('dragging-bio-snap')
          room.classList.add('dragging-bio')
          const drawer = drawerRef?.current || room.querySelector('.bio')
          drag.drawerW = drawer?.offsetWidth || Math.min(340, window.innerWidth * 0.88)
          if (drawer) drawer.style.transition = 'none'
        } else if (intent.kind === 'edge-back') {
          room.classList.add('dragging-back')
        }
      }

      if (e.cancelable) e.preventDefault()

      if (e.timeStamp - drag.sampleTime > 80) {
        drag.sampleTime = drag.lastTime
        drag.sampleX = drag.lastX
      }
      drag.lastX = touch.clientX
      drag.lastTime = e.timeStamp

      const drawer = drawerRef?.current || room.querySelector('.bio')
      const main = room.querySelector('.chat-main')
      const isReduced = reduced()

      if (drag.intent.kind === 'open-drawer' || drag.intent.kind === 'close-drawer') {
        const opening = drag.intent.kind === 'open-drawer'
        const progress = opening
          ? clamp(-dx / drag.drawerW, 0, 1)
          : clamp(1 - dx / drag.drawerW, 0, 1)
        drag.progress = progress
        room.style.setProperty('--bio-drag-progress', progress.toFixed(3))
        if (drawer) {
          const offset = (1 - progress) * drag.drawerW
          drawer.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`
        }
        const crossed = opening ? progress >= 0.3 : progress <= 0.7
        if (crossed && !drag.hapticFired) {
          drag.hapticFired = true
          triggerHaptic('tick')
        } else if (!crossed && drag.hapticFired) {
          drag.hapticFired = false
        }
      } else if (drag.intent.kind === 'edge-back') {
        const threshold = Math.max(76, window.innerWidth * 0.22)
        const p = clamp(dx / threshold, 0, 1.15)
        room.style.setProperty('--back-progress', clamp(p, 0, 1).toFixed(3))
        const ready = p >= 1
        room.classList.toggle('dragging-back-ready', ready)
        if (ready && !drag.hapticFired) {
          drag.hapticFired = true
          triggerHaptic('select')
        } else if (!ready && drag.hapticFired) {
          drag.hapticFired = false
        }
        if (main && !isReduced) {
          const shift = clamp(dx * 0.26, 0, 74)
          main.style.transition = 'none'
          main.style.transform = `translate3d(${shift.toFixed(1)}px, 0, 0)`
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
      const drawer = drawerRef?.current || room.querySelector('.bio')
      const main = room.querySelector('.chat-main')

      if (current.intent.kind === 'open-drawer' || current.intent.kind === 'close-drawer') {
        const opening = current.intent.kind === 'open-drawer'
        const commit = !cancelled && shouldCommitSidebar(opening ? -dx : -dx, opening ? -velocity : -velocity, current.drawerW, opening)
        const nextOpen = opening ? commit : !commit

        const settle = () => {
          if (nextOpen) room.classList.add('bio-settled')
          if (nextOpen !== stateRef.current.drawerOpen) {
            pendingClearRef.current = nextOpen
            stateRef.current.setDrawerOpen(nextOpen)
          } else {
            clearBioDragStyles(room)
          }
        }

        const ms = drawer && !reduced() ? sidebarSnapDuration(current.progress, nextOpen) : 0
        if (ms > 0 && drawer) {
          room.classList.add('dragging-bio-snap')
          room.style.setProperty('--bio-snap-ms', `${ms}ms`)
          drawer.style.transition = `transform ${ms}ms cubic-bezier(.22, 1, .36, 1)`
          drawer.style.transform = nextOpen ? 'translate3d(0, 0, 0)' : `translate3d(${current.drawerW}px, 0, 0)`
          room.style.setProperty('--bio-drag-progress', nextOpen ? '1' : '0')

          let done = false
          let timer = 0
          const cleanup = () => {
            clearTimeout(timer)
            drawer.removeEventListener('transitionend', onEndSnap)
            cancelPendingSnap = null
          }
          const finishSnap = () => {
            if (done) return
            done = true
            cleanup()
            settle()
          }
          const onEndSnap = ev => {
            if (ev.target === drawer && ev.propertyName === 'transform') finishSnap()
          }
          cancelPendingSnap = () => {
            done = true
            cleanup()
          }
          drawer.addEventListener('transitionend', onEndSnap)
          timer = setTimeout(finishSnap, ms + 45)
        } else {
          settle()
        }
        return
      }

      if (current.intent.kind === 'edge-back') {
        const threshold = Math.max(76, window.innerWidth * 0.22)
        const commit = !cancelled && (dx >= threshold || (dx >= 34 && velocity >= 0.42))
        if (commit) {
          if (!current.hapticFired) triggerHaptic('select')
          clearBioDragStyles(room)
          stateRef.current.onBack?.()
          return
        }
        room.classList.remove('dragging-back', 'dragging-back-ready')
        room.style.removeProperty('--back-progress')
        if (main && !reduced()) {
          main.style.transition = 'transform .22s cubic-bezier(.22, 1.08, .36, 1)'
          main.style.transform = 'translate3d(0, 0, 0)'
          const timer = setTimeout(() => {
            cancelPendingSnap = null
            clearBioDragStyles(room)
          }, 220)
          cancelPendingSnap = () => clearTimeout(timer)
        } else {
          clearBioDragStyles(room)
        }
      }
    }

    const onEnd = e => finish(e, false)
    const onCancel = e => finish(e, true)

    room.addEventListener('touchstart', onStart, { passive: true })
    room.addEventListener('touchmove', onMove, { passive: false })
    room.addEventListener('touchend', onEnd, { passive: true })
    room.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      abortRef.current = null
      stopSnap()
      clearBioDragStyles(room)
      room.removeEventListener('touchstart', onStart)
      room.removeEventListener('touchmove', onMove)
      room.removeEventListener('touchend', onEnd)
      room.removeEventListener('touchcancel', onCancel)
    }
  }, [roomRef, drawerRef])
}
