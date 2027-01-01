import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { openWorldStore } from '../world-store.mjs'
import { parseWorldPack } from '../world-import.mjs'
import { formatClock, advanceClock, applyClockPreset, defaultClock, resolveClockUpdate } from '../world-clock.mjs'
import { buildWorldDossier, parseGodResponse, runGodTurn } from '../god-agent.mjs'
import { createEchoServer } from '../server.mjs'
import { setOwnerPassword } from '../auth.mjs'
import { roster } from '../src/characters.js'

const assets = fileURLToPath(new URL('../public/', import.meta.url))
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const ownerUser = { userId: 'owner', username: 'admin', role: 'owner' }
const aliceUser = { userId: 'u_alice', username: 'alice', role: 'member' }
const bobUser = { userId: 'u_bob', username: 'bob', role: 'member' }

async function makeStore(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'echo-world-'))
  const store = openWorldStore(dir, options)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  return store
}

test('world-clock: formatting, arithmetic, presets, and forgiving God clock updates stay consistent', () => {
  const base = defaultClock()
  assert.equal(formatClock(base), '2026年5月12日 周二 19:30')
  const later = advanceClock(base, 45)
  assert.equal(later.hour, 20)
  assert.equal(later.minute, 15)
  const nextMorning = applyClockPreset(base, 'next_morning')
  assert.equal(nextMorning.day, 13)
  assert.equal(nextMorning.hour, 8)
  assert.equal(nextMorning.minute, 0)

  // Relative presets used by WorldClockDialog (+15m, +1h, +1d)
  assert.equal(applyClockPreset(base, '+15m').minute, 45)
  assert.equal(applyClockPreset(base, '+1h').hour, 20)
  assert.equal(applyClockPreset(base, '+1d').day, 13)

  // Forgiving God op payloads: string date+time, datetime, summary hint, and rejection of empty payload
  const fromDateTime = resolveClockUpdate(base, 'set_clock', { date: '2026-05-13', time: '08:15' })
  assert.equal(fromDateTime.recognized, true)
  assert.equal(fromDateTime.clock.day, 13)
  assert.equal(fromDateTime.clock.hour, 8)
  assert.equal(fromDateTime.clock.minute, 15)

  const fromSummary = resolveClockUpdate(base, 'set_clock', {}, '世界时间从5月12日周二晚跳到5月13日周三早上08:00')
  assert.equal(fromSummary.recognized, true)
  assert.equal(fromSummary.clock.day, 13)
  assert.equal(fromSummary.clock.hour, 8)
  assert.equal(fromSummary.clock.minute, 0)

  const empty = resolveClockUpdate(base, 'set_clock', {})
  assert.equal(empty.recognized, false)
})

test('world-store: strict per-user and per-world isolation + optimistic concurrency', async t => {
  const store = await makeStore(t)
  const worldA = store.createWorld(aliceUser, {
    name: 'Alice 的现代家庭',
    premise: '周末在老宅吃饭',
    characters: [
      { name: '姐姐', persona: '嘴硬心软的大姐', greeting: '回来啦？' },
      { name: '妈妈', persona: '温和细心的妈妈' },
    ],
    memories: [
      { content: '姐姐偷偷给玩家买了生日礼物', scope: 'secret', knowers: ['姐姐'] },
    ],
  })
  const worldB = store.createWorld(aliceUser, {
    name: 'Alice 的平行时空',
    characters: [{ name: '姐姐', persona: '完全不同世界的姐姐' }],
  })

  // Bob cannot see, read, mutate or delete Alice's worlds
  assert.equal(store.listWorldSummaries(bobUser).length, 0)
  assert.throws(() => store.getWorld(bobUser, worldA.id), /未找到该世界或无权访问/)
  assert.throws(() => store.applyWorldOps(bobUser, worldA.id, [{ op: 'update_world', data: { name: 'hacked' } }]), /未找到该世界或无权访问/)
  assert.throws(() => store.deleteWorld(bobUser, worldA.id), /未找到该世界或无权访问/)

  // World B is strictly isolated from World A's memories and characters
  assert.equal(worldB.memories.length, 0)
  assert.notEqual(worldB.characters[0].id, worldA.characters[0].id)

  // Optimistic concurrency conflict (409)
  const rev1 = worldA.revision
  const { world: updated } = store.applyWorldOps(aliceUser, worldA.id, [
    { op: 'update_world', data: { premise: '周日晚餐' } },
  ], { expectedRevision: rev1 })
  assert.equal(updated.revision, rev1 + 1)
  assert.throws(
    () => store.applyWorldOps(aliceUser, worldA.id, [{ op: 'update_world', data: { premise: '过期写入' } }], { expectedRevision: rev1 }),
    err => err.status === 409,
  )
})

