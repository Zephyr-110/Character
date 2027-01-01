import { useLayoutEffect, useRef } from 'react'

export const TOP_TABS = ['home', 'worlds', 'chats', 'groups', 'favorites', 'mine']

export function normalizeRoute(raw = '') {
  const clean = String(raw || '').replace(/^#/, '')
  return clean === 'home' ? '' : clean
}

export function routeKind(route) {
  const r = normalizeRoute(route)
  if (!r) return 'home'
  if (TOP_TABS.includes(r)) return 'tab'
  return 'detail'
}

export function planNavigation(fromRoute, toRoute, currentState = null) {
  const from = normalizeRoute(fromRoute)
  const to = normalizeRoute(toRoute)
  if (from === to) return { mode: 'noop', to }
  const fromKind = routeKind(from)
  const toKind = routeKind(to)
  const hasOverlay = Boolean(currentState?.echoOverlay)
  const depth = Number(currentState?.echoDepth || 0)

  if (toKind === 'detail') {
    const sameWorldSwitch = from.startsWith('worlds/') && to.startsWith('worlds/')
    if (sameWorldSwitch || hasOverlay) {
      return {
        mode: 'replace',
        to,
        state: {
          echoRoute: to,
          echoDepth: Math.max(1, depth),
          echoParent: sameWorldSwitch ? (currentState?.echoParent ?? 'worlds') : from,
          echoBase: currentState?.echoBase || (fromKind === 'home' ? 'home' : undefined),
        },
      }
    }
    return {
      mode: 'push',
      to,
      state: {
        echoRoute: to,
        echoDepth: depth + 1,
        echoParent: from,
        echoBase: currentState?.echoBase || (fromKind === 'home' ? 'home' : undefined),
      },
    }
  }

  if (toKind === 'home') {
    if (fromKind === 'tab' && currentState?.echoBase === 'home' && depth === 1) {
      return { mode: 'pop', steps: hasOverlay ? -2 : -1, to: '' }
    }
    return { mode: 'replace', to: '', state: { echoRoute: '', echoDepth: 0 } }
  }

  // toKind === 'tab'
  if (fromKind === 'home') {
    const state = { echoRoute: to, echoDepth: 1, echoParent: '', echoBase: 'home' }
    return { mode: hasOverlay ? 'replace' : 'push', to, state }
  }

  return {
    mode: 'replace',
    to,
    state: {
      echoRoute: to,
      echoDepth: currentState?.echoBase === 'home' ? 1 : 0,
      echoParent: currentState?.echoBase === 'home' ? '' : undefined,
      echoBase: currentState?.echoBase,
    },
  }
}

function hashUrl(route) {
  const clean = normalizeRoute(route)
  return clean ? `${location.pathname}${location.search}#${clean}` : `${location.pathname}${location.search}`
}

const overlays = []
let seq = 0
let sentinelId = 0
let silentBacks = 0
let routeListener = null
let initialized = false

function pushSentinel() {
  sentinelId = ++seq
  const base = history.state && typeof history.state === 'object' ? history.state : {}
  history.pushState({ ...base, echoOverlay: sentinelId }, '', location.href)
}

function ensureListening() {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  window.addEventListener('popstate', () => {
    if (silentBacks > 0) {
      silentBacks--
      return
    }
    if (overlays.length > 0) {
      const top = overlays.at(-1)
      top.onBack.current?.()
      setTimeout(() => {
        if (overlays.length > 0 && !history.state?.echoOverlay) pushSentinel()
      }, 0)
      return
    }
    routeListener?.(normalizeRoute(location.hash))
  })
}

export function initBackRouter(onRoute) {
  ensureListening()
  routeListener = onRoute
  const initial = normalizeRoute(location.hash)
  if (!history.state || typeof history.state !== 'object' || !('echoRoute' in history.state)) {
    history.replaceState({ echoRoute: initial, echoDepth: 0 }, '', hashUrl(initial))
  }
  return () => {
    if (routeListener === onRoute) routeListener = null
  }
}

export function navigateRoute(fromRoute, toRoute) {
  ensureListening()
  const plan = planNavigation(fromRoute, toRoute, history.state)
  if (plan.mode === 'noop') return normalizeRoute(toRoute)
  if (history.state?.echoOverlay) sentinelId = 0
  if (plan.mode === 'pop') {
    history.go(plan.steps || -1)
    return plan.to
  }
  if (plan.mode === 'replace') history.replaceState(plan.state, '', hashUrl(plan.to))
  else history.pushState(plan.state, '', hashUrl(plan.to))
  return plan.to
}

export function navigateBack(fallbackRoute) {
  ensureListening()
  const state = history.state
  if (state && typeof state === 'object' && Number(state.echoDepth || 0) > 0 && !state.echoOverlay) {
    history.back()
    return null
  }
  const to = normalizeRoute(fallbackRoute)
  history.replaceState({ echoRoute: to, echoDepth: 0 }, '', hashUrl(to))
  return to
}

/**
 * Bind any modal dialog or mobile drawer to the browser/hardware back button.
 * Pressing system Back closes only the topmost overlay without leaving the page.
 */
export function useBackOverlay(active, onBack) {
  const ref = useRef(onBack)
  ref.current = onBack
  useLayoutEffect(() => {
    if (!active || typeof window === 'undefined') return
    ensureListening()
    const entry = { id: ++seq, onBack: ref }
    const wasEmpty = overlays.length === 0
    overlays.push(entry)
    if (wasEmpty && !history.state?.echoOverlay) pushSentinel()
    return () => {
      const idx = overlays.indexOf(entry)
      if (idx !== -1) overlays.splice(idx, 1)
      const expected = sentinelId
      queueMicrotask(() => {
        if (overlays.length === 0 && expected && history.state?.echoOverlay === expected) {
          sentinelId = 0
          silentBacks++
          history.back()
        }
      })
    }
  }, [active])
}
