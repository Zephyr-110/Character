import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { prepare } from '../chat.mjs'
import { connection } from '../connections.mjs'
import { openWorldStore } from '../world-store.mjs'
import { historyForTurns } from '../src/storage.js'
import { compressWorld, splitTurns, worldCompressionRange } from '../src/story.js'

const provider = connection({ kind: 'qwen', key: 'test-only' })
const ownerUser = { userId: 'owner', username: 'admin', role: 'owner' }

async function makeStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'echo-f96-'))
  const store = openWorldStore(dir)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { store, dir }
}

test('P1-1: compressWorld clampSegKnowers keeps explicit [] and unresolvable knowers empty (never widens secret to present cast)', async t => {
  const { store } = await makeStore(t)
  const world = store.createWorld(ownerUser, {
    name: '知情范围收敛测试',
    characters: [
      { name: '姐姐', persona: '温和' },
      { name: '堂姐', persona: '爽快' },
    ],
    scenes: [{ title: '客厅', kind: 'fixed', present: ['姐姐', '堂姐'] }],
  })
  const scene = world.scenes[0]
  const sis = world.characters.find(c => c.name === '姐姐')
  const cou = world.characters.find(c => c.name === '堂姐')
  const msgs = [
    { role: 'user', content: '我其实有个没人知道的计划。', visibleTo: [sis.id, cou.id] },
    { role: 'assistant', author: sis.id, speaker: '姐姐', content: '嗯？怎么了。', visibleTo: [sis.id, cou.id] },
  ]

  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async () => new Response(JSON.stringify({
    text: JSON.stringify({
      summary: '在客厅闲聊。',
      events: [
        { content: '显式空知情者秘密：琥珀钥匙', scope: 'secret', knowers: [] },
        { content: '无效角色名秘密：银杏信封', scope: 'secret', knowers: ['不存在的角色'] },
        { content: '缺省知情者普通事件：桌上泡了绿茶', scope: 'event' },
        { content: '正常指定知情者事件：姐姐记得买牛奶', scope: 'event', knowers: ['姐姐'] },
      ],
      relations: [],
    }),
  }) + '\n{"done":true}\n', { status: 200 })

  const ops = await compressWorld(world, scene, [0, 2], msgs, { provider: 'p1', nickname: '漫游者' }, new AbortController().signal)
  const res = store.applyWorldOps(ownerUser, world.id, ops, { expectedRevision: world.revision })

  const memEmpty = res.world.memories.find(m => m.content.includes('琥珀钥匙'))
  const memUnknown = res.world.memories.find(m => m.content.includes('银杏信封'))
  const memDefault = res.world.memories.find(m => m.content.includes('泡了绿茶'))
  const memSister = res.world.memories.find(m => m.content.includes('买牛奶'))

  if (memEmpty) assert.deepEqual(memEmpty.knowers, [], 'explicit knowers:[] MUST remain [] (nobody knows)')
  if (memUnknown) assert.deepEqual(memUnknown.knowers, [], 'unresolvable knowers MUST remain [] (never widen to present cast)')
  assert.deepEqual(memDefault.knowers.sort(), [sis.id, cou.id].sort(), 'omitted knowers defaults to segment witnesses')
  assert.deepEqual(memSister.knowers, [sis.id], 'valid knower unaffected')

  // Subsequent LLM prompts for BOTH present characters MUST NOT leak either secret!
  for (const ch of [sis, cou]) {
    const req = prepare({
      character: ch,
      nickname: '漫游者',
      messages: [{ role: 'user', content: '你听过什么秘密吗？', visibleTo: [sis.id, cou.id] }],
      worldMemories: res.world.memories,
    }, provider)
    assert.ok(!req.messages[0].content.includes('琥珀钥匙'), `${ch.name} must not receive knowers:[] secret`)
    assert.ok(!req.messages[0].content.includes('银杏信封'), `${ch.name} must not receive unresolvable-knower secret`)
    assert.ok(req.messages[0].content.includes('泡了绿茶'), `${ch.name} should still receive omitted-knower event`)
  }
})

