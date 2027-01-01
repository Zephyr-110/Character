import test from 'node:test'
import assert from 'node:assert/strict'
import { prepare } from '../chat.mjs'
import { roster } from '../src/characters.js'
import { historyFor } from '../src/storage.js'
import { branchThread, changeOfScene, compress, compressionRange, direct, recall,
  scenePrompt, storyOf } from '../src/story.js'

const messages = Array.from({length:24},(_,i)=>({role:i%2?'user':'assistant',content:`片段 ${i+1}`}))
const role=roster[0]
const prefs={provider:'chat',memoryProvider:'archive',autoMemory:true,threshold:24,memory:8}
const story=storyOf({story:{world:'海岛电台',scene:'钟楼',sceneAt:10,summary:'已经到站',through:8,
  notes:[{text:'带上伞',at:2,locked:true},{text:'谜底',at:20,locked:true}],
  relations:[{pair:'甲乙',state:'朋友',affinity:90,at:5,locked:true},{pair:'丙丁',state:'仇敌',at:19}]}})

function textTask(t,report) {
  const requests=[]
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'/api/chat')
    requests.push(JSON.parse(opts.body))
    const text=typeof report==='string'?report:JSON.stringify(report)
    return new Response(JSON.stringify({text})+'\n{"done":true}\n')
  })
  return requests
}

test('fork keeps only memories and scenes known at the cut, never later edits or art',()=>{
  const thread={id:'main',messages,owner:role.id,story,wallpaper:'later'}
  const fork=branchThread(thread,7)
  assert.notEqual(fork.id,thread.id)
  assert.equal(fork.wallpaper,undefined)
  assert.equal(fork.messages.length,8)
  assert.equal(fork.story.summary,story.summary)
  assert.equal(fork.story.scene,'')
  assert.deepEqual(fork.story.notes,[story.notes[0]])
  assert.deepEqual(fork.story.relations,[story.relations[0]])
  assert.equal(branchThread(thread,9).story.scene,'钟楼')
  const edited={...thread,story:{...story,summary:'后写的剧透',summaryAt:22}}
  const earlier=branchThread(edited,10)
  assert.equal(earlier.story.summary,'')
  assert.equal(earlier.story.through,0)
  assert.equal(earlier.story.world,story.world)
  assert.equal(thread.messages.length,24)
  assert.equal(thread.story.notes.length,2)
})

test('archived text is not sent twice; solo greetings and regeneration inputs survive',()=>{
  const history=messages.slice(0,6)
  assert.deepEqual(historyFor(history,16,true,5).map(m=>m.content),['片段 6'])
  assert.deepEqual(historyFor(history,16,false,5).map(m=>m.content),['片段 1','片段 6'])
  assert.equal(historyFor(history,16,true,6).at(-1).content,'片段 6')
})

test('automatic compression is opt-in, leaves the selected tail and never splits a message',()=>{
  const blank=storyOf({})
  assert.equal(compressionRange(blank,messages,{...prefs,autoMemory:false}),null)
  assert.equal(compressionRange(blank,messages.slice(1),prefs),null)
  assert.deepEqual(compressionRange(blank,messages,prefs),[0,16])
  assert.deepEqual(compressionRange(story,messages,prefs,true),[8,23])
  const long=messages.map(m=>({...m,content:'甲'.repeat(10000)}))
  assert.deepEqual(compressionRange(blank,long,prefs),[0,3])
})

test('summary updates use the chosen model, exclude later relations, preserve locks and raw text',async t=>{
  const before=structuredClone({story,messages})
  const requests=textTask(t,{summary:'新摘要',facts:['带上伞','钟楼钥匙','钟楼钥匙'],relations:[
    {pair:'甲乙',state:'敌人',affinity:0},{pair:'丙丁',state:'朋友',affinity:99},
    {pair:'甲丙',state:'相识',affinity:123}]})
  const result=await compress(story,[8,16],messages,role,prefs)
  assert.equal(requests[0].provider,'archive')
  assert.equal(requests[0].task,'memory')
  assert.match(requests[0].source,/片段 9/)
  assert.doesNotMatch(requests[0].source,/片段 17|丙丁|谜底/)
  assert.equal(result.through,16)
  assert.equal(result.notes.length,3)
  assert.equal(result.notes[2].at,16)
  assert.equal(result.relations[0].state,'朋友')
  assert.equal(result.relations[1].state,'仇敌')
  assert.equal(result.relations[2].affinity,100)
  assert.deepEqual({story,messages},before)
})

