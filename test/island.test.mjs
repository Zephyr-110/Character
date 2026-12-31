import test from 'node:test'
import assert from 'node:assert/strict'
import { roster } from '../src/characters.js'
import { act, islandCharacter, islandThread, letters, newIsland, posted, residents, shown } from '../src/island.js'
import { historyFor, mergeChanges } from '../src/storage.js'
import { recall, storyOf } from '../src/story.js'
import { prepare } from '../chat.mjs'

const [xia,yan,mo]=residents
const take=(s,r)=>act(s,{type:'take',from:r.id})
const show=(s,a,b)=>act(s,{type:'show',from:a.id,to:b.id})
const post=(s,r)=>act(s,{type:'post',from:r.id})

// Exercise the same bounded history + per-resident story projection used on send.
async function prompt(save,r) {
  const thread=islandThread(save,r)
  const messages=thread.messages.concat({role:'user',content:'说说今晚吧。'})
  const context=await recall(storyOf(thread),messages,{})
  return JSON.stringify(prepare({character:islandCharacter(r),nickname:'信使',
    messages:historyFor(messages,8),context},{kind:'relay',model:'test'}).messages)
}

test('residents stay outside the normal roster; a visit or a reset creates no ordinary thread',()=>{
  const initial=newIsland(), restart=newIsland()
  for(const r of residents){
    assert.ok(!roster.some(c=>c.name===r.name || c.id===r.id))
    assert.notEqual(islandThread(initial,r).id,islandThread(restart,r).id)
    assert.equal(islandThread(initial,r).messages[0].content,r.greeting)
  }
  assert.deepEqual(initial.chats,{})
  assert.deepEqual(initial.events,[])
})

test('a private note stays private; only the intended reader sees the shared letter, even after history rolls off',async()=>{
  const initial=newIsland()
  initial.chats[xia.id]=[...islandThread(initial,xia).messages,{role:'user',content:'暗号蓝莓汽水'}]
  const held=take(initial,xia)
  const before=await prompt(held,yan)
  assert.ok(!before.includes('鼓凳') && !before.includes('蓝莓汽水'))
  const shared=show(held,xia,yan)
  assert.ok(shown(shared,xia.id,yan.id))
  assert.ok(!shown(shared,xia.id,mo.id))
  assert.equal(await prompt(shared,mo),await prompt(initial,mo))
  assert.equal(await prompt(shared,xia),await prompt(held,xia))
  assert.ok((await prompt(shared,xia)).includes('蓝莓汽水'))
  assert.ok(!JSON.stringify(shared.events).includes('蓝莓汽水'))
  shared.chats[yan.id].push(...Array.from({length:16},(_,i)=>({role:i%2?'assistant':'user',content:'你好'})))
  const after=await prompt(JSON.parse(JSON.stringify(shared)),yan)
  assert.ok(after.includes(xia.letter) && !after.includes('蓝莓汽水'))
  const finale=post(take(shared,yan),yan)
  const publicView=await prompt(finale,mo)
  assert.ok(publicView.includes(yan.result) && publicView.includes(yan.echo))
  assert.ok(!publicView.includes(xia.letter) && !publicView.includes(yan.letter) && !publicView.includes('蓝莓汽水'))
})

test('all six handoffs and three endings are local, idempotent and specific to each resident',()=>{
  for(const a of residents){
    const blank=newIsland(), held=take(blank,a)
    assert.equal(post(blank,a),blank)
    assert.equal(take(held,a),held)
    assert.equal(show(held,a,a),held)
    assert.deepEqual(letters(held),[a])
    for(const b of residents.filter(r=>r!==a)){
      assert.equal(show(blank,a,b),blank)
      const shared=show(held,a,b)
      assert.equal(show(shared,a,b),shared)
      assert.ok(shared.chats[b.id].at(-1).content.includes(b.response[a.id]))
      const ending=post(shared,a)
      assert.equal(posted(ending),a)
      assert.equal(take(ending,b),ending)
      assert.equal(post(ending,a),ending)
      const scenes=residents.map(r=>ending.chats[r.id].at(-1).content)
      assert.equal(new Set(scenes).size,3)
      assert.ok(!scenes.join('').includes('undefined'))
      assert.ok(ending.chats[b.id].at(-1).content.includes(b.afterReading[a.id]))
      assert.ok(!post(held,a).chats[b.id].at(-1).content.includes(b.afterReading[a.id]))
    }
  }
})

test('a world save never replaces other chats or favorites; conflicting island timelines are rejected',()=>{
  const before={custom:[],threads:[],favorites:[],worlds:{huideng:newIsland()}}
  const after={...before,worlds:{huideng:take(before.worlds.huideng,xia)}}
  const stored={...before,threads:[{id:'regular',owner:roster[0].id}],favorites:[roster[1].id]}
  assert.deepEqual(mergeChanges(before,after,stored),{...stored,worlds:after.worlds})
  assert.throws(()=>mergeChanges(before,after,{...stored,worlds:{huideng:newIsland()}}),e=>e.cause==='conflict')
})