test('P1-2: pure activeSceneId navigation does NOT bump world revision so pending-save retry succeeds, while real edits still trigger 409', async t => {
  const { store } = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '场景导航版本测试',
    characters: [{ name: '姐姐', persona: '温和' }, { name: '堂姐', persona: '爽快' }],
    scenes: [
      { title: '卧室', kind: 'fixed', present: ['姐姐'] },
      { title: '客厅', kind: 'fixed', present: ['堂姐'] },
    ],
  })
  const bedroom = w.scenes.find(s => s.title === '卧室')
  const living = w.scenes.find(s => s.title === '客厅')
  const sis = w.characters.find(c => c.name === '姐姐')
  const initialRev = w.revision

  // Switch Bedroom -> Living Room -> Bedroom (pure navigation)
  const sw1 = store.applyWorldOps(ownerUser, w.id, [{ op: 'update_world', data: { activeSceneId: living.id } }])
  assert.equal(sw1.world.activeSceneId, living.id)
  assert.equal(sw1.world.revision, initialRev, 'pure scene switch must NOT increment world revision')

  const sw2 = store.applyWorldOps(ownerUser, w.id, [{ op: 'update_world', data: { activeSceneId: bedroom.id } }])
  assert.equal(sw2.world.activeSceneId, bedroom.id)
  assert.equal(sw2.world.revision, initialRev)

  // Pending save captured at initialRev STILL commits cleanly with expectedRevision = initialRev!
  const committed = store.commitTurn(ownerUser, w.id, bedroom.id, {
    turnId: randomUUID(),
    attemptId: randomUUID(),
    userMessage: { content: '断网后补存的消息' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '补存成功。' }],
    expectedRevision: initialRev,
  })
  assert.equal(committed.world.messagesByScene[bedroom.id].length, 2)
  assert.equal(committed.world.revision, initialRev + 1)

  // Real cross-device mutation still bumps revision and triggers 409 on stale writes
  const realEdit = store.applyWorldOps(ownerUser, w.id, [{ op: 'update_world', data: { premise: '跨设备修改' } }])
  assert.equal(realEdit.world.revision, initialRev + 2)
  assert.throws(
    () => store.commitTurn(ownerUser, w.id, bedroom.id, {
      turnId: randomUUID(),
      userMessage: { content: '过期写入' },
      assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '不应成功' }],
      expectedRevision: initialRev + 1,
    }),
    err => err.status === 409,
  )
})