test('world-store: configurable member quotas vs unlimited owner', async t => {
  const store = await makeStore(t, { memberTextQuotaMB: 0.0005, memberArtLimit: 1 })
  const w = store.createWorld(aliceUser, { name: '小世界', characters: [{ name: '甲', persona: '测试' }] })
  assert.throws(
    () => store.applyWorldOps(aliceUser, w.id, [{ op: 'update_world', data: { premise: '长'.repeat(600) } }]),
    err => err.status === 413 && /配额上限/.test(err.message),
  )

  const art1 = store.saveArt(aliceUser, { worldId: w.id, dataUrl: TINY_PNG, prompt: '图一' })
  assert.match(art1.image, /^\/api\/art\/.+\/image$/)
  assert.throws(
    () => store.saveArt(aliceUser, { worldId: w.id, dataUrl: TINY_PNG, prompt: '图二' }),
    err => err.status === 413 && /配额上限/.test(err.message),
  )
  // Bob cannot read Alice's art binary
  assert.throws(() => store.readArtBinary(bobUser, art1.id), err => err.status === 404)

  // Owner has unlimited quota by default
  const ow = store.createWorld(ownerUser, { name: '站主世界', premise: '长'.repeat(2000), characters: [{ name: '乙', persona: '测试' }] })
  assert.ok(ow.id)
  store.saveArt(ownerUser, { worldId: ow.id, dataUrl: TINY_PNG })
  store.saveArt(ownerUser, { worldId: ow.id, dataUrl: TINY_PNG })
  assert.equal(store.listArt(ownerUser).length, 2)
})

