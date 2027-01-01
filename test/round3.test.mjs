import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { prepare, MAX_HISTORY_MESSAGES } from '../chat.mjs'
import { connection } from '../connections.mjs'
import {
  filterMessagesVisibleToAll,
  hasEpistemicDivergence,
} from '../epistemic.mjs'
import { openWorldStore } from '../world-store.mjs'
import { historyForTurns } from '../src/storage.js'
import { findMentions, resolveMentions } from '../src/mentions.js'
import {
  buildEnsembleSource,
  compressWorld,
  direct,
  ensembleReply,
  narrate,
  recallPublicMemories,
  splitTurns,
  worldCompressionRange,
} from '../src/story.js'

const provider = connection({ kind: 'qwen', key: 'test-only' })
const ownerUser = { userId: 'owner', username: 'admin', role: 'owner' }

async function makeStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'echo-r3-'))
  const store = openWorldStore(dir)
  t.after(async () => {
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  return store
}

// ============================================================================
// Issue 1: Turn-based memory compression, 33-turn 2-cycle zero-gap verification,
// multi-character turn counting, failure recovery, and configurable bounds.
// ============================================================================
test('Issue 1: 33 continuous turns across 2 compression cycles maintain zero context gap', async t => {
  const store = await makeStore(t)
  let world = store.createWorld(ownerUser, {
    name: '长对话记忆测试世界',
    premise: '测试连续 33 轮对话的记忆归档周期。',
    characters: [
      { name: '姐姐', persona: '嘴硬心软的大姐', greeting: '回来了？先坐吧。' },
    ],
  })
  const sceneId = world.activeSceneId
  const sis = world.characters[0]
  const prefs = { provider: 'p1', nickname: '小宇', memory: 16, threshold: 24, autoMemory: true }

  const compressions = []
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    // Extract all turn numbers present in this compression prompt
    const foundTurns = [...new Set([...body.source.matchAll(/第(\d+)轮暗号/g)].map(m => Number(m[1])))]
    const prevSummaryMatch = body.source.match(/上次摘要：([^\n]+)/)
    const prevSummary = prevSummaryMatch && prevSummaryMatch[1] !== '无' ? prevSummaryMatch[1] : ''
    const summaryText = [prevSummary, `已归档轮次:${foundTurns.join(',')}`].filter(Boolean).join('；')
    const json = {
      summary: summaryText,
      events: [{ content: `归档事件(${foundTurns[0]}-${foundTurns.at(-1)})`, scope: 'event', knowers: ['姐姐'] }],
      relations: [],
    }
    return new Response(JSON.stringify({ text: JSON.stringify(json) }) + '\n{"done":true}\n', { status: 200 })
  }

  // Run 33 continuous turns (turns 1..33)
  for (let turn = 1; turn <= 33; turn++) {
    const scene = world.scenes.find(s => s.id === sceneId)
    const dbMsgs = world.messagesByScene[sceneId]
    const inFlightUser = { role: 'user', content: `第${turn}轮暗号：TOKEN_${turn}`, visibleTo: [sis.id] }
    const nextMsgs = [...dbMsgs, inFlightUser]

    // Auto-compression check before generating turn
    const range = worldCompressionRange(scene, nextMsgs, prefs)
    if (range) {
      const archivedTurns = splitTurns(nextMsgs.slice(0, range[1]), range[0]).length
      compressions.push({ beforeTurn: turn, range, archivedTurns })
      const ops = await compressWorld(world, scene, range, nextMsgs, prefs, new AbortController().signal)
      const res = store.applyWorldOps(ownerUser, world.id, ops, { expectedRevision: world.revision })
      world = res.world
    }

    const updatedScene = world.scenes.find(s => s.id === sceneId)
    const activeMsgs = [...world.messagesByScene[sceneId], inFlightUser]
    const selected = historyForTurns(activeMsgs, {
      retainTurns: prefs.memory,
      through: updatedScene.summaryThrough,
      autoMemory: true,
      keepOpening: true,
    })

    // Verify ZERO context gap: EVERY turn 1..turn must be present EITHER in summary OR verbatim in selected!
    const verbatimText = selected.map(m => m.content).join('\n')
    const summaryText = updatedScene.summary || ''
    for (let k = 1; k <= turn; k++) {
      const inVerbatim = verbatimText.includes(`TOKEN_${k}`)
      const inSummary = new RegExp(`(?:[:,])${k}(?:[,；]|$)`).test(summaryText)
      assert.ok(inVerbatim || inSummary, `Context gap at Turn ${turn}: Turn ${k} is missing from both verbatim history and summary!`)
    }

    // Specific milestone assertions matching spec
    const verbatimTurns = splitTurns(selected, 0).length
    if (turn === 16) {
      assert.equal(compressions.length, 0)
      assert.equal(verbatimTurns, 16)
    } else if (turn === 20) {
      assert.equal(compressions.length, 0, 'Turn 20 must NOT have compressed yet')
      assert.equal(verbatimTurns, 20, 'Turn 20 must carry ALL 20 turns with ZERO gap')
    } else if (turn === 24) {
      assert.equal(compressions.length, 0)
      assert.equal(verbatimTurns, 24)
    } else if (turn === 25) {
      assert.equal(compressions.length, 1, '1st compression must trigger right before Turn 25')
      assert.equal(compressions[0].archivedTurns, 8, '1st compression must archive earliest 8 turns (1..8)')
      assert.equal(verbatimTurns, 17, 'After 1st compression: 16 completed turns (9..24) + in-flight Turn 25 = 17')
      assert.ok(!verbatimText.includes('TOKEN_8\n') && !verbatimText.includes('TOKEN_1\n'))
      assert.ok(verbatimText.includes('TOKEN_9'))
    } else if (turn === 28) {
      assert.equal(compressions.length, 1)
      assert.equal(verbatimTurns, 20, 'Turn 28 grows naturally to 20 turns (9..28) with ZERO gap')
    } else if (turn === 32) {
      assert.equal(compressions.length, 1)
      assert.equal(verbatimTurns, 24)
    } else if (turn === 33) {
      assert.equal(compressions.length, 2, '2nd compression must trigger right before Turn 33')
      assert.equal(compressions[1].archivedTurns, 8, '2nd compression must archive next 8 turns (9..16)')
      assert.equal(verbatimTurns, 17, 'After 2nd compression: 16 completed turns (17..32) + in-flight Turn 33 = 17')
      assert.ok(verbatimText.includes('TOKEN_17'))
      assert.ok(summaryText.includes('16'))
    }

    // Verify server prepare() accepts the assembled payload on EVERY turn
    const req = prepare({
      character: sis,
      nickname: '小宇',
      messages: selected,
      context: updatedScene.summary ? `前情提要：${updatedScene.summary}` : undefined,
      summaryKnowers: updatedScene.summaryKnowers,
      worldMemories: world.memories,
    }, provider)
    assert.ok(req.messages.length >= 2)

    // Commit this turn to SQLite
    const committed = store.commitTurn(ownerUser, world.id, sceneId, {
      userMessage: { content: inFlightUser.content, visibleTo: [sis.id] },
      assistantMessages: [{ author: sis.id, speaker: '姐姐', content: `收到第${turn}轮。`, visibleTo: [sis.id] }],
      expectedRevision: world.revision,
    })
    world = committed.world
  }

  assert.equal(compressions.length, 2)
})