test('P1-3: group per-message stateDelta — regenerating only last speaker preserves earlier speaker clock/entry/NPC, version switch & undo stay consistent', async t => {
  const { store } = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '群聊分消息状态测试',
    characters: [
      { name: '姐姐', persona: '温和' },
      { name: '堂姐', persona: '爽快' },
      { name: '妈妈', persona: '细心' },
    ],
    scenes: [{ title: '客厅', kind: 'fixed', present: ['姐姐', '堂姐'] }],
  })
  const sceneId = w.activeSceneId
  const sis = w.characters.find(c => c.name === '姐姐')
  const cou = w.characters.find(c => c.name === '堂姐')
  const mom = w.characters.find(c => c.name === '妈妈')

  // Turn 1: 19:30 -> 姐姐 advances +60m (20:30), brings in 妈妈, spawns NPC; 堂姐 replies with NO state delta
  const t1 = store.commitTurn(ownerUser, w.id, sceneId, {
    userMessage: { content: '吃饭吧', visibleTo: [sis.id, cou.id] },
    assistantMessages: [
      {
        author: sis.id,
        speaker: '姐姐',
        content: '一小时后开饭，妈和快递员刚来。',
        visibleTo: [sis.id, cou.id],
        stateDelta: { timeDeltaMin: 60, enter: ['妈妈'], spawnNpc: { name: '快递员小张', subtitle: '快递员', persona: '热心' } },
      },
      {
        author: cou.id,
        speaker: '堂姐',
        content: '行，我先去洗手。',
        visibleTo: [sis.id, cou.id],
      },
    ],
    expectedRevision: w.revision,
  })
  assert.equal(t1.world.clock.hour, 20)
  assert.equal(t1.world.clock.minute, 30)
  const npcId = t1.world.characters.find(c => c.name === '快递员小张')?.id
  assert.ok(npcId, 'earlier speaker spawned NPC must exist')
  assert.ok(t1.world.scenes[0].presentIds.includes(mom.id))
  const couMsg = t1.world.messagesByScene[sceneId].at(-1)

  // Regenerate ONLY 堂姐 (no state delta) -> 姐姐's +60m, 妈妈 entry, and 快递员小张 MUST remain 100% intact!
  const afterRegen1 = store.replaceLastAssistant(ownerUser, w.id, sceneId, {
    content: '好嘞，我也饿了。',
    stateDelta: null,
    targetMessageId: couMsg.id,
    expectedTurnId: t1.turnId,
    expectedRevision: t1.world.revision,
  })
  assert.equal(afterRegen1.clock.hour, 20, 'regenerating last speaker must NOT revert earlier speaker clock advance')
  assert.equal(afterRegen1.clock.minute, 30)
  assert.ok(afterRegen1.scenes[0].presentIds.includes(mom.id), 'earlier speaker enter must be preserved')
  assert.ok(afterRegen1.characters.some(c => c.id === npcId), 'earlier speaker spawned NPC must be preserved')

  // Regenerate ONLY 堂姐 WITH her own +15m delta -> clock becomes 20:45; switch version back -> returns to 20:30 (姐姐 intact!)
  const afterRegen2 = store.replaceLastAssistant(ownerUser, w.id, sceneId, {
    content: '等我一刻钟化个妆。',
    stateDelta: { timeDeltaMin: 15 },
    targetMessageId: couMsg.id,
    expectedTurnId: t1.turnId,
    expectedRevision: afterRegen1.revision,
  })
  assert.equal(afterRegen2.clock.hour, 20)
  assert.equal(afterRegen2.clock.minute, 45)
  assert.equal(afterRegen2.messagesByScene[sceneId].at(-1).worldTime.minute, 45)

  const afterRestore = store.restoreLastVersion(ownerUser, w.id, sceneId, {
    targetMessageId: couMsg.id,
    expectedTurnId: t1.turnId,
    expectedRevision: afterRegen2.revision,
  })
  assert.equal(afterRestore.clock.hour, 20)
  assert.equal(afterRestore.clock.minute, 30)
  assert.equal(afterRestore.messagesByScene[sceneId].at(-1).worldTime.minute, 30)
  assert.ok(afterRestore.characters.some(c => c.id === npcId))

  // Full single-step undo withdraws BOTH speakers and reverts 姐姐's state back to 19:30, [sis, cou], removes 快递员小张!
  const undone = store.undoLastTurn(ownerUser, w.id, sceneId, {
    expectedTurnId: t1.turnId,
    expectedRevision: afterRestore.revision,
  })
  assert.equal(undone.world.messagesByScene[sceneId].length, 0)
  assert.equal(undone.world.clock.hour, 19)
  assert.equal(undone.world.clock.minute, 30)
  assert.deepEqual(undone.world.scenes[0].presentIds.sort(), [sis.id, cou.id].sort())
  assert.equal(undone.world.characters.some(c => c.name === '快递员小张'), false)
})