test('world-store: full CRUD ops, epistemic knowers safety, single-step undo, and version cycling', async t => {
  const store = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '客厅日常',
    characters: [
      { name: '姐姐', persona: '爱斗嘴的姐姐' },
      { name: '妈妈', persona: '在厨房做饭的妈妈' },
    ],
    scenes: [{ title: '卧室', location: '卧室', present: ['姐姐'] }],
  })
  const sceneId = w.activeSceneId
  const sis = w.characters.find(c => c.name === '姐姐')
  const mom = w.characters.find(c => c.name === '妈妈')

  // Apply multiple CRUD ops in one transaction
  const { world: w2, applied } = store.applyWorldOps(ownerUser, w.id, [
    { op: 'upsert_relation', data: { from: '姐姐', to: 'player', label: '姐弟', attitude: '表面嫌弃其实护短', affinity: 72 } },
    { op: 'upsert_memory', data: { scope: 'secret', content: '未匹配的秘密不应泄漏给全员', knowers: ['不存在的路人'] } },
    { op: 'upsert_memory', data: { scope: 'event', content: '昨天在客厅吵了一架', knowers: ['姐姐', '妈妈'], beliefs: { 姐姐: '觉得对方不尊重自己', 妈妈: '觉得姐姐最近太累了' } } },
    { op: 'set_temp_direction', data: { text: '氛围轻松些' } },
    { op: 'set_long_direction', data: { text: '保持生活感' } },
    { op: 'create_scene', data: { title: '餐厅', kind: 'fixed', present: ['姐姐', '妈妈'], activate: false } },
  ])
  assert.equal(applied.length, 6)
  assert.equal(w2.relations.length, 1)
  assert.equal(w2.scenes.length, 2)
  // Unmatched knowers must stay [] rather than falling back to ['*']!
  const secretMem = w2.memories.find(m => m.content.includes('未匹配的秘密'))
  assert.deepEqual(secretMem.knowers, [])
  const fightMem = w2.memories.find(m => m.content.includes('吵了一架'))
  assert.deepEqual(fightMem.knowers.sort(), [sis.id, mom.id].sort())
  assert.equal(fightMem.beliefs[sis.id], '觉得对方不尊重自己')
  assert.equal(fightMem.beliefs[mom.id], '觉得姐姐最近太累了')

  // Commit a turn with clock advance + character entry + spawned NPC
  const clockBefore = { ...w2.clock }
  const turnRes = store.commitTurn(ownerUser, w.id, sceneId, {
    userMessage: { content: '姐，妈妈叫吃饭了吗？' },
    assistantMessages: [
      { author: sis.id, speaker: '姐姐', content: '刚敲门了，走吧。' },
    ],
    stateDelta: {
      timeDeltaMin: 30,
      enter: ['妈妈'],
      spawnNpc: { name: '快递员小周', subtitle: '楼下快递员', persona: '麻利热情的小哥' },
    },
  })
  assert.equal(turnRes.world.messagesByScene[sceneId].length, 2)
  assert.equal(turnRes.world.clock.hour, 20)
  assert.equal(turnRes.world.clock.minute, 0)
  const spawnedNpc = turnRes.world.characters.find(c => c.name === '快递员小周')
  assert.equal(spawnedNpc?.kind, 'npc')
  const presentAfterTurn = turnRes.world.scenes.find(s => s.id === sceneId).presentIds
  assert.ok(presentAfterTurn.includes(mom.id))
  assert.ok(presentAfterTurn.includes(spawnedNpc.id))

  // Replace last assistant (regenerate) & restore version
  const regenWorld = store.replaceLastAssistant(ownerUser, w.id, sceneId, {
    content: '别磨蹭了，菜都要凉了。',
    stateDelta: { timeDeltaMin: 15, enter: ['妈妈'], spawnNpc: { name: '快递员小周', subtitle: '快递员', persona: '热情' } },
  })
  const lastMsg = regenWorld.messagesByScene[sceneId].at(-1)
  assert.equal(lastMsg.content, '别磨蹭了，菜都要凉了。')
  assert.equal(lastMsg.versions.length, 1)
  assert.equal(regenWorld.clock.minute, 45) // 19:30 + 15min after reverting 30min

  const restoredVer = store.restoreLastVersion(ownerUser, w.id, sceneId)
  assert.equal(restoredVer.messagesByScene[sceneId].at(-1).content, '刚敲门了，走吧。')

  // Single-step undo withdraws the entire turn + restores clock, present cast & removes spawned NPC
  const undoRes = store.undoLastTurn(ownerUser, w.id, sceneId)
  assert.equal(undoRes.restoredInput, '姐，妈妈叫吃饭了吗？')
  assert.equal(undoRes.world.messagesByScene[sceneId].length, 0)
  assert.equal(undoRes.world.clock.hour, clockBefore.hour)
  assert.equal(undoRes.world.clock.minute, clockBefore.minute)
  assert.deepEqual(undoRes.world.scenes.find(s => s.id === sceneId).presentIds, [sis.id])
  assert.equal(undoRes.world.characters.some(c => c.name === '快递员小周'), false)

  // Second consecutive undo MUST fail (single-step only)
  assert.throws(() => store.undoLastTurn(ownerUser, w.id, sceneId), /仅支持单步撤回/)
})

