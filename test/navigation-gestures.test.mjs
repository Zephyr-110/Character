import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRoute, planNavigation, routeKind } from '../src/back-stack.js'
import { classifyChatGesture, classifyHorizontalGesture, shouldCommitSidebar, shouldCommitTab, sidebarSnapDuration } from '../src/gestures.js'

test('back stack keeps tab switching flat and pops cleanly back to home', () => {
  assert.equal(normalizeRoute('#home'), '')
  assert.equal(normalizeRoute('#chats'), 'chats')
  assert.equal(routeKind(''), 'home')
  assert.equal(routeKind('chats'), 'tab')
  assert.equal(routeKind('chat/123'), 'detail')

  // home -> chats pushes once with echoBase='home'
  const toChats = planNavigation('', 'chats', { echoRoute: '', echoDepth: 0 })
  assert.equal(toChats.mode, 'push')
  assert.equal(toChats.state.echoDepth, 1)
  assert.equal(toChats.state.echoBase, 'home')

  // chats -> groups -> favorites replaces so sibling tabs never pile up
  const toGroups = planNavigation('chats', 'groups', toChats.state)
  assert.equal(toGroups.mode, 'replace')
  assert.equal(toGroups.state.echoDepth, 1)
  assert.equal(toGroups.state.echoBase, 'home')

  // returning to home pops cleanly back to the base entry
  const backHome = planNavigation('groups', 'home', toGroups.state)
  assert.deepEqual(backHome, { mode: 'pop', steps: -1, to: '' })

  // returning to home from an open sidebar overlay skips both overlay and tab
  const backHomeFromDrawer = planNavigation('groups', 'home', { ...toGroups.state, echoOverlay: 9 })
  assert.deepEqual(backHomeFromDrawer, { mode: 'pop', steps: -2, to: '' })
})

test('back stack replaces overlay sentinels and keeps world resident switches flat', () => {
  // Starting a chat from RolePreview replaces the overlay sentinel (no ghost dialog on back)
  const fromPreview = planNavigation('', 'chat/mio', { echoRoute: '', echoDepth: 0, echoOverlay: 3 })
  assert.equal(fromPreview.mode, 'replace')
  assert.equal(fromPreview.to, 'chat/mio')
  assert.equal(fromPreview.state.echoDepth, 1)
  assert.equal(fromPreview.state.echoParent, '')

  // Switching directly between island residents keeps back returning to island overview
  const switchResident = planNavigation('worlds/isleXia', 'worlds/isleYan', {
    echoRoute: 'worlds/isleXia', echoDepth: 2, echoParent: 'worlds', echoBase: 'home',
  })
  assert.equal(switchResident.mode, 'replace')
  assert.equal(switchResident.state.echoParent, 'worlds')
})

test('mobile gestures: home right-swipe opens sidebar; interior swipes switch tabs; left edge opens sidebar', () => {
  // Home page: swiping right anywhere opens sidebar
  assert.deepEqual(classifyHorizontalGesture({ startX: 220, dx: 40, page: 'home', mobileOpen: false }), { kind: 'open-sidebar' })
  assert.deepEqual(classifyHorizontalGesture({ startX: 12, dx: 40, page: 'home', mobileOpen: false }), { kind: 'open-sidebar' })
  // Home page: swiping left switches to worlds
  assert.deepEqual(classifyHorizontalGesture({ startX: 220, dx: -40, page: 'home', mobileOpen: false }), { kind: 'tab', dir: 1, target: 'worlds' })

  // Non-home page: left edge right-swipe opens sidebar; interior right-swipe switches to previous tab
  assert.deepEqual(classifyHorizontalGesture({ startX: 18, dx: 40, page: 'chats', mobileOpen: false }), { kind: 'open-sidebar' })
  assert.deepEqual(classifyHorizontalGesture({ startX: 200, dx: 40, page: 'chats', mobileOpen: false }), { kind: 'tab', dir: -1, target: 'worlds' })
  assert.deepEqual(classifyHorizontalGesture({ startX: 200, dx: -40, page: 'chats', mobileOpen: false }), { kind: 'tab', dir: 1, target: 'groups' })

  // Rightmost tab left-swipe gives rubber-band feedback
  assert.deepEqual(classifyHorizontalGesture({ startX: 200, dx: -40, page: 'mine', mobileOpen: false }), { kind: 'rubber', dir: 1 })

  // Sidebar open: swiping left closes it
  assert.deepEqual(classifyHorizontalGesture({ startX: 200, dx: -40, page: 'chats', mobileOpen: true }), { kind: 'close-sidebar' })
  assert.deepEqual(classifyHorizontalGesture({ startX: 200, dx: 40, page: 'chats', mobileOpen: true }), { kind: 'none' })

  assert.equal(shouldCommitSidebar(90, 0.1, 280, true), true)
  assert.equal(shouldCommitSidebar(32, 0.5, 280, true), true)
  assert.equal(shouldCommitSidebar(20, 0.1, 280, true), false)
  assert.equal(shouldCommitSidebar(-90, -0.1, 280, false), true)
  assert.equal(shouldCommitTab(-85, -0.1, 390), true)
  assert.equal(shouldCommitTab(30, 0.5, 390), true)
  assert.equal(shouldCommitTab(15, 0.1, 390), false)

  // Snap duration scales with remaining distance and returns 0 when already settled
  assert.equal(sidebarSnapDuration(1, true), 0)
  assert.equal(sidebarSnapDuration(0, false), 0)
  assert.ok(sidebarSnapDuration(0.8, true) < sidebarSnapDuration(0.2, true))
  assert.ok(sidebarSnapDuration(0.2, false) < sidebarSnapDuration(0.8, false))
})

test('chat room gestures: dismiss right drawer, pull drawer from right edge, and edge-back from left edge', () => {
  // Right drawer open: swipe right dismisses, swipe left ignored
  assert.deepEqual(classifyChatGesture({ startX: 180, dx: 40, width: 390, drawerOpen: true, canOpenDrawer: true, canBack: true }), { kind: 'close-drawer' })
  assert.deepEqual(classifyChatGesture({ startX: 180, dx: -40, width: 390, drawerOpen: true, canOpenDrawer: true, canBack: true }), { kind: 'none' })

  // Right drawer closed: swipe left from right edge opens drawer; interior swipe ignored
  assert.deepEqual(classifyChatGesture({ startX: 372, dx: -36, width: 390, drawerOpen: false, canOpenDrawer: true, canBack: true }), { kind: 'open-drawer' })
  assert.deepEqual(classifyChatGesture({ startX: 200, dx: -36, width: 390, drawerOpen: false, canOpenDrawer: true, canBack: true }), { kind: 'none' })
  assert.deepEqual(classifyChatGesture({ startX: 372, dx: -36, width: 390, drawerOpen: false, canOpenDrawer: false, canBack: true }), { kind: 'none' })

  // Left edge right-swipe triggers edge-back; interior swipe ignored
  assert.deepEqual(classifyChatGesture({ startX: 14, dx: 42, width: 390, drawerOpen: false, canOpenDrawer: true, canBack: true }), { kind: 'edge-back' })
  assert.deepEqual(classifyChatGesture({ startX: 120, dx: 42, width: 390, drawerOpen: false, canOpenDrawer: true, canBack: true }), { kind: 'none' })
})