test('P2-1: legacy 8c7a700 snapshot (missing appliedDelta) losslessly restores clock, cast & spawned NPC on regenerate + version switch', async t => {
  const { store, dir } = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '8c7a700旧档升级测试',
    characters: [
      { name: '姐姐', persona: '温和' },
      { name: '堂姐', persona: '爽快' },
    ],
    scenes: [{ title: '病房', kind: 'fixed', present: ['姐姐'] }],
  })
  const sceneId = w.activeSceneId
  const sis = w.characters.find(c => c.name === '姐姐')
  const cou = w.characters.find(c => c.name === '堂姐')

  // Commit turn that advances +60m (20:30), brings in 堂姐, and spawns NPC 田护士
  const t1 = store.commitTurn(ownerUser, w.id, sceneId, {
    userMessage: { content: '医生什么时候来？' },
    assistantMessages: [{
      author: sis.id,
      speaker: '姐姐',
      content: '一小时后，堂姐和田护士刚进来。',
      stateDelta: {
        timeDeltaMin: 60,
        enter: ['堂姐'],
        spawnNpc: { name: '田护士', subtitle: '值班护士', persona: '认真细心的护士' },
      },
    }],
  })
  const lastMsg = t1.world.messagesByScene[sceneId].at(-1)
  const nurse = t1.world.characters.find(c => c.name === '田护士')
  assert.ok(nurse)

  // Downgrade state_delta_json directly in SQLite to EXACT 8c7a700 schema (strip `appliedDelta`!)
  const rawDb = new DatabaseSync(join(dir, 'echo.db'))
  const rawRow = rawDb.prepare('SELECT state_delta_json FROM messages WHERE id = ?').get(lastMsg.id)
  const legacySnap = JSON.parse(rawRow.state_delta_json)
  delete legacySnap.appliedDelta
  rawDb.prepare('UPDATE messages SET state_delta_json = ? WHERE id = ?').run(JSON.stringify(legacySnap), lastMsg.id)
  rawDb.close()

  // Regenerate the legacy reply (no time jump, no cast change -> clock reverts to 19:30, only 姐姐 present)
  const afterRegen = store.replaceLastAssistant(ownerUser, w.id, sceneId, {
    content: '再等会儿吧。',
    stateDelta: { timeDeltaMin: 5 },
    targetMessageId: lastMsg.id,
    expectedTurnId: t1.turnId,
    expectedRevision: t1.world.revision,
  })
  assert.equal(afterRegen.clock.hour, 19)
  assert.equal(afterRegen.clock.minute, 35)
  assert.deepEqual(afterRegen.scenes[0].presentIds, [sis.id])
  assert.equal(afterRegen.characters.some(c => c.name === '田护士'), false)

  // Switch back to original 8c7a700 version -> clock (20:30), 堂姐 in scene, AND 田护士 NPC MUST ALL be restored!
  const restored = store.restoreLastVersion(ownerUser, w.id, sceneId, {
    targetMessageId: lastMsg.id,
    expectedTurnId: t1.turnId,
    expectedRevision: afterRegen.revision,
  })
  assert.equal(restored.messagesByScene[sceneId].at(-1).content, '一小时后，堂姐和田护士刚进来。')
  assert.equal(restored.clock.hour, 20, 'legacy original clock hour must be restored')
  assert.equal(restored.clock.minute, 30, 'legacy original clock minute must be restored')
  assert.ok(restored.scenes[0].presentIds.includes(cou.id), 'legacy entered 堂姐 must be restored')
  const restoredNurse = restored.characters.find(c => c.name === '田护士')
  assert.ok(restoredNurse, 'legacy spawned NPC 田护士 must be restored')
  assert.ok(restored.scenes[0].presentIds.includes(restoredNurse.id), 'legacy spawned NPC must be back in scene')

  // Toggling a second time to v2 and then undoing the turn cleanly restores 19:30 & removes 田护士!
  const backToV2 = store.restoreLastVersion(ownerUser, w.id, sceneId, {
    targetMessageId: lastMsg.id,
    expectedTurnId: t1.turnId,
    expectedRevision: restored.revision,
  })
  assert.equal(backToV2.clock.hour, 19)
  assert.equal(backToV2.clock.minute, 35)
  assert.equal(backToV2.characters.some(c => c.name === '田护士'), false)

  const undone = store.undoLastTurn(ownerUser, w.id, sceneId, {
    expectedTurnId: t1.turnId,
    expectedRevision: backToV2.revision,
  })
  assert.equal(undone.world.clock.hour, 19)
  assert.equal(undone.world.clock.minute, 30)
  assert.deepEqual(undone.world.scenes[0].presentIds, [sis.id])
  assert.equal(undone.world.characters.some(c => c.name === '田护士'), false)
})

