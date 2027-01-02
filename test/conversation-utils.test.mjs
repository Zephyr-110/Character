import test from 'node:test'
import assert from 'node:assert/strict'
import { computeVisibleWindow, highlightSegments, HISTORY_PAGE_SIZE, speakerFor } from '../src/conversation/conversation-utils.js'
import { createStreamPacer } from '../src/conversation/stream-pacer.js'
import { parseMessage } from '../src/message-format.js'
import { narrator } from '../src/story.js'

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

test('createStreamPacer smooths bursty chunks, preserves surrogate pairs, and flushes cleanly', async () => {
  let clock = 0
  const frames = []
  let queued = null
  const pacer = createStreamPacer({
    now: () => clock,
    schedule: fn => { queued = fn; return 1 },
    cancel: () => { queued = null },
    onFrame: text => frames.push(text),
  })

  pacer.push('星野澪🌙正在说话')
  assert.equal(frames.length, 0)
  // Step multiple 16ms frames and verify gradual progression without tearing surrogate pair `🌙`
  let ticks = 0
  while (queued && ticks < 40) {
    const fn = queued
    queued = null
    clock += 16
    fn(clock)
    ticks++
  }
  assert.ok(frames.length >= 2, 'should pace across multiple frames instead of dumping in 1 frame')
  assert.equal(frames.at(-1), '星野澪🌙正在说话')
  for (const snapshot of frames) {
    // Ensure no unpaired high surrogate at the end of any snapshot
    const last = snapshot.charCodeAt(snapshot.length - 1)
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), `split surrogate in "${snapshot}"`)
  }

  // Test finish drain completes promptly and glues CJK punctuation to preceding char
  const punctFrames = []
  pacer.push('星野澪🌙正在说话，晚安。')
  const finished = pacer.finish(120)
  while (queued) {
    const fn = queued
    queued = null
    clock += 20
    fn(clock)
    punctFrames.push(pacer.shown)
  }
  await finished
  assert.equal(pacer.shown, '星野澪🌙正在说话，晚安。')
  assert.ok(!punctFrames.includes('星野澪🌙正在说话'), 'should not pause right before comma')
  assert.ok(!punctFrames.includes('星野澪🌙正在说话，晚安'), 'should not pause right before period')
})

test('speakerFor resolves solo characters, templateIds, group members, and narrator', () => {
  const solo = { id: 'char_abc', templateId: 'wenxian', name: '闻弦', image: '/portraits/wenxian.webp' }
  assert.equal(speakerFor(solo, 'char_abc'), solo)
  assert.equal(speakerFor(solo, 'wenxian'), solo)
  assert.equal(speakerFor(solo, narrator.id), narrator)

  const a = { id: 'char_1', templateId: 'mio', name: '星野澪' }
  const b = { id: 'char_2', templateId: 'lu', name: '陆时川' }
  const group = { id: 'scene_1', name: '群聊', members: [a, b] }
  assert.equal(speakerFor(group, 'char_1'), a)
  assert.equal(speakerFor(group, 'lu'), b)
  assert.equal(speakerFor(group, narrator.id), narrator)
  assert.equal(speakerFor(group, 'missing'), undefined)
})