test('Issue 1B: multi-character group turn counting (5 chars / 10 bubbles = 1 turn) & compression failure recovery', async t => {
  const store = await makeStore(t)
  let world = store.createWorld(ownerUser, {
    name: '五人家庭群聊',
    characters: [
      { name: '爸爸', persona: '爸爸' },
      { name: '妈妈', persona: '妈妈' },
      { name: '姐姐', persona: '姐姐' },
      { name: '堂姐', persona: '堂姐' },
      { name: '表弟', persona: '表弟' },
    ],
    scenes: [{ title: '餐厅', kind: 'fixed', present: ['爸爸', '妈妈', '姐姐', '堂姐', '表弟'] }],
  })
  const sceneId = world.activeSceneId
  const allIds = world.characters.map(c => c.id)
  const prefs = { provider: 'p1', nickname: '小宇', memory: 16, threshold: 24, autoMemory: true }

  // Commit 23 heavy group turns: 1 user + 5 characters (each multi-bubble) + 1 narration = 7 messages/turn -> 161 messages total!
  for (let turn = 1; turn <= 23; turn++) {
    const res = store.commitTurn(ownerUser, world.id, sceneId, {
      userMessage: { content: `大家第${turn}轮聊什么？`, visibleTo: allIds },
      assistantMessages: [
        ...world.characters.map(ch => ({
          author: ch.id,
          speaker: ch.name,
          content: `${ch.name}气泡一 ||| ${ch.name}气泡二（第${turn}轮）`,
          visibleTo: allIds,
        })),
        { author: 'narrator', speaker: '旁白', content: `第${turn}轮餐厅氛围轻松。`, visibleTo: allIds },
      ],
      expectedRevision: world.revision,
    })
    world = res.world
  }

  const msgs23 = world.messagesByScene[sceneId]
  assert.equal(msgs23.length, 23 * 7)
  assert.equal(splitTurns(msgs23, 0).length, 23, '5 chars + 10 bubbles + narration + 1 user MUST count as exactly 1 turn')

  // Regenerating & version-switching the last assistant message must NOT increase turn count
  world = store.replaceLastAssistant(ownerUser, world.id, sceneId, { content: '重生成的旁白' })
  world = store.restoreLastVersion(ownerUser, world.id, sceneId)
  assert.equal(splitTurns(world.messagesByScene[sceneId], 0).length, 23)

  // God side-chat messages live in channel='director' and MUST NOT affect main turn count
  store.appendDirectorExchange(ownerUser, world.id, { userMessage: '上帝讨论', assistantMessage: '好的' })
  world = store.getWorld(ownerUser, world.id)
  assert.equal(splitTurns(world.messagesByScene[sceneId], 0).length, 23)

  // At 23 turns (161 messages > old 32 cap!), compression MUST NOT trigger yet, AND prepare() MUST accept all 161+ messages!
  const scene23 = world.scenes.find(s => s.id === sceneId)
  assert.equal(worldCompressionRange(scene23, world.messagesByScene[sceneId], prefs), null)

  const turn24User = { role: 'user', content: '第24轮来了', visibleTo: allIds }
  const selected24 = historyForTurns([...world.messagesByScene[sceneId], turn24User], {
    retainTurns: 16,
    through: 0,
    autoMemory: true,
    keepOpening: false,
  })
  assert.equal(selected24.length, 162)
  assert.ok(selected24.length <= MAX_HISTORY_MESSAGES)
  const prepared24 = prepare({
    character: world.characters[2],
    nickname: '小宇',
    group: { name: '餐厅', scene: '晚饭', members: world.characters.map(c => c.name) },
    messages: selected24,
  }, provider)
  assert.ok(prepared24.messages[1].content.includes('大家第1轮聊什么？'))
  assert.ok(prepared24.messages[1].content.includes('第24轮来了'))

  // Commit Turn 24 -> now 24 completed turns (168 msgs)
  world = store.commitTurn(ownerUser, world.id, sceneId, {
    userMessage: turn24User,
    assistantMessages: [{ author: world.characters[0].id, speaker: '爸爸', content: '吃饭吧。', visibleTo: allIds }],
    expectedRevision: world.revision,
  }).world

  // Simulate compression FAILURE at Turn 25: summaryThrough stays 0, all 24 turns retained, Turn 26 retries 9 turns!
  const scene24 = world.scenes.find(s => s.id === sceneId)
  const msgs25 = [...world.messagesByScene[sceneId], { role: 'user', content: '第25轮', visibleTo: allIds }]
  const range25 = worldCompressionRange(scene24, msgs25, prefs)
  assert.ok(range25, '24 completed turns must trigger compression')
  assert.equal(splitTurns(msgs25.slice(0, range25[1]), range25[0]).length, 8)
  // Suppose compression failed -> summaryThrough remains 0 -> historyForTurns retains all unarchived turns intact!
  const fallback25 = historyForTurns(msgs25, { retainTurns: 16, through: scene24.summaryThrough, autoMemory: true, keepOpening: false })
  assert.equal(fallback25.length, msgs25.length, 'failed compression must NOT silently drop unarchived turns')

  // Commit Turn 25 without having compressed -> at Turn 26, range automatically catches up to compress 9 turns leaving 16!
  world = store.commitTurn(ownerUser, world.id, sceneId, {
    userMessage: { content: '第25轮', visibleTo: allIds },
    assistantMessages: [{ author: world.characters[0].id, speaker: '爸爸', content: '嗯。', visibleTo: allIds }],
    expectedRevision: world.revision,
  }).world
  const scene25 = world.scenes.find(s => s.id === sceneId)
  const msgs26 = [...world.messagesByScene[sceneId], { role: 'user', content: '第26轮', visibleTo: allIds }]
  const retryRange26 = worldCompressionRange(scene25, msgs26, prefs)
  assert.equal(splitTurns(msgs26.slice(0, retryRange26[1]), retryRange26[0]).length, 9)

  // Auto-memory OFF keeps exact retainTurns complete turns and never auto-triggers
  const offPrefs = { ...prefs, autoMemory: false, memory: 6 }
  assert.equal(worldCompressionRange(scene25, msgs26, offPrefs), null)
  const retainedOff = historyForTurns(msgs26, { retainTurns: 6, through: 0, autoMemory: false, keepOpening: false })
  assert.equal(splitTurns(retainedOff, 0).length, 7, '6 completed turns + 1 in-flight user turn')

  // Configurable prefs bounds on server (supports >40 retain turns & enforces threshold >= memory + 2)
  const savedPrefs = store.savePrefs(ownerUser, { memory: 45, threshold: 30, autoMemory: true })
  assert.equal(savedPrefs.memory, 45)
  assert.equal(savedPrefs.threshold, 47)
})

