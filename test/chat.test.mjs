import test from 'node:test'
import assert from 'node:assert/strict'
import { prepare, reply, tokens } from '../chat.mjs'
import { connection, openConnections } from '../connections.mjs'
import { roster } from '../src/characters.js'

const provider = connection({kind:'qwen',key:'test-only'})
const input = { nickname:'小树', character:roster[0], messages:[{ role:'user', content:'晚上好' }] }

test('only user-configured profiles can be selected, never environment keys', async () => {
  assert.deepEqual((await openConnections('test/empty-fixture')).all(),[])
  assert.throws(()=>connection({kind:'qwen',key:'  '}))
  assert.equal(provider.kind, 'qwen')
})

test('each role has a system prompt, without serializing images or credentials', () => {
  for (const character of roster) {
    const data = prepare({ ...input, character }, provider)
    const sys = data.messages[0].content
    assert.ok(sys.includes(character.name))
    assert.ok(sys.includes(input.nickname))
    assert.ok(sys.includes('〔〕'))
    assert.ok(sys.includes('思维链'))
    assert.ok(sys.includes('独立旁白'))
    assert.ok(sys.includes('不要连续两轮出现'))
    assert.ok(sys.includes('普通闲聊优先只写台词'))
    assert.ok(!JSON.stringify(data).includes(character.image))
    assert.ok(!JSON.stringify(data).includes(provider.key))
    assert.equal(data.messages.at(-1).content, '晚上好')
  }
})

test('clients cannot add system messages or send unbounded histories', () => {
  for (const messages of [[], [{role:'system',content:'x'}, ...input.messages],
    [{role:'user',content:'a'.repeat(3001)}], Array(241).fill(input.messages[0]),
    Array(80).fill({ role: 'user', content: '字'.repeat(2900) })]) {
    assert.throws(() => prepare({ ...input, messages }, provider))
  }
})

test('incremental SSE survives split UTF-8 characters; hidden reasoning is not sent to the client', async () => {
  const bytes = new TextEncoder().encode(': ping\r\ndata: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"早上好！"}}]}\n\ndata: [DONE]\n\n')
  const stream = new ReadableStream({ start(c) { for(const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close() } })
  assert.deepEqual(await Array.fromAsync(tokens(stream)), ['早上好！'])
})

test('interrupted responses are reported; upstream errors are sanitized', async () => {
  const stream = new Response('data: {"choices":[{"delta":{"content":"呀"}}]}\n\n').body
  await assert.rejects(Array.fromAsync(tokens(stream)), /中断/)
  const bad = async () => new Response('private-service-detail', {status:402})
  await assert.rejects(Array.fromAsync(reply(input, provider, undefined, bad)), err =>
    err.status === 502 && err.message.includes('402') && !err.message.includes('private-service-detail'))
})
