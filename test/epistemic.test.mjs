import test from 'node:test'
import assert from 'node:assert/strict'
import { prepare, reply } from '../chat.mjs'
import { connection } from '../connections.mjs'
import {
  extractStateDirective,
  filterMemoriesForCharacter,
  hasEpistemicDivergence,
  isAudienceAllowed,
  rankMemoriesForQuery,
  sanitizeHistoryForAudience,
  splitMultiBubbles,
  stripControlBlock,
  stripThoughts,
} from '../epistemic.mjs'
import { roster } from '../src/characters.js'
import { compress, compressWorld, direct, narrate, recall, recallWorldMemories, scenePrompt, storyOf } from '../src/story.js'

const provider = connection({ kind: 'qwen', key: 'test-only' })
const cat = roster.find(c => c.id === 'cat') || roster[0]
const sister = { id: 'sister', name: '姐姐', persona: '嘴硬心软的亲姐姐，爱斗嘴。' }
const mom = { id: 'mom', name: '妈妈', persona: '细心但偶尔唠叨的妈妈。' }
const cousin = { id: 'cousin', name: '堂姐', persona: '在隔壁大学读书的堂姐。' }

test('reported production leak: character NEVER receives player inner thoughts in solo or group chat', () => {
  const secretMessage = '@煤球 我想寄一封信。〔收件人叫松针汽水七号。〕你听清收件人叫什么了吗？'
  const soloReq = prepare({
    character: cat,
    nickname: '玩家',
    messages: [{ role: 'user', content: secretMessage }],
  }, provider)
  const soloPayload = JSON.stringify(soloReq)
  assert.ok(!soloPayload.includes('松针汽水七号'), 'solo prompt must not contain player thought')
  assert.match(soloReq.messages.at(-1).content, /我想寄一封信。/)
  assert.match(soloReq.messages.at(-1).content, /你听清收件人叫什么了吗/)

  const groupReq = prepare({
    character: cat,
    nickname: '玩家',
    group: { name: '夜空邮局', members: [cat.name, sister.name], scene: '邮局柜台' },
    messages: [{ role: 'user', content: secretMessage }],
  }, provider)
  assert.ok(!JSON.stringify(groupReq).includes('松针汽水七号'), 'group prompt must not contain player thought')

  // Pure-thought user message never leaks and still produces a valid turn
  const pureThought = prepare({
    character: cat,
    nickname: '玩家',
    messages: [{ role: 'user', content: '〔绝对不能告诉煤球箱子密码是 9420〕' }],
  }, provider)
  assert.ok(!JSON.stringify(pureThought).includes('9420'))
  assert.match(pureThought.messages.at(-1).content, /沉默/)
})

test('character A keeps own thoughts while character B never sees A thoughts or absent-room messages', () => {
  const history = [
    { role: 'user', content: '姐，我把妈妈的花瓶摔了。〔千万别让妈知道〕', visibleTo: ['sister'] },
    { role: 'assistant', author: 'sister', speaker: '姐姐', content: '行了先藏起来。〔真是个闯祸精〕', visibleTo: ['sister'] },
    { role: 'user', content: '妈，你进来啦？', visibleTo: ['sister', 'mom'] },
  ]
  const forSister = sanitizeHistoryForAudience(history, { kind: 'character', charId: 'sister', charName: '姐姐' })
  assert.equal(forSister.length, 3)
  assert.ok(!forSister[0].content.includes('千万别让妈知道'))
  assert.ok(forSister[1].content.includes('真是个闯祸精'), 'character retains own past thought')

  const forMom = sanitizeHistoryForAudience(history, { kind: 'character', charId: 'mom', charName: '妈妈' })
  assert.equal(forMom.length, 1, 'mom must not see private conversation before entering room')
  assert.equal(forMom[0].content, '妈，你进来啦？')
  assert.ok(!JSON.stringify(forMom).includes('花瓶'))
  assert.ok(!JSON.stringify(forMom).includes('闯祸精'))
})