// ============================================================================
// Issue 2: Group -> Solo transition preserves real speaker identities
// ============================================================================
test('Issue 2: solo prompt after group-to-solo transition keeps departed speaker attribution and thought isolation', () => {
  const sister = { id: 'sister', name: '姐姐', persona: '嘴硬心软的大姐' }
  const cousin = { id: 'cousin', name: '堂姐', persona: '在隔壁读大学的堂姐' }

  const history = [
    // Private chat between player & cousin BEFORE sister arrived -> sister MUST NOT see!
    { role: 'user', content: '堂姐，我把日记藏在床底了。', visibleTo: [cousin.id] },
    { role: 'assistant', author: cousin.id, speaker: '堂姐', content: '放心我不说。', visibleTo: [cousin.id] },
    // Group conversation when both sister & cousin were present
    { role: 'user', content: '你们俩东西都收好了吗？', visibleTo: [sister.id, cousin.id] },
    { role: 'assistant', author: cousin.id, speaker: '堂姐', content: '我的小提琴放在二楼。〔希望没人碰坏琴弦〕', visibleTo: [sister.id, cousin.id] },
    { role: 'assistant', author: sister.id, speaker: '姐姐', content: '我的包在玄关。〔她怎么总丢三落四〕', visibleTo: [sister.id, cousin.id] },
    { role: 'assistant', author: 'narrator', speaker: '旁白', content: '堂姐背上帆布包推门离开了客厅。', visibleTo: [sister.id, cousin.id] },
    // Now solo: only sister remains!
    { role: 'user', content: '刚才谁说小提琴放二楼的？〔其实我忘了〕', visibleTo: [sister.id] },
  ]

  const soloReq = prepare({
    character: sister,
    nickname: '小宇',
    messages: history,
    scene: { title: '客厅', multi: false },
  }, provider)

  const sys = soloReq.messages[0].content
  // Must NOT send cousin's line as an unattributed assistant turn!
  assert.equal(soloReq.messages.filter(m => m.role === 'assistant').length, 0, 'departed speaker history must use attributed transcript rather than raw assistant role')
  assert.equal(soloReq.messages.length, 2)
  const transcript = soloReq.messages[1].content

  assert.match(sys, /身份区分提醒.*堂姐/)
  assert.ok(transcript.includes('堂姐：我的小提琴放在二楼。'), 'cousin must remain clearly attributed as speaker')
  assert.ok(transcript.includes('姐姐：我的包在玄关。〔她怎么总丢三落四〕'), 'sister retains own attribution & own thought')
  assert.ok(transcript.includes('旁白：堂姐背上帆布包推门离开了客厅。'), 'narrator remains clearly attributed')
  assert.ok(transcript.includes('小宇：刚才谁说小提琴放二楼的？'), 'player remains clearly attributed')

  // Cognitive isolation MUST still hold!
  assert.ok(!transcript.includes('希望没人碰坏琴弦'), 'departed cousin thought must NEVER leak to sister')
  assert.ok(!transcript.includes('其实我忘了'), 'player thought must NEVER leak to sister')
  assert.ok(!transcript.includes('日记藏在床底'), 'private chat before sister arrived must NEVER leak')
})