test('invalid summary does not advance the archive cursor',async t=>{
  textTask(t,'没有返回 JSON')
  await assert.rejects(compress(story,[8,16],messages,role,prefs),/格式/)
  assert.equal(story.through,8)
})

test('vector search includes relevant old facts, skips locks and falls back locally on failure',async t=>{
  const recent=Array.from({length:80},(_,i)=>({text:`常规记录${i}`,at:i+1}))
  const notes=[{text:'咖啡馆暗号',at:0},...recent,{text:'长期约定',locked:true,at:0}]
  const input=[{content:'咖啡馆'}]
  let payload,warning
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    payload=JSON.parse(opts.body)
    return Response.json({error:'unavailable'},{status:502})
  })
  const signal=new AbortController().signal
  const local=await recall({...story,notes},input,{},signal)
  assert.equal(payload,undefined)
  const fallback=await recall({...story,notes},input,{vectorProvider:'search'},signal,s=>warning=s)
  assert.equal(payload.inputs.length,65)
  assert(!payload.inputs.includes('长期约定'))
  assert(payload.inputs.includes('咖啡馆暗号'))
  assert.match(warning,/关键词/)
  assert.match(fallback,/长期约定.*咖啡馆暗号/)
  assert.equal(fallback,local)
})

test('director only selects present roles once and limits a smart turn to two speakers',async t=>{
  const members=roster.slice(0,3)
  const requests=textTask(t,{speakers:['未在场',role.name,role.name,members[1].name,members[2].name]})
  const selected=await direct({name:'测试群',members},messages,'电台',prefs)
  assert.deepEqual(selected,members.slice(0,2))
  assert.equal(requests[0].task,'director')
  assert(!requests[0].source.includes(members[1].persona))
})

test('a scene prompt stops at the selected message and uses appearances, not full personas',()=>{
  const formattedMessages = messages.map((m, i) => i === 6
    ? { ...m, content: '*她撑开黑伞。*\n片段 7\n〔其实不想让你淋雨。〕' }
    : m)
  const cast={name:'测试群',members:[{...role,appearance:'银色短发'},roster[1]]}
  const prompt=scenePrompt({messages:formattedMessages,story,group:{scene:'海边'}},cast,6,{artStyle:'水彩'})
  assert.match(prompt,/水彩/)
  assert.match(prompt,/银色短发/)
  assert.match(prompt,/海边/)
  assert.match(prompt,/她撑开黑伞。/)
  assert.match(prompt,/片段 7/)
  assert.doesNotMatch(prompt,/\*|〔|〕|其实不想让你淋雨/)
  assert.doesNotMatch(prompt,/片段 8|钟楼|谜底/)
  assert(!prompt.includes(role.persona))
  assert(changeOfScene([{content:'*他推开木门。*'}]))
  assert(!changeOfScene([{content:'〔明天再去推开那扇门〕'}]))
  assert(changeOfScene([{content:'次日清晨'}]))
  assert(!changeOfScene([{content:'早上好'}]))
})

test('a solo narrator is not presented as dialogue spoken by the character',()=>{
  const request=prepare({character:role,nickname:'小叶',context:'世界书：电台',messages:[
    {role:'assistant',content:'雾散了。',speaker:'旁白'},{role:'user',content:'我们出发吧。'}]}, {kind:'relay'})
  assert.match(request.messages[0].content,/世界书：电台/)
  assert.match(request.messages[1].content,/场景旁白.*雾散了/)
})
