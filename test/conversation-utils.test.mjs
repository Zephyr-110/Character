import test from 'node:test'
import assert from 'node:assert/strict'
import { computeVisibleWindow, highlightSegments, HISTORY_PAGE_SIZE } from '../src/conversation/conversation-utils.js'
import { parseMessage } from '../src/message-format.js'

test('computeVisibleWindow keeps short histories whole and windows long histories from the tail', () => {
  assert.deepEqual(computeVisibleWindow(0), { start: 0, hidden: 0 })
  assert.deepEqual(computeVisibleWindow(25), { start: 0, hidden: 0 })
  assert.deepEqual(computeVisibleWindow(140, HISTORY_PAGE_SIZE), { start: 80, hidden: 80 })
  assert.deepEqual(computeVisibleWindow(140, 100), { start: 40, hidden: 40 })
})

test('computeVisibleWindow automatically expands to cover an earlier search hit', () => {
  assert.deepEqual(computeVisibleWindow(200, 60, 180), { start: 140, hidden: 140 })
  assert.deepEqual(computeVisibleWindow(200, 60, 35), { start: 25, hidden: 25 })
  assert.deepEqual(computeVisibleWindow(200, 60, 3), { start: 0, hidden: 0 })
})

test('highlightSegments marks matches within and across semantic segment boundaries', () => {
  const parts = parseMessage('*他看向窗外。*你好〔其实在等你〕')
  const sameSeg = highlightSegments(parts, '你好')
  assert.deepEqual(sameSeg[1].chunks, [{ text: '你好', mark: true }])

  const crossSeg = highlightSegments(parts, '窗外。你好')
  assert.deepEqual(crossSeg[0].chunks, [
    { text: '他看向', mark: false },
    { text: '窗外。', mark: true },
  ])
  assert.deepEqual(crossSeg[1].chunks, [{ text: '你好', mark: true }])
  assert.deepEqual(crossSeg[2].chunks, [{ text: '其实在等你', mark: false }])
})