test('world-import: parses both JSON and Markdown world packs and creates isolated worlds', async t => {
  const store = await makeStore(t)
  const md = `
# 世界：周末老宅
类型：现代家庭
时间：2026-06-01 18:00
背景：南方小城的三层老宅，一家人偶尔周末聚在一起吃饭。
规则：日常现实向，不出现超自然设定。

## 玩家资料
身份：刚毕业不久的小儿子
外貌：戴黑框眼镜，常穿卫衣

## 人物
### 姐姐（林知微）
身份：产品经理
设定：说话直接、爱吐槽但很照顾家人，周末回家常窝在沙发上回消息。
口癖：少贫嘴；先洗手去
开场白：回来了？鞋摆整齐点。

### 堂姐
身份：大三学生
类型：main
设定：爱凑热闹、消息灵通，总能带来学校里的新鲜八卦。

## 关系
- 姐姐 -> 玩家 | 姐弟 | 嘴硬心软 | 好感:75
- 堂姐 -> 姐姐 | 姐妹 | 经常互相拆台 | 好感:68

## 初始记忆
- [user_pref][知情:*] 玩家不吃香菜，点外卖和做菜都会避开
- [event][知情:姐姐] 上周姐姐加班发烧，是玩家半夜送去的退烧药 | 姐姐:嘴上说麻烦其实挺感动

## 场景
### 客厅
类型：固定
在场：姐姐、堂姐
描述：晚饭前的客厅，电视开着声音不大。
`
  const parsed = parseWorldPack(md)
  assert.equal(parsed.world.name, '周末老宅')
  assert.equal(parsed.world.clock.month, 6)
  assert.equal(parsed.world.clock.hour, 18)
  assert.equal(parsed.world.clock.minute, 0)
  const parsedHalfHour = parseWorldPack('# 测试时间\n\n## 初始时间\n2026-05-12 19:30\n\n## 人物\n### 甲\n设定：测试')
  assert.equal(parsedHalfHour.world.clock.hour, 19)
  assert.equal(parsedHalfHour.world.clock.minute, 30)
  assert.equal(parsed.characters.length, 2)
  assert.equal(parsed.relations.length, 2)
  assert.equal(parsed.memories.length, 2)
  assert.equal(parsed.scenes.length, 1)

  const created = store.importWorldPack(ownerUser, md)
  assert.equal(created.name, '周末老宅')
  assert.equal(created.characters.length, 2)
  const sis = created.characters.find(c => c.name.includes('姐姐'))
  const secretEvent = created.memories.find(m => m.content.includes('退烧药'))
  assert.deepEqual(secretEvent.knowers, [sis.id])
  assert.equal(secretEvent.beliefs[sis.id], '嘴上说麻烦其实挺感动')
  // Opening message generated from present character's greeting
  assert.equal(created.messagesByScene[created.activeSceneId].length, 1)
})

test('world-store: legacy migration is idempotent and v2 backup round-trips cleanly', async t => {
  const store = await makeStore(t)
  const legacy = {
    format: 'echo-backup',
    version: 1,
    state: {
      nickname: '老玩家',
      provider: 'p1',
      memory: 20,
      favorites: ['mio'],
      custom: [{ id: 'custom-1', name: '阿茶', persona: '猫咖老板', greeting: '欢迎光临' }],
      worlds: { huideng: { scene: 'dock', day: 2 } },
      threads: [
        {
          id: 'thr-1',
          owner: 'mio',
          title: '午夜电台',
          branch: '旧分支A',
          story: { summary: '聊到下雨天', through: 2, notes: [{ text: '喜欢热可可', locked: true }], relations: [] },
          messages: [
            { role: 'assistant', content: '晚上好' },
            { role: 'user', content: '晚上好呀' },
          ],
        },
      ],
    },
    art: [{ id: 'art-legacy-1', thread: 'thr-1', owner: 'mio', at: 1, prompt: '雨夜电台', image: TINY_PNG }],
  }

  const first = store.migrateLegacyBundle(ownerUser, legacy, roster)
  assert.equal(first.imported.templates, 1)
  assert.equal(first.imported.worlds, 1)
  assert.equal(first.imported.art, 1)
  assert.equal(first.snapshot.prefs.huideng.day, 2)
  assert.equal(first.snapshot.worlds[0].legacyBranch, '旧分支A')

  // Running migration a second time does not duplicate worlds or art
  const second = store.migrateLegacyBundle(ownerUser, legacy, roster)
  assert.equal(second.imported.worlds, 0)
  assert.equal(second.imported.art, 0)

  // Export v2 backup and restore cleanly into a fresh user
  const backup = store.exportBackup(ownerUser)
  assert.equal(backup.format, 'echo-world-backup')
  assert.equal(backup.worlds.length, 1)
  assert.equal(backup.art.length, 1)

  const restored = store.importBackup(aliceUser, backup, roster)
  assert.equal(restored.snapshot.worlds.length, 1)
  assert.equal(restored.snapshot.prefs.nickname, '老玩家')
  assert.equal(store.listArt(aliceUser).length, 1)
})