// ============================================================================
// Issue 3: Ensemble mode inherits full public world context & excludes all
// unseen private chats / secrets / divergent beliefs
// ============================================================================
test('Issue 3: ensemble mode carries full public world context, drops unseen private chats, and detects divergence', async t => {
  const sister = { id: 'sis', name: '姐姐', subtitle: '大姐', persona: '直率爱吐槽', activity: '在客厅拆快递', voiceSamples: ['别瞎掺和'], config: { replyLength: 'short' } }
  const cousin = { id: 'cou', name: '堂姐', subtitle: '大学生', persona: '爱讲八卦', activity: '在沙发啃苹果', config: { actionFreq: 'rare' } }
  const mom = { id: 'mom', name: '妈妈', subtitle: '妈妈', persona: '温和细心' }

  const world = {
    id: 'w-ens',
    name: '城南老院',
    premise: '周末一家人在三层老宅聚会。',
    rules: '绝对现实向日常，严禁出现魔法或科幻元素。',
    clock: { label: '2026年5月12日 周二 19:30' },
    playerProfile: { identity: '刚毕业的弟弟', appearance: '黑框眼镜' },
    directorNotes: '整体保持轻松斗嘴的家庭生活感。',
    characters: [sister, cousin, mom],
  }
  const scene = {
    id: 's-living',
    title: '客厅',
    location: '一楼客厅',
    description: '电视开着晚间新闻。',
    presentIds: [sister.id, cousin.id],
    summary: '大家刚在客厅聊起暑假安排。',
    summaryKnowers: ['*'],
    tempDirection: '这一幕围绕选旅游目的地展开。',
    settings: { speechMode: 'ensemble', autoAdvance: true, allowEntryLeave: true, extraPrompt: '每人回复不超过两句话' },
  }
  const memories = [
    { id: 'm-pub', scope: 'world_fact', content: '家里院子种了一棵老桂花树', knowers: ['*'] },
    { id: 'm-pref', scope: 'user_pref', content: '玩家不吃香菜', knowers: [sister.id, cousin.id] },
    { id: 'm-sec', scope: 'secret', content: '妈妈藏了一张中奖彩票在抽屉里', knowers: [mom.id] },
    { id: 'm-sis-sec', scope: 'secret', content: '姐姐准备给玩家买相机当惊喜', knowers: [sister.id] },
    { id: 'm-belief', scope: 'event', content: '上周吵架', knowers: [sister.id, cousin.id], beliefs: { [sister.id]: '气对方态度差', [cousin.id]: '觉得两人太幼稚' } },
  ]
  const messages = [
    // Unseen private chat with mom (seenCount === 0 for [sister, cousin]!) -> MUST be dropped from ensemble!
    { role: 'user', content: '妈，我偷偷挂了一门选修课，别让姐和堂姐知道。', visibleTo: [mom.id] },
    { role: 'assistant', author: mom.id, speaker: '妈妈', content: '行，咱俩先瞒着。', visibleTo: [mom.id] },
    // Public chat witnessed by both present characters
    { role: 'user', content: '暑假去哪玩比较好？〔其实我想去海边〕', visibleTo: [sister.id, cousin.id] },
    { role: 'assistant', author: sister.id, speaker: '姐姐', content: '别去人挤人的网红景点就行。', visibleTo: [sister.id, cousin.id] },
  ]

  // 1. Divergence detection catches secret known by sister, per-char beliefs, partial messages, restricted summary, thoughts
  assert.equal(hasEpistemicDivergence([sister.id, cousin.id], messages, memories, ['*']), true)
  assert.equal(hasEpistemicDivergence([sister.id, cousin.id], messages, [memories[0], memories[4]], ['*']), true, 'per-character beliefs must trigger divergence')
  assert.equal(hasEpistemicDivergence([sister.id, cousin.id], messages, [memories[0]], [sister.id]), true, 'restricted summaryKnowers must trigger divergence')
  assert.equal(hasEpistemicDivergence([sister.id, cousin.id], [...messages, { role: 'assistant', author: sister.id, speaker: '姐姐', content: '行吧〔真麻烦〕', visibleTo: [sister.id, cousin.id] }], [memories[0]], ['*']), true, 'character thought must trigger divergence')

  // When only truly public memories + unseen mom-only private chat exist, divergence is false and unseen mom chat is stripped cleanly!
  const safeMemories = [memories[0], memories[1], memories[2]] // mom's secret has knownCount === 0 for [sister, cousin]
  assert.equal(hasEpistemicDivergence([sister.id, cousin.id], messages, safeMemories, ['*']), false)

  // 2. recallPublicMemories & buildEnsembleSource carry full world context & exclude mom's unseen chat/secret/thoughts
  const visiblePublic = filterMessagesVisibleToAll(messages, [sister.id, cousin.id])
  assert.equal(visiblePublic.length, 2)
  assert.ok(!JSON.stringify(visiblePublic).includes('挂了一门选修课'))
  assert.ok(!JSON.stringify(visiblePublic).includes('其实我想去海边'))

  const publicMems = await recallPublicMemories(memories, [sister.id, cousin.id], visiblePublic, {}, new AbortController().signal)
  assert.deepEqual(publicMems.map(m => m.id).sort(), ['m-pref', 'm-pub'])

  const source = buildEnsembleSource({
    world,
    scene,
    members: [sister, cousin],
    messages,
    data: { nickname: '小宇' },
    publicMemories: publicMems,
    relations: [{ fromName: '姐姐', toName: '小宇', label: '姐弟', attitude: '爱斗嘴', affinity: 80 }],
    availableCast: ['妈妈'],
    maxSpeakers: 2,
  })
  assert.ok(source.includes('绝对现实向日常，严禁出现魔法或科幻元素'), 'ensemble MUST include world rules')
  assert.ok(source.includes('整体保持轻松斗嘴的家庭生活感'), 'ensemble MUST include long-term directorNotes')
  assert.ok(source.includes('这一幕围绕选旅游目的地展开'), 'ensemble MUST include scene tempDirection')
  assert.ok(source.includes('每人回复不超过两句话'), 'ensemble MUST include scene extraPrompt')
  assert.ok(source.includes('2026年5月12日 周二 19:30'), 'ensemble MUST include world clock')
  assert.ok(source.includes('刚毕业的弟弟'), 'ensemble MUST include player profile')
  assert.ok(source.includes('家里院子种了一棵老桂花树'), 'ensemble MUST include public world memories')
  assert.ok(source.includes('玩家不吃香菜'), 'ensemble MUST include public user_pref memories')
  assert.ok(source.includes('姐弟'), 'ensemble MUST include public relations')
  assert.ok(source.includes('在客厅拆快递') && source.includes('别瞎掺和'), 'ensemble MUST include cast activity & voiceSamples')
  assert.ok(!source.includes('挂了一门选修课'), 'ensemble MUST exclude unseen historical private chat (seenCount === 0)')
  assert.ok(!source.includes('中奖彩票'), 'ensemble MUST exclude secret memories')
  assert.ok(!source.includes('买相机'), 'ensemble MUST exclude private memories')
  assert.ok(!source.includes('其实我想去海边'), 'ensemble MUST exclude hidden thoughts')

  // 3. ensembleReply parses both turns and optional stateDelta; direct/narrate also exclude unseen mom private chat!
  const capturedSources = []
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    capturedSources.push(body)
    const out = body.task === 'ensemble'
      ? JSON.stringify({ turns: [{ speaker: '姐姐', content: '去青岛吹吹海风得了。' }], stateDelta: { timeDeltaMin: 15 } })
      : body.task === 'director'
        ? JSON.stringify({ speakers: ['姐姐'] })
        : '客厅里传来电视新闻的背景声。'
    return new Response(JSON.stringify({ text: out }) + '\n{"done":true}\n', { status: 200 })
  }

  const res = await ensembleReply({
    world,
    scene,
    members: [sister, cousin],
    messages,
    data: { provider: 'p1', nickname: '小宇' },
    publicMemories: publicMems,
    relations: [],
    availableCast: ['妈妈'],
    maxSpeakers: 2,
  }, new AbortController().signal)
  assert.equal(res.length, 1)
  assert.equal(res[0].character.id, sister.id)
  assert.deepEqual(res.stateDelta, { timeDeltaMin: 15 })

  await direct({ name: '客厅', members: [sister, cousin] }, messages, '', { provider: 'p1' }, new AbortController().signal, 2, [sister.id, cousin.id])
  await narrate({ name: '客厅', members: [sister, cousin] }, messages, '', { provider: 'p1' }, new AbortController().signal, () => {}, [sister.id, cousin.id])
  for (const req of capturedSources) {
    assert.ok(!req.source.includes('挂了一门选修课'), `${req.task} MUST NOT receive unseen historical private chat`)
  }
})