test('memory compressor, recall, director, narrator and scenePrompt never leak thoughts', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    const body = JSON.parse(opts.body)
    requests.push(body)
    const replyJson = body.task === 'director'
      ? { speakers: [cat.name] }
      : body.task === 'memory'
        ? { summary: '讨论寄信', facts: ['玩家想寄一封信'], relations: [] }
        : '夜风吹过信箱。'
    const text = typeof replyJson === 'string' ? replyJson : JSON.stringify(replyJson)
    return new Response(JSON.stringify({ text }) + '\n{"done":true}\n')
  })

  const secretHistory = [
    { role: 'user', content: '@煤球 我想寄一封信。〔收件人叫松针汽水七号。〕' },
    { role: 'assistant', author: 'cat', speaker: '煤球', content: '寄给谁呀？〔希望不是鱼干账单〕' },
    { role: 'user', content: '你听清收件人叫什么了吗？' },
  ]
  const story = storyOf({
    story: {
      notes: [
        { text: '松针汽水七号是旧档案编号', at: 0 },
        ...Array.from({ length: 6 }, (_, i) => ({ text: `常规记录 ${i + 1}`, at: i + 1 })),
      ],
    },
  })
  const prefs = { provider: 'p1', memory: 8 }

  const recalled = await recall(story, secretHistory, {}, new AbortController().signal)
  assert.ok(!recalled.includes('松针汽水七号'), 'recall query must ignore hidden thoughts')

  await compress(story, [0, 2], secretHistory, cat, prefs)
  await direct({ name: '邮局', members: [cat, sister] }, secretHistory, '夜色', prefs)
  await narrate(cat, secretHistory, '夜色', prefs, new AbortController().signal, () => {})

  for (const req of requests) {
    assert.ok(!req.source.includes('松针汽水七号'), `${req.task} leaked player thought`)
    assert.ok(!req.source.includes('鱼干账单'), `${req.task} leaked character thought`)
  }

  const artPrompt = scenePrompt({ messages: secretHistory, story }, cat, 1, { artStyle: '水彩' })
  assert.ok(!artPrompt.includes('松针汽水七号'))
  assert.ok(!artPrompt.includes('鱼干账单'))

  // Server-side reply() also strips thoughts on all non-god tasks
  let capturedBody
  await Array.fromAsync(reply(
    { task: 'narration', source: '对话：你好〔秘密内容〕' },
    provider,
    undefined,
    async (_url, opts) => {
      capturedBody = JSON.parse(opts.body)
      return Response.json({ choices: [{ message: { content: '风停了。' } }] })
    },
  ))
  assert.ok(!JSON.stringify(capturedBody).includes('秘密内容'))
})

test('world memories enforce knowers and per-character beliefs, and detect epistemic divergence', () => {
  const memories = [
    {
      id: 'm1',
      scope: 'event',
      content: '晚饭前玩家和姐姐在卧室吵了一架',
      knowers: ['sister', 'mom', 'dad'],
      beliefs: {
        sister: '觉得玩家不尊重她',
        mom: '觉得姐姐最近压力太大',
        dad: '觉得两个孩子都不懂事',
      },
    },
    {
      id: 'm2',
      scope: 'world_fact',
      content: '家里养了一只叫团子的橘猫',
      knowers: ['*'],
    },
  ]

  const sisterMems = filterMemoriesForCharacter(memories, 'sister')
  assert.equal(sisterMems.length, 2)
  assert.equal(sisterMems[0].personalView, '觉得玩家不尊重她')

  const cousinMems = filterMemoriesForCharacter(memories, 'cousin')
  assert.equal(cousinMems.length, 1, 'absent cousin must not know about the argument')
  assert.equal(cousinMems[0].id, 'm2')

  assert.equal(hasEpistemicDivergence(['sister', 'cousin'], [], memories), true)
  assert.equal(hasEpistemicDivergence(['sister', 'mom'], [], [memories[1]]), false)
})