test('god-agent: separates discussion, safe immediate ops, and destructive confirm ops', async () => {
  const world = {
    id: 'w1',
    name: '测试世界',
    genre: '现代',
    premise: '家庭日常',
    rules: '',
    clock: { ...defaultClock(), label: formatClock(defaultClock()) },
    activeSceneId: 's1',
    characters: [{ id: 'c1', name: '姐姐', kind: 'main', persona: '温柔', config: { replyLength: 'medium', actionFreq: 'normal', allowThoughts: true, proactivity: 'medium' } }],
    relations: [],
    scenes: [{ id: 's1', title: '客厅', kind: 'dynamic', presentIds: ['c1'] }],
    memories: [],
    messagesByScene: { s1: [{ role: 'assistant', speaker: '姐姐', content: '〔其实有点累〕没事啦。' }] },
    directorMessages: [],
  }
  const dossier = buildWorldDossier(world, { nickname: '小明', userMessage: '她为什么叹气？' })
  assert.ok(dossier.includes('〔其实有点累〕'), 'God dossier should include character thoughts for analysis')

  const parsed = parseGodResponse(JSON.stringify({
    reply: '已把时间调到明早，但删除角色需要你确认。',
    ops: [
      { op: 'advance_clock', summary: '推进到次日早上', data: { preset: 'next_morning' } },
      { op: 'delete_character', summary: '删除姐姐', data: { name: '姐姐' } },
    ],
    suggestRegenerate: true,
  }))
  assert.equal(parsed.safeOps.length, 1)
  assert.equal(parsed.confirmOps.length, 1)
  assert.equal(parsed.confirmOps[0].op, 'delete_character')
  assert.equal(parsed.suggestRegenerate, true)

  // discussOnly forces empty ops even if model proposes edits
  const mockFetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ reply: '可以这样安排', ops: [{ op: 'advance_clock', data: { deltaMinutes: 60 } }] }) } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const res = await runGodTurn({
    world,
    userMessage: '聊聊而已',
    discussOnly: true,
    provider: { purpose: 'text', kind: 'openai', model: 'mock', url: 'http://mock', key: 'k' },
    request: mockFetch,
  })
  assert.equal(res.safeOps.length, 0)
  assert.equal(res.confirmOps.length, 0)
})

