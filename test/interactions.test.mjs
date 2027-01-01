import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeChanges, historyFor } from '../src/storage.js'
import { messageHits, previousAnswer, recipients, retarget, withAnswer } from '../src/interactions.js'

const members = [{id:'wen',name:'闻弦'}, {id:'xiao',name:'萧景衡'}, {id:'bai',name:'白知微'}]
const first = { id:'one', owner:'wenxian', messages:[{role:'assistant', content:'门外是什么？'}] }
const second = { id:'two', owner:'zhiwei', messages:[] }
const initial = { revision:1, favorites:['mio'], custom:[], threads:[first, second], nickname:'漫游者' }
const updated = { ...first, messages:[...first.messages,{role:'user', content:'门外分明是一条河。'}] }

test('a stale favorite edit preserves newly saved messages, new favorites and roles',()=>{
  const disk = { ...initial, revision:3, favorites:['lu','mio'], threads:[updated,second], custom:[{id:'new'}] }
  const result = mergeChanges(initial, {...initial, favorites:['ke']}, disk)
  assert.deepEqual(result,{...disk, favorites:['ke','lu']})
  assert.deepEqual(disk.favorites,['lu','mio'])
})

test('unrelated edits merge without rolling back another thread or resurrecting a deletion',()=>{
  const renamed = {...second, title:'雪夜'}
  const action = {...initial, threads:[renamed,first]}
  const disk = {...initial, revision:2, threads:[updated,second]}
  assert.deepEqual(mergeChanges(initial,action,disk).threads,[renamed,updated])
  assert.deepEqual(mergeChanges(initial,action,{...disk, threads:[second]}).threads,[renamed])
})

test('conflicting edits and deletes fail closed; replaying an identical change is safe',()=>{
  const disk = {...initial, threads:[updated,second]}
  const conflict = {cause:'conflict'}
  assert.throws(()=>mergeChanges(initial,{...initial,threads:[second]},disk),conflict)
  assert.throws(()=>mergeChanges(initial,{...initial,threads:[{...first,title:'旧标题'},second]},disk),conflict)
  assert.deepEqual(mergeChanges(initial,structuredClone(disk),disk),disk)
  assert.throws(()=>mergeChanges(initial,{...initial,nickname:'小雪'},{...disk,nickname:'小雨'}),conflict)
})

test('a concurrent custom role deletion cannot orphan a new chat or group',()=>{
  const before = {...initial, custom:[{id:'mine'}]}
  for (const thread of [{id:'chat',owner:'mine'}, {id:'group',group:{ids:['mine','mio']}}]) {
    const withChat = {...before,threads:[thread,...before.threads]}
    assert.throws(()=>mergeChanges(before,initial,withChat),{cause:'conflict'})
    assert.throws(()=>mergeChanges(before,withChat,initial),{cause:'conflict'})
  }
})

test('send and continue preview separate queues, including director and explicit overrides',()=>{
  const send = recipients(members,'@闻弦 让我看看绳结','',false)
  const next = recipients(members,'','',false)
  assert.equal(send.label,'闻弦 · 1 次')
  assert.deepEqual(send.queue,[members[0]])
  assert.equal(next.label,'全员 · 3 次')
  assert.deepEqual(next.queue,members)
  assert.equal(recipients(members,'','',true).choose,true)
  assert.equal(recipients(members,'@白知微','',true).choose,false)
  assert.deepEqual(recipients(members,'钥匙在你那儿吗？','bai',false).queue,[members[2]])
})

test('conflict and missing selection cannot silently call any speaker',()=>{
  const mismatch = recipients(members,'@闻弦 你好','bai',false)
  const missing = recipients(members,'你好','gone',true)
  assert.ok(mismatch.conflict && missing.missing)
  assert.deepEqual(mismatch.queue,[])
  assert.deepEqual(missing.queue,[])
  assert.equal(missing.choose,false)
})

test('a text mention saved before the member left cannot become a full round',()=>{
  for (const text of ['@白知微 你好','@闻弦 @白知微 你好']) {
    const plan = recipients(members.slice(0,2),text,'',true)
    assert.equal(plan.unknown,'白知微')
    assert.deepEqual(plan.queue,[])
    assert.equal(plan.choose,false)
  }
  assert.equal(recipients(members,'name@example.test','',false).blocked,false)
})

test('explicit mention correction only replaces one recognized name and respects the text limit',()=>{
  const text = '地址 a@闻弦.example，问问@闻弦 绳结在哪？'
  const corrected = retarget(members,text,'bai')
  assert.equal(corrected,'地址 a@闻弦.example，问问@白知微 绳结在哪？')
  assert.deepEqual(recipients(members,corrected,'bai',false).queue,[members[2]])
  assert.equal(retarget(members,'@闻弦 @萧景衡','bai'),null)
  assert.equal(retarget(members,text,'bai',text.length),null)
})

test('regeneration cycles through bounded, flat versions without sending them to the model',()=>{
  const attribution = {author:'bai',speaker:'白知微'}
  let answer = withAnswer(null,'片段',attribution,true)
  const complete = withAnswer(answer,'完整',attribution)
  assert.equal(previousAnswer(complete).interrupted,true)
  assert.equal(previousAnswer(previousAnswer(complete)).content,'完整')
  for (let i=1;i<=8;i++) answer=withAnswer(answer,'版本'+i,attribution)
  assert.equal(answer.versions.length,5)
  assert.ok(answer.versions.every(v=>!v.versions))
  assert.deepEqual(historyFor([answer],16,true),[{role:'assistant',content:'版本8',speaker:'白知微',author:'bai'}])
})

test('history returns message positions, not the final line, using literal case-insensitive text',()=>{
  const messages = Array.from({length:61},(_,i)=>({content:i===7||i===49?'*Echo[1]*〔秘密线索〕':'其他'}))
  assert.deepEqual(messageHits(messages,' ECHO[1] '),[7,49])
  assert.deepEqual(messageHits(messages,'*'),[])
  assert.deepEqual(messageHits(messages,'〔'),[])
  assert.deepEqual(messageHits(messages,'秘密线索'),[7,49])
  assert.deepEqual(messageHits(messages,'秘密线索',{includeThoughts:false}),[])
  assert.deepEqual(messageHits(messages,' '),[])
  assert.deepEqual(messageHits(messages,'未找到'),[])
})