// ============================================================================
// Issue 4: Undo after manual compression leaves zero residual memory/summary
// ============================================================================
test('Issue 4: manual compression skips currently undoable turn (client + server guard) so undo leaves zero residual memory', async t => {
  const store = await makeStore(t)
  let world = store.createWorld(ownerUser, {
    name: '撤回记忆一致性测试',
    characters: [{ name: '姐姐', persona: '大姐' }],
  })
  const sceneId = world.activeSceneId
  const sis = world.characters[0]

  // Turn 1 (currently undoable)
  world = store.commitTurn(ownerUser, world.id, sceneId, {
    userMessage: { content: '第一轮：暗号青柠风车', visibleTo: [sis.id] },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '记住青柠风车了。', visibleTo: [sis.id] }],
  }).world
  const sc1 = world.scenes.find(s => s.id === sceneId)
  const msgs1 = world.messagesByScene[sceneId]

  // Only 1 turn and it is undoable -> manual compression range MUST be null
  assert.equal(worldCompressionRange(sc1, msgs1, { memory: 16, threshold: 24 }, { manual: true }), null)
  // Server invariant MUST ALSO reject advancing summaryThrough into the undoable turn!
  assert.throws(
    () => store.applyWorldOps(ownerUser, world.id, [{
      op: 'update_scene',
      data: { sceneId, summary: '包含可撤回轮次', summaryThrough: 2 },
    }]),
    err => err.status === 400 && /仍可撤回/.test(err.message),
  )

  // Turn 2 (now Turn 1 is finalized, Turn 2 is undoable)
  world = store.commitTurn(ownerUser, world.id, sceneId, {
    userMessage: { content: '第二轮：即将撤回的暗号蓝鲸七号', visibleTo: [sis.id] },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '好的蓝鲸七号。', visibleTo: [sis.id] }],
  }).world
  const sc2 = world.scenes.find(s => s.id === sceneId)
  const msgs2 = world.messagesByScene[sceneId]

  // Manual compression range MUST cover ONLY Turn 1 [0, 2], skipping Turn 2 [2, 4]!
  const manualRange = worldCompressionRange(sc2, msgs2, { memory: 16, threshold: 24 }, { manual: true })
  assert.deepEqual(manualRange, [0, 2])

  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  let compressInput = ''
  globalThis.fetch = async (_url, init) => {
    compressInput = JSON.parse(init.body).source
    return new Response(JSON.stringify({
      text: JSON.stringify({
        summary: '聊到了青柠风车。',
        events: [{ content: '玩家提到青柠风车', scope: 'event', knowers: ['姐姐'] }],
        relations: [],
      }),
    }) + '\n{"done":true}\n', { status: 200 })
  }

  const ops = await compressWorld(world, sc2, manualRange, msgs2, { provider: 'p1', nickname: '小宇' }, new AbortController().signal)
  assert.ok(compressInput.includes('青柠风车'))
  assert.ok(!compressInput.includes('蓝鲸七号'), 'undoable turn MUST never enter manual compression prompt')

  world = store.applyWorldOps(ownerUser, world.id, ops, { expectedRevision: world.revision }).world
  assert.equal(world.scenes.find(s => s.id === sceneId).summaryThrough, 2)

  // Now undo Turn 2 -> messages, summary, and memories contain ZERO trace of 蓝鲸七号!
  const undone = store.undoLastTurn(ownerUser, world.id, sceneId)
  assert.equal(undone.restoredInput, '第二轮：即将撤回的暗号蓝鲸七号')
  assert.equal(undone.world.messagesByScene[sceneId].length, 2)
  assert.ok(!JSON.stringify(undone.world).includes('蓝鲸七号'), 'undone turn content must not remain anywhere in world state, summary, or memories')
  assert.ok(undone.world.scenes.find(s => s.id === sceneId).summary.includes('青柠风车'))
})

// ============================================================================
// Issue 5: Locked relationships cannot be overwritten by compression or auto ops
// ============================================================================
test('Issue 5: locked relationships cannot be overwritten by compression or automatic ops (both directions), while manual edits still work', async t => {
  const store = await makeStore(t)
  let world = store.createWorld(ownerUser, {
    name: '关系锁定测试',
    characters: [
      { name: '姐姐', persona: '大姐' },
      { name: '堂姐', persona: '堂姐' },
    ],
    scenes: [{ title: '客厅', kind: 'fixed', present: ['姐姐', '堂姐'] }],
  })
  const sceneId = world.activeSceneId
  const sis = world.characters.find(c => c.name === '姐姐')
  const cou = world.characters.find(c => c.name === '堂姐')

  // User locks relation 姐姐 -> 堂姐 at affinity 85
  world = store.applyWorldOps(ownerUser, world.id, [{
    op: 'upsert_relation',
    data: { from: '姐姐', to: '堂姐', label: '亲姐妹', attitude: '非常信任对方', affinity: 85, notes: '从小一起长大', locked: true },
  }]).world
  const relId = world.relations[0].id
  assert.equal(world.relations[0].affinity, 85)
  assert.equal(world.relations[0].locked, true)

  // 1. compressWorld skips BOTH forward (姐姐与堂姐) and reversed (堂姐与姐姐) locked pairs
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async () => new Response(JSON.stringify({
    text: JSON.stringify({
      summary: '两人拌了几句嘴。',
      events: [],
      relations: [
        { pair: '姐姐与堂姐', state: '关系降到冰点', affinity: 10 },
        { pair: '堂姐与姐姐', state: '彻底冷战', affinity: 5 },
      ],
    }),
  }) + '\n{"done":true}\n', { status: 200 })

  const msgs = [
    { role: 'user', content: '你们别拌嘴啦', visibleTo: [sis.id, cou.id] },
    { role: 'assistant', author: sis.id, speaker: '姐姐', content: '谁跟她拌嘴了', visibleTo: [sis.id, cou.id] },
  ]
  const ops = await compressWorld(world, world.scenes[0], [0, 2], msgs, { provider: 'p1', nickname: '小宇' }, new AbortController().signal)
  assert.equal(ops.filter(o => o.op === 'upsert_relation').length, 0, 'compressWorld must skip locked relations in either direction')

  // 2. Even if an automatic/compressed op hits server directly, world-store MUST ignore it completely!
  world = store.applyWorldOps(ownerUser, world.id, [
    {
      op: 'upsert_relation',
      source: 'compressed',
      data: { from: '姐姐', to: '堂姐', label: '陌生人', attitude: '敌视', affinity: 10, notes: '篡改', locked: false, respectLock: true },
    },
    {
      op: 'upsert_relation',
      source: 'auto',
      data: { from: '堂姐', to: '姐姐', label: '敌对', attitude: '反目成仇', affinity: 10, respectLock: true },
    },
  ]).world
  assert.equal(world.relations.length, 1, 'reversed auto op must NOT create a duplicate unlocked relation')
  assert.equal(world.relations[0].label, '亲姐妹')
  assert.equal(world.relations[0].attitude, '非常信任对方')
  assert.equal(world.relations[0].affinity, 85)
  assert.equal(world.relations[0].notes, '从小一起长大')
  assert.equal(world.relations[0].locked, true)

  // 3. Manual user edit (without respectLock / auto source) STILL works cleanly
  world = store.applyWorldOps(ownerUser, world.id, [{
    op: 'upsert_relation',
    data: { id: relId, from: '姐姐', to: '堂姐', label: '亲姐妹', attitude: '默契更深了', affinity: 92, locked: true },
  }]).world
  assert.equal(world.relations[0].affinity, 92)
  assert.equal(world.relations[0].attitude, '默契更深了')
  assert.equal(world.relations[0].locked, true)
})

