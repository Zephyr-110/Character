import test from 'node:test'
import assert from 'node:assert/strict'
import { prepare, reply } from '../chat.mjs'
import { connection } from '../connections.mjs'
import {
  extractStateDirective,
  filterMemoriesForCharacter,
  hasEpistemicDivergence,
  sanitizeHistoryForAudience,
  splitMultiBubbles,
  stripControlBlock,
  stripThoughts,
} from '../epistemic.mjs'
import { roster } from '../src/characters.js'
import { compress, direct, narrate, recall, scenePrompt, storyOf } from '../src/story.js'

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
