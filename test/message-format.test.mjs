import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMessage, plainMessageText, previewMessageText, speechMessageText } from '../src/message-format.js'

test('Echo message syntax separates dialogue, action and visible thought', () => {
  assert.deepEqual(parseMessage('*他把伞向你这边偏了偏。*\n你冷不冷？\n〔其实我已经等你很久了。〕'), [
    { type:'action', text:'他把伞向你这边偏了偏。' },
    { type:'text', text:'\n你冷不冷？\n' },
    { type:'thought', text:'其实我已经等你很久了。' },
  ])
})

test('message syntax is backward-compatible and does not turn bold markdown into action', () => {
  assert.deepEqual(parseMessage('**不是动作** 与 a*b*c'), [{ type:'text', text:'**不是动作** 与 a*b*c' }])
  assert.equal(plainMessageText('*动作*台词〔心声〕'), '动作台词心声')
  assert.equal(previewMessageText('*动作*\n台词〔心声〕'), '动作 台词心声')
})

test('speech text reads dialogue only', () => {
  assert.equal(speechMessageText('*动作*\n台词\n〔心声〕\n下一句'), '台词 下一句')
  assert.equal(speechMessageText('*只有动作*'), '')
})