// ============================================================================
// Issue 6: Idempotent commitTurn prevents duplicates on lost-response retries
// while keeping multi-device 409 conflict protection intact
// ============================================================================
test('Issue 6: commitTurn deduplicates lost-response retries by turnId & attemptId without breaking 409 protection', async t => {
  const store = await makeStore(t)
  const world = store.createWorld(ownerUser, {
    name: '网络异常幂等测试',
    characters: [{ name: '姐姐', persona: '大姐' }],
  })
  const sceneId = world.activeSceneId
  const sis = world.characters[0]
  const rev1 = world.revision
  const turnId = randomUUID()
  const attemptId = randomUUID()

  // 1. Server commits Turn 1 successfully (suppose response dropped on the wire before client received it)
  const first = store.commitTurn(ownerUser, world.id, sceneId, {
    turnId,
    attemptId,
    userMessage: { content: '今晚吃火锅吗？', visibleTo: [sis.id] },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '走啊，我换件外套。', visibleTo: [sis.id] }],
    stateDelta: { timeDeltaMin: 30 },
    expectedRevision: rev1,
  })
  assert.equal(first.deduplicated, undefined)
  assert.equal(first.world.messagesByScene[sceneId].length, 2)
  assert.equal(first.world.clock.hour, 20)
  assert.equal(first.world.clock.minute, 0)

  // 2. Client clicks "重新保存" with the SAME turnId/attemptId & stale expectedRevision (rev1)
  const replay = store.commitTurn(ownerUser, world.id, sceneId, {
    turnId,
    attemptId,
    userMessage: { content: '今晚吃火锅吗？', visibleTo: [sis.id] },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '走啊，我换件外套。', visibleTo: [sis.id] }],
    stateDelta: { timeDeltaMin: 30 },
    expectedRevision: rev1,
  })
  assert.equal(replay.deduplicated, true)
  assert.equal(replay.turnId, turnId)
  assert.equal(replay.world.messagesByScene[sceneId].length, 2, 'lost-response retry must NOT duplicate messages')
  assert.equal(replay.world.clock.hour, 20, 'lost-response retry must NOT advance clock twice')
  assert.equal(replay.world.clock.minute, 0)

  // 3. Another device sending a DIFFERENT turn with stale expectedRevision (rev1) MUST still get 409!
  assert.throws(
    () => store.commitTurn(ownerUser, world.id, sceneId, {
      turnId: randomUUID(),
      attemptId: randomUUID(),
      userMessage: { content: '另一台设备的过期消息', visibleTo: [sis.id] },
      assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '回复', visibleTo: [sis.id] }],
      expectedRevision: rev1,
    }),
    err => err.status === 409,
  )
})

// ============================================================================
// Issue 7: Failed retry preserves target/speechMode & unifies turn_id for undo
// ============================================================================
test('Issue 7: appendToTurnId keeps retried replies in the exact same turn_id for unified single-step undo & persists target metadata', async t => {
  const store = await makeStore(t)
  const world = store.createWorld(ownerUser, {
    name: '三人群聊重试测试',
    characters: [
      { name: '姐姐', persona: '大姐' },
      { name: '堂姐', persona: '堂姐' },
      { name: '妈妈', persona: '妈妈' },
    ],
    scenes: [{ title: '客厅', kind: 'fixed', present: ['姐姐', '堂姐', '妈妈'] }],
  })
  const sceneId = world.activeSceneId
  const sis = world.characters.find(c => c.name === '姐姐')
  const cou = world.characters.find(c => c.name === '堂姐')
  const allIds = world.characters.map(c => c.id)

  // Partial commit: user targeted sister + first reply succeeded under turnId T1
  const turnId = randomUUID()
  const part1 = store.commitTurn(ownerUser, world.id, sceneId, {
    turnId,
    attemptId: randomUUID(),
    userMessage: { content: '姐，帮我拿一下二楼的书', visibleTo: allIds, target: sis.id, speechMode: 'all' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '行，等我一下。', visibleTo: allIds }],
    expectedRevision: world.revision,
  })
  const savedUser = part1.world.messagesByScene[sceneId][0]
  assert.equal(savedUser.target, sis.id)
  assert.equal(savedUser.speechMode, 'all')
  assert.equal(savedUser.turnId, turnId)

  // Retry remaining speaker under appendToTurnId = turnId with its own attemptId
  const retryAttemptId = randomUUID()
  const part2 = store.commitTurn(ownerUser, world.id, sceneId, {
    turnId,
    appendToTurnId: turnId,
    attemptId: retryAttemptId,
    userMessage: null,
    assistantMessages: [{ author: cou.id, speaker: '堂姐', content: '顺便把我的谱子也拿下来呗。', visibleTo: allIds }],
    expectedRevision: part1.world.revision,
  })
  const msgs = part2.world.messagesByScene[sceneId]
  assert.equal(msgs.length, 3)
  assert.equal(msgs[2].turnId, turnId, 'retried reply must share original turn_id')
  assert.equal(splitTurns(msgs, 0).length, 1, 'retry must NOT create an extra turn')

  // Lost-response replay on appendToTurnId deduplicates cleanly via attemptId!
  const dupPart2 = store.commitTurn(ownerUser, world.id, sceneId, {
    turnId,
    appendToTurnId: turnId,
    attemptId: retryAttemptId,
    userMessage: null,
    assistantMessages: [{ author: cou.id, speaker: '堂姐', content: '顺便把我的谱子也拿下来呗。', visibleTo: allIds }],
    expectedRevision: part1.world.revision,
  })
  assert.equal(dupPart2.deduplicated, true)
  assert.equal(dupPart2.world.messagesByScene[sceneId].length, 3)

  // Single-step undo withdraws BOTH the original user message AND all replies in one shot!
  const undone = store.undoLastTurn(ownerUser, world.id, sceneId)
  assert.equal(undone.restoredInput, '姐，帮我拿一下二楼的书')
  assert.equal(undone.world.messagesByScene[sceneId].length, 0)
})