test('HTTP server: enforces auth, isolation, turn+undo, art binary, and God endpoint', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'echo-http-world-'))
  const password = randomBytes(20).toString('base64url')
  await setOwnerPassword(directory, password)

  const godFetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          reply: '已把时间推进到第二天早上，并保留了一项删除操作的确认提示。',
          ops: [
            { op: 'set_clock', summary: '推进到次日早上', data: { preset: 'next_morning' } },
            { op: 'reset_world_story', summary: '重置剧情', data: {} },
          ],
          suggestRegenerate: false,
        }),
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })

  const server = await createEchoServer({ directory, assets, godRequest: godFetch })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await once(server, 'close')
    await rm(directory, { recursive: true, force: true })
  })

  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`
  function send(path, { body, cookie, method } = {}) {
    const hasBody = body !== undefined
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1',
        port,
        path,
        method: method || (hasBody ? 'POST' : 'GET'),
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(hasBody || ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { origin } : {}),
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
        },
      }, res => {
        const chunks = []
        res.on('data', c => chunks.push(c)).on('end', () => {
          const buf = Buffer.concat(chunks)
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buffer: buf,
            text: buf.toString('utf8'),
            json: () => JSON.parse(buf.toString('utf8')),
            cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
          })
        })
      })
      req.on('error', reject)
      req.end(hasBody ? JSON.stringify(body) : undefined)
    })
  }

  // Anonymous access blocked on all new endpoints
  for (const p of ['/api/sync', '/api/worlds', '/api/backup', '/api/art', '/api/art/nope/image']) {
    assert.equal((await send(p)).status, 401, p)
  }

  // Owner logs in
  const loginRes = await send('/api/login', { body: { username: 'admin', password } })
  assert.equal(loginRes.status, 200)
  const ownerCookie = loginRes.cookie

  // Sync works and creates default prefs
  const syncRes = await send('/api/sync', { cookie: ownerCookie })
  assert.equal(syncRes.status, 200)
  assert.equal(syncRes.json().worlds.length, 0)

  // Add a text provider so /god can run
  const modelRes = await send('/api/models', {
    cookie: ownerCookie,
    body: { name: 'Mock', kind: 'relay', purpose: 'text', base: 'https://example.com/v1', model: 'gpt-mock', key: 'sk-test-12345' },
  })
  assert.equal(modelRes.status, 200)
  const modelsList = (await send('/api/models', { cookie: ownerCookie })).json()
  const mockProviderId = modelsList[0].id

  // Create world, commit turn, undo turn
  const createRes = await send('/api/worlds', {
    cookie: ownerCookie,
    body: { name: '海边民宿', characters: [{ name: '星野澪', persona: '深夜电台主播' }] },
  })
  assert.equal(createRes.status, 201)
  const world = createRes.json()
  const sceneId = world.activeSceneId

  const turnRes = await send(`/api/worlds/${world.id}/scenes/${sceneId}/turn`, {
    cookie: ownerCookie,
    body: {
      userMessage: { content: '晚上好呀' },
      assistantMessages: [{ author: world.characters[0].id, speaker: '星野澪', content: '晚上好，刚泡好茶。' }],
    },
  })
  assert.equal(turnRes.status, 200)
  assert.equal(turnRes.json().world.messagesByScene[sceneId].length, 2)

  const undoRes = await send(`/api/worlds/${world.id}/scenes/${sceneId}/undo`, {
    cookie: ownerCookie,
    body: {},
  })
  assert.equal(undoRes.status, 200)
  assert.equal(undoRes.json().restoredInput, '晚上好呀')
  assert.equal(undoRes.json().world.messagesByScene[sceneId].length, 0)

  // God side-chat executes safe op immediately, holds destructive op for confirmation, and isolates history in channel='director'
  const godRes = await send(`/api/worlds/${world.id}/god`, {
    cookie: ownerCookie,
    body: { message: '推进到明早，顺便问下重置剧情', provider: mockProviderId },
  })
  assert.equal(godRes.status, 200)
  const godData = godRes.json()
  assert.equal(godData.applied.length, 1)
  assert.equal(godData.pendingConfirmOps.length, 1)
  assert.equal(godData.pendingConfirmOps[0].op, 'reset_world_story')
  assert.equal(godData.world.clock.day, 13)
  assert.equal(godData.world.clock.hour, 8)
  assert.equal(godData.world.directorMessages.length, 2)
  assert.equal(godData.world.messagesByScene[sceneId].length, 0)

  // Art binary upload & authenticated download
  const artSave = await send('/api/art', {
    cookie: ownerCookie,
    body: { worldId: world.id, sceneId, prompt: '海边日出', dataUrl: TINY_PNG },
  })
  assert.equal(artSave.status, 201)
  const artImg = await send(artSave.json().image, { cookie: ownerCookie })
  assert.equal(artImg.status, 200)
  assert.equal(artImg.headers['content-type'], 'image/png')
  assert.ok(artImg.buffer.length > 20)
})

test('world-store: importBackup is fully atomic and preserves existing saves + art files on failure', async t => {
  const store = await makeStore(t, { memberArtLimit: 2 })
  const original = store.createWorld(aliceUser, {
    name: '重要旧档',
    premise: '不能丢的世界设定',
    characters: [{ name: '姐姐', persona: '温柔的姐姐' }],
  })
  const origArt = store.saveArt(aliceUser, { worldId: original.id, sceneId: original.activeSceneId, prompt: '旧图', dataUrl: TINY_PNG })
  const origBytes = store.readArtBinary(aliceUser, origArt.id).bytes

  // Case 1: Backup fails mid-way due to malformed world character (empty name)
  const badBackup = store.exportBackup(aliceUser)
  badBackup.worlds.push({
    name: '损坏世界',
    characters: [{ name: '', persona: '无效' }], // throws inside createWorld!
    scenes: [],
    messagesByScene: {},
  })
  assert.throws(() => store.importBackup(aliceUser, badBackup, roster), /人物名称不能为空/)

  // Original world & original art binary on disk MUST be 100% intact!
  const afterBad = store.listWorldSummaries(aliceUser)
  assert.equal(afterBad.length, 1)
  assert.equal(afterBad[0].name, '重要旧档')
  assert.deepEqual(store.readArtBinary(aliceUser, origArt.id).bytes, origBytes)

  // Case 2: Backup fails due to corrupt art dataUrl or quota limit
  const overQuotaBackup = store.exportBackup(aliceUser)
  overQuotaBackup.art.push({ dataUrl: TINY_PNG, prompt: '图2' }, { dataUrl: TINY_PNG, prompt: '图3超限' })
  assert.throws(() => store.importBackup(aliceUser, overQuotaBackup, roster), err => err.status === 413)
  assert.equal(store.listWorldSummaries(aliceUser)[0].name, '重要旧档')
  assert.deepEqual(store.readArtBinary(aliceUser, origArt.id).bytes, origBytes)
})

test('world-store: cross-scene undo never rolls back a later turn in another scene', async t => {
  const store = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '双场景测试',
    characters: [{ name: '姐姐', persona: '姐姐' }],
    scenes: [
      { title: '客厅', kind: 'fixed', present: ['姐姐'] },
      { title: '餐厅', kind: 'fixed', present: ['姐姐'] },
    ],
  })
  const livingRoom = w.scenes.find(s => s.title === '客厅')
  const diningRoom = w.scenes.find(s => s.title === '餐厅')
  const sis = w.characters[0]

  // Turn 1 in 客厅 advances clock 19:30 -> 20:00
  const afterT1 = store.commitTurn(ownerUser, w.id, livingRoom.id, {
    userMessage: { content: '在客厅聊会儿' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '好呀' }],
    stateDelta: { timeDeltaMin: 30 },
  })
  assert.equal(afterT1.world.clock.hour, 20)
  assert.equal(afterT1.world.clock.minute, 0)
  assert.ok(afterT1.world.scenes.find(s => s.id === livingRoom.id).lastUndoableTurnId)

  // Turn 2 in 餐厅 advances clock 20:00 -> 21:00 and MUST clear 客厅's undo marker
  const afterT2 = store.commitTurn(ownerUser, w.id, diningRoom.id, {
    userMessage: { content: '来餐厅吃饭吧' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '开饭啦' }],
    stateDelta: { timeDeltaMin: 60 },
  })
  assert.equal(afterT2.world.clock.hour, 21)
  assert.equal(afterT2.world.clock.minute, 0)
  assert.equal(afterT2.world.scenes.find(s => s.id === livingRoom.id).lastUndoableTurnId, '')
  assert.ok(afterT2.world.scenes.find(s => s.id === diningRoom.id).lastUndoableTurnId)

  // Attempting to undo 客厅 MUST fail and leave world clock at 21:00 intact
  assert.throws(() => store.undoLastTurn(ownerUser, w.id, livingRoom.id), /仅支持单步撤回/)
  assert.equal(store.getWorld(ownerUser, w.id).clock.hour, 21)

  // Undoing the truly latest turn (餐厅) succeeds and restores 20:00
  const afterUndo = store.undoLastTurn(ownerUser, w.id, diningRoom.id)
  assert.equal(afterUndo.restoredInput, '来餐厅吃饭吧')
  assert.equal(afterUndo.world.clock.hour, 20)
  assert.equal(afterUndo.world.clock.minute, 0)
})