test('anti-slop prompt includes short-input guidance, character/scene config, and multi-bubble / state directives', () => {
  const req = prepare({
    character: { ...sister, voiceSamples: ['行吧，随你。', '又忘了带钥匙？'] },
    nickname: '小宇',
    messages: [{ role: 'user', content: '嗯' }],
    characterConfig: { replyLength: 'short', actionFreq: 'rare', allowThoughts: false, multiBubble: true },
    sceneConfig: { autoAdvance: true, allowEntryLeave: true, allowNpcSpawn: true },
    availableCast: ['妈妈', '爸爸'],
    clock: { label: '2026年5月12日 周二 19:20' },
  }, provider)
  const sys = req.messages[0].content
  assert.match(sys, /简短输入/)
  assert.match(sys, /不要单凭字少|绝不要单凭字少/)
  assert.match(sys, /\|\|\|/)
  assert.match(sys, /<<<ECHO_STATE>>>/)
  assert.match(sys, /2026年5月12日/)
  assert.match(sys, /又忘了带钥匙/)
  assert.match(sys, /关闭心声输出/)

  assert.deepEqual(splitMultiBubbles('行吧 ||| 那我先下去买菜了'), ['行吧', '那我先下去买菜了'])
  assert.equal(stripThoughts('你好〔心声1〕世界〔未闭合'), '你好世界')
  assert.equal(stripControlBlock('我去了\n<<<ECHO_ST', { streaming: true }), '我去了')
  const extracted = extractStateDirective('那咱们现在出发。\n<<<ECHO_STATE>>>\n{"timeDeltaMin":30,"enter":["妈妈"]}')
  assert.equal(extracted.text, '那咱们现在出发。')
  assert.deepEqual(extracted.directive, { timeDeltaMin: 30, enter: ['妈妈'] })
})

test('private chat memory compression NEVER leaks secrets to newly arrived characters', async t => {
  const world = {
    id: 'w-priv',
    characters: [sister, cousin],
    relations: [],
  }
  const scene = {
    id: 's-room',
    title: '卧室',
    presentIds: [sister.id, cousin.id], // cousin arrived later
    summary: '',
    summaryThrough: 0,
    summaryKnowers: ['*'],
  }
  const messages = [
    { role: 'user', content: '姐，我偷偷买了一套老洋房，先别告诉别人。', visibleTo: [sister.id] },
    { role: 'assistant', author: sister.id, speaker: '姐姐', content: '行，我嘴严着呢。', visibleTo: [sister.id] },
    { role: 'assistant', author: cousin.id, speaker: '堂姐', content: '哈喽我刚进门，你们聊啥呢？', visibleTo: [sister.id, cousin.id] },
    { role: 'user', content: '没聊啥，正准备下楼吃饭。', visibleTo: [sister.id, cousin.id] },
  ]

  // Simulate a sloppy LLM that tries to mark the private secret with knowers:["*"] or ["姐姐","堂姐"]
  const promptsSeen = []
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    promptsSeen.push(body.source)
    const isSeg1 = body.source.includes('老洋房')
    const json = isSeg1
      ? {
          summary: '玩家告诉姐姐自己偷偷买了老洋房。',
          events: [{ content: '玩家偷偷买了老洋房', scope: 'secret', knowers: ['*', '堂姐', '姐姐'] }],
          relations: [],
        }
      : {
          summary: '堂姐进门打招呼，大家准备下楼吃饭。',
          events: [{ content: '堂姐进门后大家准备去吃饭', scope: 'event', knowers: ['姐姐', '堂姐'] }],
          relations: [],
        }
    return new Response(JSON.stringify({ text: JSON.stringify(json) }) + '\n{"done":true}\n', { status: 200 })
  }

  const ops = await compressWorld(world, scene, [0, 4], messages, { provider: 'p1', nickname: '小宇' }, new AbortController().signal)
  // Segment 2 prompt must NEVER have seen Segment 1's private secret summary!
  assert.equal(promptsSeen.length, 2)
  assert.ok(!promptsSeen[1].includes('老洋房'), 'Segment 2 compression prompt must not include Segment 1 private summary')

  const updateSceneOp = ops.find(o => o.op === 'update_scene')
  assert.deepEqual(updateSceneOp.data.summaryKnowers, [sister.id], 'summaryKnowers must exclude latecomer cousin')

  const secretOp = ops.find(o => o.op === 'upsert_memory' && o.data.content.includes('老洋房'))
  assert.deepEqual(secretOp.data.knowers, [sister.id], 'hard clamp must strip cousin and * from private segment event')

  const dinnerOp = ops.find(o => o.op === 'upsert_memory' && o.data.content.includes('吃饭'))
  assert.deepEqual(dinnerOp.data.knowers.sort(), [cousin.id, sister.id].sort())

  // Epistemic divergence catches restricted summaryKnowers even if memories were empty
  assert.equal(hasEpistemicDivergence([sister.id, cousin.id], [], [], updateSceneOp.data.summaryKnowers), true)

  // Server prepare() must withhold private summary & secret memory from cousin, while delivering both to sister
  const memList = ops.filter(o => o.op === 'upsert_memory').map((o, i) => ({ id: `m${i}`, ...o.data }))
  const cousinReq = prepare({
    character: cousin,
    nickname: '小宇',
    messages: [{ role: 'user', content: '你刚才听到我买房了吗？', visibleTo: [sister.id, cousin.id] }],
    context: `前情提要：${updateSceneOp.data.summary}`,
    summaryKnowers: updateSceneOp.data.summaryKnowers,
    worldMemories: memList,
  }, provider)
  assert.ok(!cousinReq.messages[0].content.includes('老洋房'), 'cousin prompt must NOT include private summary or secret memory')

  const sisterReq = prepare({
    character: sister,
    nickname: '小宇',
    messages: [{ role: 'user', content: '别说漏嘴哦', visibleTo: [sister.id, cousin.id] }],
    context: `前情提要：${updateSceneOp.data.summary}`,
    summaryKnowers: updateSceneOp.data.summaryKnowers,
    worldMemories: memList,
  }, provider)
  assert.ok(sisterReq.messages[0].content.includes('老洋房'), 'sister prompt should retain private summary & secret memory')

  // Explicit empty knowers array [] must mean nobody knows (not wildcard)
  assert.equal(isAudienceAllowed([], sister.id), false)
  assert.equal(filterMemoriesForCharacter([{ id: 'x', content: '无人知晓', knowers: [] }], sister.id).length, 0)
})