// ============================================================================
// Review 8c7a700 Regression Suite (P1 + P2 + Observations)
// ============================================================================
test('Review #2 & #3: replace-last, restore-version & undo bind to exact target/revision/latest-turn and restore state on version switch', async t => {
  const store = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '并发与时间线保护',
    characters: [
      { name: '姐姐', persona: '温和' },
      { name: '堂姐', persona: '爽快' },
    ],
    scenes: [
      { title: '卧室', kind: 'fixed', present: ['姐姐'] },
      { title: '客厅', kind: 'fixed', present: ['堂姐'] },
    ],
  })
  const bedroom = w.scenes.find(s => s.title === '卧室')
  const living = w.scenes.find(s => s.title === '客厅')
  const sis = w.characters.find(c => c.name === '姐姐')
  const cou = w.characters.find(c => c.name === '堂姐')

  // Turn 1 in bedroom: 19:30 -> 20:30 (+60m)
  const t1 = store.commitTurn(ownerUser, w.id, bedroom.id, {
    userMessage: { content: '明天带什么？' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '带蓝伞。' }],
    stateDelta: { timeDeltaMin: 60 },
    expectedRevision: w.revision,
  })
  const m1 = t1.world.messagesByScene[bedroom.id].at(-1)
  assert.equal(t1.world.clock.hour, 20)
  assert.equal(t1.world.clock.minute, 30)

  // Device A replaces m1 -> '带绿伞。' (+15m -> 19:45), attemptId = A1, response lost on wire
  const attemptA1 = randomUUID()
  const afterReplace = store.replaceLastAssistant(ownerUser, w.id, bedroom.id, {
    content: '带绿伞。',
    stateDelta: { timeDeltaMin: 15 },
    targetMessageId: m1.id,
    expectedTurnId: t1.turnId,
    expectedRevision: t1.world.revision,
    attemptId: attemptA1,
  })
  assert.equal(afterReplace.clock.hour, 19)
  assert.equal(afterReplace.clock.minute, 45)

  // Version switch restores BOTH old text ('带蓝伞。') AND old clock (20:30)!
  const switchedBack = store.restoreLastVersion(ownerUser, w.id, bedroom.id, {
    targetMessageId: m1.id,
    expectedTurnId: t1.turnId,
    expectedRevision: afterReplace.revision,
  })
  assert.equal(switchedBack.messagesByScene[bedroom.id].at(-1).content, '带蓝伞。')
  assert.equal(switchedBack.clock.hour, 20)
  assert.equal(switchedBack.clock.minute, 30)

  // Device B commits Turn 2 in bedroom (+61m -> 21:31)
  const t2 = store.commitTurn(ownerUser, w.id, bedroom.id, {
    userMessage: { content: '周三几点见？' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '下午四点。' }],
    stateDelta: { timeDeltaMin: 61 },
    expectedRevision: switchedBack.revision,
  })
  assert.equal(t2.world.clock.hour, 21)
  assert.equal(t2.world.clock.minute, 31)

  // Device A clicks re-save for lost attemptA1 -> MUST deduplicate & NEVER overwrite Device B's '下午四点。' or 21:31!
  const deduped = store.replaceLastAssistant(ownerUser, w.id, bedroom.id, {
    content: '带绿伞。',
    stateDelta: { timeDeltaMin: 15 },
    targetMessageId: m1.id,
    expectedTurnId: t1.turnId,
    expectedRevision: t1.world.revision,
    attemptId: attemptA1,
  })
  assert.equal(deduped.deduplicated, true)
  assert.equal(deduped.messagesByScene[bedroom.id].at(-1).content, '下午四点。')
  assert.equal(deduped.clock.hour, 21)
  assert.equal(deduped.clock.minute, 31)

  // Stale Device A undo (expecting t1.turnId) MUST throw 409 and NOT delete Device B's Turn 2!
  assert.throws(
    () => store.undoLastTurn(ownerUser, w.id, bedroom.id, { expectedTurnId: t1.turnId, expectedRevision: t1.world.revision }),
    err => err.status === 409,
  )
  assert.equal(store.getWorld(ownerUser, w.id).messagesByScene[bedroom.id].at(-1).content, '下午四点。')

  // Cross-scene timeline guard (Case 12): Living room advances clock by +120m (21:31 -> 23:31)
  const t3 = store.commitTurn(ownerUser, w.id, living.id, {
    userMessage: { content: '客厅第二场' },
    assistantMessages: [{ author: cou.id, speaker: '堂姐', content: '好呀。' }],
    stateDelta: { timeDeltaMin: 120 },
    expectedRevision: t2.world.revision,
  })
  assert.equal(t3.world.clock.hour, 23)
  assert.equal(t3.world.clock.minute, 31)

  // Returning to bedroom with LATEST revision: replacing or restoring bedroom's older message MUST be rejected (409)!
  const bedLast = t3.world.messagesByScene[bedroom.id].at(-1)
  assert.throws(
    () => store.replaceLastAssistant(ownerUser, w.id, bedroom.id, {
      content: '试图倒拨时间',
      stateDelta: { timeDeltaMin: 3 },
      targetMessageId: bedLast.id,
      expectedTurnId: bedLast.turnId,
      expectedRevision: t3.world.revision,
    }),
    err => err.status === 409,
  )
  assert.equal(store.getWorld(ownerUser, w.id).clock.hour, 23)
  assert.equal(store.getWorld(ownerUser, w.id).clock.minute, 31)
})

test('Review #4: explicit empty knowers [] stays nobody-knows (never widened to *) on both upsert_memory and createWorld', async t => {
  const store = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '空知情者保护',
    characters: [
      { name: '姐姐', persona: '温和' },
      { name: '堂姐', persona: '爽快' },
    ],
    memories: [
      { scope: 'secret', content: '创世无人知晓秘密', knowers: [] },
    ],
  })
  assert.deepEqual(w.memories[0].knowers, [])

  const { world: w2 } = store.applyWorldOps(ownerUser, w.id, [{
    op: 'upsert_memory',
    data: { scope: 'secret', content: '青瓷海鸥', knowers: [] },
  }])
  const saved = w2.memories.find(m => m.content === '青瓷海鸥')
  assert.deepEqual(saved.knowers, [])
  // Neither character receives it in prepare()
  for (const ch of w2.characters) {
    const req = prepare({
      character: ch,
      nickname: '漫游者',
      messages: [{ role: 'user', content: '你知道青瓷海鸥吗？' }],
      worldMemories: w2.memories,
    }, provider)
    assert.ok(!req.messages[0].content.includes('青瓷海鸥'))
    assert.ok(!req.messages[0].content.includes('创世无人知晓秘密'))
  }
})

