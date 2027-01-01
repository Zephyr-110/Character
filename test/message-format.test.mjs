import test from 'node:test'
import assert from 'node:assert/strict'
import {
  copyMessageText,
  hasSemanticMarkers,
  parseMessage,
  plainMessageText,
  previewMessageText,
  semanticMessageText,
  speechMessageText,
  visibleMessageParts,
} from '../src/message-format.js'

test('Echo message syntax separates dialogue, action and visible thought', () => {
  assert.deepEqual(parseMessage('*他把伞向你这边偏了偏。*\n你冷不冷？\n〔其实我已经等你很久了。〕'), [
    { type: 'action', text: '他把伞向你这边偏了偏。' },
    { type: 'text', text: '\n你冷不冷？\n' },
    { type: 'thought', text: '其实我已经等你很久了。' },
  ])
})

test('message syntax is backward-compatible and does not turn bold markdown into action', () => {
  assert.deepEqual(parseMessage('**不是动作** 与 a*b*c'), [{ type: 'text', text: '**不是动作** 与 a*b*c' }])
  assert.equal(plainMessageText('*动作*台词〔心声〕'), '动作台词心声')
  assert.equal(previewMessageText('*动作*\n台词〔心声〕'), '动作 台词心声')
  assert.equal(hasSemanticMarkers('普通台词'), false)
  assert.equal(hasSemanticMarkers('**加粗**'), false)
  assert.equal(hasSemanticMarkers('*轻笑*好啊'), true)
  assert.equal(hasSemanticMarkers('〔有点紧张〕'), true)
})

test('speech text supports dialogue-only, dialogue+action, and all modes', () => {
  const sample = '*电话突然响了。*\n你好。\n〔其实我已经等你很久了。〕\n下一句'
  assert.equal(speechMessageText(sample), '你好。 下一句')
  assert.equal(speechMessageText(sample, 'dialogue'), '你好。 下一句')
  assert.equal(speechMessageText(sample, 'unknown-mode'), '你好。 下一句')
  assert.equal(speechMessageText(sample, 'dialogue-action'), '电话突然响了。 你好。 下一句')
  assert.equal(speechMessageText(sample, 'all'), '电话突然响了。 你好。 其实我已经等你很久了。 下一句')
  assert.equal(speechMessageText('*只有动作*'), '')
  assert.equal(speechMessageText('*只有动作*', 'dialogue-action'), '只有动作')
})

test('hiding thoughts preserves dialogue and actions without dangling blank lines', () => {
  assert.deepEqual(
    visibleMessageParts('*她按灭屏幕。*\n我没事。\n〔其实有点累。〕', { showThoughts: false }),
    [
      { type: 'action', text: '她按灭屏幕。' },
      { type: 'text', text: '\n我没事。' },
    ],
  )
  assert.deepEqual(
    visibleMessageParts('第一句\n〔心声〕\n第二句', { showThoughts: false }),
    [{ type: 'text', text: '第一句\n第二句' }],
  )
  assert.deepEqual(
    visibleMessageParts('〔只有心声〕', { showThoughts: false }),
    [],
  )
  assert.equal(previewMessageText('*抬头*\n你好\n〔秘密〕', { includeThoughts: false }), '抬头 你好')
  assert.equal(previewMessageText('〔只有心声〕', { includeThoughts: false }), '（角色心声）')
})

test('copy helpers support plain text and semantic format options', () => {
  const sample = '*他看向窗外。*\n你好。\n〔其实我已经等你很久了。〕'
  assert.equal(copyMessageText(sample, { format: 'plain' }), '他看向窗外。\n你好。\n其实我已经等你很久了。')
  assert.equal(copyMessageText(sample, { format: 'plain', includeThoughts: false }), '他看向窗外。\n你好。')
  assert.equal(semanticMessageText(sample), sample)
  assert.equal(copyMessageText(sample, { format: 'raw' }), sample)
  assert.equal(copyMessageText(sample, { format: 'raw', includeThoughts: false }), '*他看向窗外。*\n你好。')
})

test('streaming parser styles unclosed action/thought immediately and prevents hidden-thought leaks', () => {
  assert.deepEqual(
    parseMessage('*她轻轻抬眼', { streaming: true }),
    [{ type: 'action', text: '她轻轻抬眼' }],
  )
  // Bare opening marker does not flash a stray `*` or `〔`
  assert.deepEqual(parseMessage('*', { streaming: true }), [])
  assert.deepEqual(parseMessage('〔', { streaming: true }), [])

  // Unclosed thought stays hidden when showThoughts is false
  assert.deepEqual(
    visibleMessageParts('你好。〔其实我一直在等你', { showThoughts: false, streaming: true }),
    [{ type: 'text', text: '你好。' }],
  )
  assert.deepEqual(
    visibleMessageParts('〔其实我一直在等你', { showThoughts: false, streaming: true }),
    [],
  )
  // Unclosed thought renders styled immediately when showThoughts is true
  assert.deepEqual(
    visibleMessageParts('你好。〔其实', { showThoughts: true, streaming: true }),
    [{ type: 'text', text: '你好。' }, { type: 'thought', text: '其实' }],
  )
  // Completed paragraph followed by stray `*` in an earlier paragraph doesn't swallow later paragraphs
  assert.deepEqual(
    parseMessage('*未闭合\n\n下一段台词', { streaming: true }),
    [{ type: 'text', text: '*未闭合\n\n下一段台词' }],
  )
  // Trailing bare newlines are held back during streaming until content follows,
  // preventing phantom empty lines (especially before hidden thoughts).
  assert.deepEqual(
    visibleMessageParts('*抬眼*\n', { showThoughts: true, streaming: true }),
    [{ type: 'action', text: '抬眼' }],
  )
  assert.deepEqual(
    visibleMessageParts('你好。\n', { showThoughts: false, streaming: true }),
    [{ type: 'text', text: '你好。' }],
  )
  assert.deepEqual(
    visibleMessageParts('*抬眼*\n刚下播', { showThoughts: true, streaming: true }),
    [{ type: 'action', text: '抬眼' }, { type: 'text', text: '\n刚下播' }],
  )
})
