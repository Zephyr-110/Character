import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { categories, roster } from '../src/characters.js'
import { newScenario, scenarios, scenarioForRole, openingReplies } from '../src/scenarios.js'
import { chatProfile, historyFor, newThread, groupQueue } from '../src/storage.js'
import { prepare } from '../chat.mjs'

test('the original IDs still resolve, and every character can open a local chat', () => {
  assert.deepEqual(roster.slice(0, 10).map(c => c.id), ['mio','lu','syl','ke','miku','yan','eli','yu','cat','lin'])
  assert.ok(roster.length >= 33)
  assert.ok(roster.filter(c => c.isNew).length >= 23)
  for (const field of ['id', 'name', 'image', 'greeting']) {
    assert.equal(new Set(roster.map(c => c[field])).size, roster.length, field)
  }
  const artwork = readFileSync(new URL('../ARTWORK.md', import.meta.url), 'utf8')
  for (const c of roster) {
    const thread = newThread(c)
    assert.equal(chatProfile(thread, roster), c)
    assert.equal(thread.messages[0].content, c.greeting)
    assert.ok(c.persona && c.persona.length <= 2400 && c.greeting && c.greeting.length <= 1000, c.name)
    assert.ok(c.tags.length && c.tags.every(tag => categories.includes(tag)), c.name)
    assert.equal(new Set(c.suggestions).size, 3, c.name)
    if (c.isNew) assert.ok(c.appearance && c.appearance.length <= 180, c.name)
    if (c.feature) assert.ok(c.quote && c.tint, c.name)
    const image = readFileSync(new URL(`../public${c.image}`, import.meta.url))
    assert.equal(image.toString('ascii', 8, 12), 'WEBP', c.name)
    assert.ok(artwork.includes('`' + c.id + '.webp`'), c.name)
  }
})

test('each group opening produces independent, attributed, model-ready history', () => {
  assert.ok(scenarios.length >= 11)
  assert.equal(new Set(scenarios.map(s => s.name)).size, scenarios.length)
  for (const script of scenarios) {
    const a = newScenario(script), b = newScenario(script)
    assert.notEqual(a.id, b.id)
    assert.notEqual(a.group.ids, b.group.ids)
    assert.notEqual(a.messages[0], b.messages[0])
    const { members } = chatProfile(a, roster)
    assert.equal(members.length, 3)
    assert.equal(new Set(members.map(c => c.name)).size, members.length)
    assert.deepEqual(a.messages.map(m => m.author), a.group.ids)
    assert.deepEqual(a.messages.map(m => m.speaker), members.map(c => c.name))
    assert.ok(a.messages.every(m => m.role === 'assistant' && m.opening && m.content.trim()))
    const messages = historyFor(a.messages, 16, true)
    for (const character of members) {
      const request = prepare({ character, nickname: '玩家', messages,
        group: { ...a.group, members: members.map(m => m.name) },
      }, { kind: 'relay', model: 'test' })
      assert.ok(request.messages[0].content.includes(a.group.scene))
      for (const { speaker, content } of a.messages) {
        assert.ok(request.messages[1].content.includes(`${speaker}：${content}`))
      }
    }
    a.group.ids.pop()
    a.messages[0].content = '改写开局'
    assert.deepEqual(b.group, newScenario(script).group)
    assert.deepEqual(b.messages, newScenario(script).messages)
  }
})

test('each built-in role links to a script featuring them, not a custom lookalike', () => {
  for (const c of roster) {
    const script = scenarioForRole(c.id)
    assert.ok(script?.cast.some(m => m.character === c), c.name)
  }
  assert.equal(scenarioForRole('custom-id'), undefined)
})

test('saved openings offer three editable replies; the direct one picks exactly one member', () => {
  for (const script of scenarios) {
    const thread = structuredClone(newScenario(script))
    const { members } = chatProfile(thread, roster)
    const replies = openingReplies(thread)
    assert.equal(replies.length, 3)
    assert.equal(new Set(replies).size, 3)
    assert.ok(replies.every(text => text.trim() && text.length <= 3000))
    assert.deepEqual(replies.map(text => groupQueue(members, text).length), [1, 3, 3], script.name)
    assert.equal(thread.messages.length, 3)
    assert.ok(!JSON.stringify(thread).includes(replies[0]))
  }
})

test('no script hints for private chats, partial branches, changed groups or ongoing stories', () => {
  assert.equal(openingReplies(newThread(roster[0])), undefined)
  const original = newScenario(scenarios[0])
  for (const change of [
    t => t.messages.pop(),
    t => t.messages.push({ role: 'user', content: '继续' }),
    t => t.messages.push({ role: 'assistant', content: '旁白' }),
    t => { t.messages[0].content = '另一个开局' },
    t => { t.messages[0].opening = false },
    t => t.group.ids.reverse(),
    t => { t.group.name = '新群名' },
    t => { t.group.scene = '另一座城' },
  ]) {
    const copy = structuredClone(original)
    change(copy)
    assert.equal(openingReplies(copy), undefined)
  }
})