test('Review #5: incomplete v2 backup missing worlds/templates/art/prefs/version MUST reject without wiping existing saves, and full backup preserves wallpaper & sourceSceneId', async t => {
  const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const store = await makeStore(t)
  const one = store.createWorld(ownerUser, {
    name: '重要存档',
    characters: [{ name: '姐姐', persona: '温和' }],
  })
  const art = store.saveArt(ownerUser, { worldId: one.id, sceneId: one.activeSceneId, prompt: '背景图', dataUrl: TINY_PNG })
  store.applyWorldOps(ownerUser, one.id, [
    { op: 'update_scene', data: { sceneId: one.activeSceneId, wallpaperId: art.id } },
    { op: 'upsert_memory', data: { scope: 'event', content: '客厅记忆', sourceSceneId: one.activeSceneId, sourceSeq: 2, knowers: ['*'] } },
  ])

  const validBackup = store.exportBackup(ownerUser)
  for (const key of ['worlds', 'templates', 'art', 'prefs', 'version']) {
    const bad = structuredClone(validBackup)
    delete bad[key]
    assert.throws(() => store.importBackup(ownerUser, bad), err => err.status === 400, `missing ${key} must fail`)
    assert.equal(store.listWorldSummaries(ownerUser).length, 1, `missing ${key} must NOT wipe existing world`)
  }

  // Full valid backup restores wallpaperId & memory.sourceSceneId cleanly remapped to new IDs!
  const restored = store.importBackup(ownerUser, validBackup)
  const rw = store.getWorld(ownerUser, restored.snapshot.worlds[0].id)
  const rArt = store.listArt(ownerUser)
  assert.equal(rArt.length, 1)
  assert.equal(rw.scenes[0].wallpaperId, rArt[0].id, 'restored wallpaperId must remap to restored art id')
  assert.equal(rw.memories[0].sourceSceneId, rw.scenes[0].id, 'restored memory sourceSceneId must remap to restored scene id')
})

test('Review #6: compressWorld resolves player nickname to player ID and skips unparseable relation pairs without aborting archival', async t => {
  const store = await makeStore(t)
  let world = store.createWorld(ownerUser, {
    name: '昵称关系归档测试',
    characters: [{ name: '姐姐', persona: '温和' }],
  })
  const sceneId = world.activeSceneId
  const sis = world.characters[0]
  world = store.applyWorldOps(ownerUser, world.id, [
    { op: 'upsert_relation', data: { from: sis.id, to: 'player', attitude: '亲密', affinity: 65 } },
  ]).world

  const msgs = [
    { role: 'user', content: '周末喝茶吧', visibleTo: [sis.id] },
    { role: 'assistant', author: sis.id, speaker: '姐姐', content: '好呀。', visibleTo: [sis.id] },
  ]
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    const pair = body.source.match(/"pair":"([^"]+)"/)?.[1] || '姐姐与漫游者'
    return new Response(JSON.stringify({
      text: JSON.stringify({
        summary: '约好周末喝茶。',
        events: [{ content: '约好喝茶', scope: 'event', knowers: ['姐姐'] }],
        relations: [
          { pair, state: '关心', affinity: 70 },
          { pair: '不存在的路人与幽灵', state: '奇怪', affinity: 10 },
        ],
      }),
    }) + '\n{"done":true}\n', { status: 200 })
  }

  const ops = await compressWorld(world, world.scenes[0], [0, 2], msgs, { provider: 'p1', nickname: '漫游者' }, new AbortController().signal)
  const res = store.applyWorldOps(ownerUser, world.id, ops, { expectedRevision: world.revision })
  assert.equal(res.world.scenes[0].summaryThrough, 2)
  assert.ok(res.world.memories.some(m => m.content === '约好喝茶'))
  assert.equal(res.world.relations.length, 1)
  assert.equal(res.world.relations[0].affinity, 70)
  assert.equal(res.world.relations[0].attitude, '关心')

  // Even a direct compressed op with an unparseable party is skipped safely on server without rolling back valid ops
  const res2 = store.applyWorldOps(ownerUser, res.world.id, [
    { op: 'upsert_relation', source: 'compressed', data: { from: '不存在', to: '未知', attitude: 'x', respectLock: true } },
    { op: 'upsert_memory', data: { scope: 'event', content: '有效事件', knowers: ['姐姐'] } },
  ])
  assert.ok(res2.world.memories.some(m => m.content === '有效事件'))
})

test('Review #8 & Observations: reject invalid appendToTurnId, ignore @mention inside thoughts, emit character_belief in ensemble, and auto-archive before 240-msg cap', async t => {
  const store = await makeStore(t)
  const w = store.createWorld(ownerUser, {
    name: '补发与观察项测试',
    characters: [
      { name: '姐姐', persona: '温和' },
      { name: '堂姐', persona: '爽快' },
    ],
  })
  const sceneId = w.activeSceneId
  const sis = w.characters[0]

  // appendToTurnId pointing to nonexistent or undone turn MUST fail with 409
  assert.throws(
    () => store.commitTurn(ownerUser, w.id, sceneId, {
      appendToTurnId: 'nonexistent-turn-id',
      userMessage: null,
      assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '孤儿回复' }],
    }),
    err => err.status === 409,
  )

  const t1 = store.commitTurn(ownerUser, w.id, sceneId, {
    userMessage: { content: '测试' },
    assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '收到' }],
  })
  store.undoLastTurn(ownerUser, w.id, sceneId)
  assert.throws(
    () => store.commitTurn(ownerUser, w.id, sceneId, {
      appendToTurnId: t1.turnId,
      userMessage: null,
      assistantMessages: [{ author: sis.id, speaker: '姐姐', content: '撤回后残留补发' }],
    }),
    err => err.status === 409,
  )

  // @mention inside 〔心声〕 MUST NOT target or summon that character
  const members = [{ id: 'a', name: '姐姐' }, { id: 'b', name: '堂姐' }]
  assert.deepEqual(findMentions(members, '我想寄信。〔千万别让 @堂姐 知道〕'), [])
  assert.equal(resolveMentions(members, '我想寄信。〔千万别让 @堂姐 知道〕').mentions, members)
  const spokenOnly = findMentions(members, '@姐姐 帮忙拿一下〔别叫 @堂姐 〕')
  assert.equal(spokenOnly.length, 1)
  assert.equal(spokenOnly[0].member.id, 'a')

  // Ensemble includes shared character_belief (共同印象与传闻)
  const ensSrc = buildEnsembleSource({
    world: { name: '老宅', premise: '日常' },
    scene: { title: '客厅', presentIds: ['a', 'b'], settings: {} },
    members,
    messages: [],
    publicMemories: [{ id: 'cb1', scope: 'character_belief', content: '邻居老王好像要搬家', knowers: ['*'] }],
  })
  assert.ok(ensSrc.includes('邻居老王好像要搬家'))

  // Large custom threshold (48) in a 5-char group archives early before hitting the 240-message cap
  const heavyMsgs = []
  for (let i = 0; i < 38; i++) {
    heavyMsgs.push({ role: 'user', content: `轮${i}` })
    for (let k = 0; k < 5; k++) heavyMsgs.push({ role: 'assistant', author: `c${k}`, speaker: `角色${k}`, content: `答${i}-${k}` })
  } // 38 * 6 = 228 messages (>= 220)
  const earlyRange = worldCompressionRange({ summaryThrough: 0, lastUndoableTurnId: '' }, heavyMsgs, { memory: 16, threshold: 48, autoMemory: true })
  assert.ok(earlyRange && earlyRange[1] > 0, 'approaching 240-msg cap with autoMemory=true should trigger early complete-turn archival')
})