test('world memory recall: keyword ranking in prepare() and optional vector recall with fallback', async t => {
  // Create 18 memories where the relevant memory is oldest (index 17, beyond slice(0,12))
  const memories = [
    ...Array.from({ length: 16 }, (_, i) => ({
      id: `filler-${i}`,
      scope: 'event',
      content: `普通日常琐事编号 ${i}，去超市买了日用品`,
      knowers: [sister.id],
      updatedAt: 2000 - i,
    })),
    {
      id: 'target-old',
      scope: 'event',
      content: '去年冬天在北海道小樽运河边捡到一枚银色胸针',
      knowers: [sister.id],
      updatedAt: 100,
    },
    {
      id: 'cousin-only',
      scope: 'secret',
      content: '堂姐私下把小樽胸针藏进了首饰盒',
      knowers: [cousin.id],
      updatedAt: 9999,
    },
  ]

  // Keyword ranking in server prepare() recalls the old relevant memory above fillers while excluding cousin-only secret
  const req = prepare({
    character: sister,
    nickname: '小宇',
    messages: [{ role: 'user', content: '你还记得我们在小樽运河边捡到的那枚银色胸针吗？', visibleTo: [sister.id] }],
    worldMemories: memories,
  }, provider)
  const sys = req.messages[0].content
  assert.ok(sys.includes('小樽运河边捡到一枚银色胸针'), 'keyword recall should surface relevant older memory past the 12-item cap')
  assert.ok(!sys.includes('藏进了首饰盒'), 'recall must never leak another character secret')

  // rankMemoriesForQuery always keeps locked memories first and never matches hidden thoughts
  const lockedMem = { id: 'lock', scope: 'event', content: '固定重要约定', knowers: [sister.id], locked: true, updatedAt: 1 }
  const ranked = rankMemoriesForQuery([memories[0], lockedMem, memories[16]], '〔小樽胸针〕今天吃面吗')
  assert.equal(ranked[0].id, 'lock')
  assert.equal(ranked[1].id, 'filler-0', 'hidden thought query must not boost secret keyword match')

  // recallWorldMemories uses /api/vectors when vectorProvider is set and scores accurately
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  let vectorCalls = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/vectors')) {
      vectorCalls++
      const { inputs } = JSON.parse(init.body)
      const scores = inputs.slice(1).map(txt => txt.includes('银色胸针') ? 0.98 : 0.05)
      return new Response(JSON.stringify({ scores }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    throw new Error('unexpected url ' + url)
  }
  const vecRecalled = await recallWorldMemories(
    memories,
    sister.id,
    [{ role: 'user', content: '上次旅行的纪念品还在吗？', visibleTo: [sister.id] }],
    { vectorProvider: 'vec-1' },
    new AbortController().signal,
  )
  assert.equal(vectorCalls, 1)
  assert.equal(vecRecalled[0].id, 'target-old', 'vector scores should surface semantically matched memory first')
  assert.equal(vecRecalled.some(m => m.id === 'cousin-only'), false, 'vector recall must never include unauthorized memory')
})