test('Obs-1: custom retain=40, threshold=48 with 5 speakers/turn archives early before hitting 240-message cap (zero silent truncation on Turn 41)', () => {
  // Build 40 completed turns * (1 user + 5 replies) = 240 messages, plus Turn 41 in-flight user message = 241 messages
  const msgs = []
  for (let turn = 1; turn <= 40; turn++) {
    msgs.push({ role: 'user', content: `第${turn}轮开始`, turnId: `t-${turn}` })
    for (let k = 1; k <= 5; k++) {
      msgs.push({ role: 'assistant', author: `c${k}`, speaker: `角色${k}`, content: `第${turn}轮答${k}`, turnId: `t-${turn}` })
    }
  }
  msgs.push({ role: 'user', content: '第41轮开始' })
  assert.equal(msgs.length, 241)

  const scene = { summaryThrough: 0, lastUndoableTurnId: 't-40' }
  const settings = { memory: 40, threshold: 48, autoMemory: true }
  const range = worldCompressionRange(scene, msgs, settings)
  assert.ok(range, 'must trigger early complete-turn archival BEFORE exceeding 240 messages')
  assert.equal(range[0], 0)
  // After archiving range[1], remaining messages (including Turn 41) MUST fit inside 240 with zero silent clipping!
  const remaining = historyForTurns(msgs, { retainTurns: 40, through: range[1], autoMemory: true, keepOpening: false })
  assert.equal(remaining.length, msgs.length - range[1], 'zero silent clipping after early archival')
  assert.ok(remaining.length <= 240)
  assert.equal(splitTurns(msgs.slice(0, range[1]), 0).length >= 1, true)
})

test('Obs-2: single-character regeneration and version switch keep message.worldTime synchronized with world.clock', async t => {
  const { store } = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '消息时间戳同步测试',
    characters: [{ name: '姐姐', persona: '温和' }],
  })
  const sceneId = w.activeSceneId
  const sis = w.characters[0]

  const t1 = store.commitTurn(ownerUser, w.id, sceneId, {
    userMessage: { content: '出门吧' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '好，走一小时。', stateDelta: { timeDeltaMin: 60 } }],
  })
  const m1 = t1.world.messagesByScene[sceneId].at(-1)
  assert.equal(m1.worldTime.hour, 20)
  assert.equal(m1.worldTime.minute, 30)

  const afterRegen = store.replaceLastAssistant(ownerUser, w.id, sceneId, {
    content: '其实五分钟就到了。',
    stateDelta: { timeDeltaMin: 5 },
    targetMessageId: m1.id,
    expectedTurnId: t1.turnId,
    expectedRevision: t1.world.revision,
  })
  const regenMsg = afterRegen.messagesByScene[sceneId].at(-1)
  assert.equal(afterRegen.clock.hour, 19)
  assert.equal(afterRegen.clock.minute, 35)
  assert.equal(regenMsg.worldTime.hour, 19, 'regenerated message.worldTime.hour must match updated world.clock')
  assert.equal(regenMsg.worldTime.minute, 35, 'regenerated message.worldTime.minute must match updated world.clock')

  const afterRestore = store.restoreLastVersion(ownerUser, w.id, sceneId, {
    targetMessageId: m1.id,
    expectedTurnId: t1.turnId,
    expectedRevision: afterRegen.revision,
  })
  const restoredMsg = afterRestore.messagesByScene[sceneId].at(-1)
  assert.equal(restoredMsg.worldTime.hour, 20, 'restored message.worldTime.hour must match restored world.clock')
  assert.equal(restoredMsg.worldTime.minute, 30, 'restored message.worldTime.minute must match restored world.clock')
})
