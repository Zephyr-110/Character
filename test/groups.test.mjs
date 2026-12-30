import test from 'node:test'
import assert from 'node:assert/strict'
import { connection, publicModels, relayBase } from '../connections.mjs'
import { groupQueue, historyFor, chatProfile, preview } from '../src/storage.js'
import { prepare, reply } from '../chat.mjs'
import { roster } from '../src/characters.js'
import { mentionAt, insertMention } from '../src/mentions.js'

const relay = connection({kind:'relay',key:'relay-test-only',model:'chat',base:'https://proxy.example/v1/'})
const actors = [roster[0],{id:'x',name:'叶',persona:'乐观'}, {id:'y',name:'叶子',persona:'爱喝茶'}]
const messages = [{role:'user',content:'请问几点了？'},{role:'assistant',content:'三点！',speaker:'叶'}]
const input = {character:actors[2], nickname:'访客', group:{name:'下午茶',members:actors.map(a=>a.name),scene:'咖啡店'},messages}

test('relay is separate from official keys; public fields are allowlisted',()=>{
  assert.equal(relay.url,'https://proxy.example/v1/chat/completions')
  assert.equal(relayBase(relay.url),relay.base)
  assert.equal(relayBase('http://127.0.0.1:4404'),'http://127.0.0.1:4404/v1')
  for(const bad of ['http://proxy.example','file:///x','https://user:pass@example.com','https://proxy.example?k=abc']) assert.throws(()=>relayBase(bad))
  const list = [connection({kind:'openai',key:'openai-only',base:relay.base})]
  assert.equal(list.length,1)
  assert.equal(list[0].url,'https://api.openai.com/v1/chat/completions')
  assert.ok(!JSON.stringify(publicModels([...list,relay])).includes('only'))
  assert.equal(connection({...relay,kind:'deepseek'}).url,'https://api.deepseek.com/chat/completions')
})

test('group order, explicit picks, multiple mentions and longest name matching',()=>{
  // Smart mode distinguishes the full queue from an explicit selection by identity.
  assert.equal(groupQueue(actors,'大家好'),actors)
  assert.equal(groupQueue(actors,'@未在场 大家好'),actors)
  assert.deepEqual(groupQueue(actors,'@叶子 你好'),[actors[2]])
  assert.deepEqual(groupQueue(actors,'@叶子 @叶 你们好'),actors.slice(1))
  assert.deepEqual(groupQueue(actors,'@叶子','x'),[actors[1]])
  assert.equal(historyFor(messages,1,true).length,1)
  assert.equal(historyFor(messages,1,false).length,2)
  assert.equal(preview({messages}),'叶：三点！')
  assert.equal(chatProfile({group:{ids:['x','unknown'],name:'组'}},actors).members.length,1)
})

test('completing a mention preserves the rest of the draft and addresses the right members', () => {
  const draft = '@星野澪 也请@ 看一眼'
  const menu = mentionAt(actors, draft, draft.lastIndexOf('@') + 1)
  assert.deepEqual(menu.matches, actors)
  const result = insertMention(draft, menu, '叶子')
  assert.equal(result.text.slice(0, result.caret), '@星野澪 也请@叶子 ')
  assert.equal(result.text.slice(result.caret), '看一眼')
  assert.deepEqual(groupQueue(actors, result.text), [actors[0], actors[2]])
  assert.deepEqual(mentionAt(actors, '问问 @星', 5).matches, [actors[0]])
})

test('mention suggestions ignore mail addresses, complete names, solo chats and overlong drafts', () => {
  for (const draft of ['name@', '@叶子', '@星野澪 ', '没有点名', '@不存在']) {
    assert.equal(mentionAt(actors, draft, draft.length), null)
  }
  assert.equal(mentionAt(undefined, '@', 1), null)
  assert.equal(mentionAt(actors, '@', 1, 2), null)
  assert.deepEqual(mentionAt(actors, '@', 1, 3).matches, [actors[1]])
})

test('the next speaker gets attributed shared history and only their own persona',()=>{
  const request = prepare(input,relay)
  assert.match(request.messages[0].content,/咖啡店/)
  assert.match(request.messages[0].content,/爱喝茶/)
  assert.ok(!JSON.stringify(request).includes('乐观'))
  assert.equal(JSON.parse(request.messages[1].content)[1].speaker,'叶')
  assert.throws(()=>prepare({...input,group:{...input.group,members:['叶']}},relay))
  assert.throws(()=>prepare({...input,group:undefined},relay))
})

test('compatible relay can answer with non-stream JSON without vendor-specific options',async()=>{
  const call = async (url,options) => {
    assert.equal(url,relay.url)
    assert.equal(options.headers.Authorization,`Bearer ${relay.key}`)
    assert.equal(options.redirect,'error')
    assert.deepEqual(Object.keys(JSON.parse(options.body)).sort(),['messages','model','stream'])
    return Response.json({choices:[{message:{content:'喝茶吧'}}]})
  }
  assert.deepEqual(await Array.fromAsync(reply(input,relay,undefined,call)),['喝茶吧'])
})
