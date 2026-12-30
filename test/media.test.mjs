import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { connection, publicModels, relayBase } from '../connections.mjs'
import { draw, vectors } from '../media.mjs'
import { reply } from '../chat.mjs'
import { updateAlbum } from '../src/storage.js'

const relay={kind:'relay',key:'local-only-test',base:'https://proxy.example/v1',model:'custom'}
const art=connection({...relay,purpose:'image'})
const search=connection({...relay,purpose:'vector'})
const input={prompt:'雨中的旧电台',size:'1536x1024'}
const portrait=await readFile(new URL('../public/portraits/mio.webp',import.meta.url))
const raw=portrait.toString('base64')
const picture=()=>Response.json({data:[{b64_json:raw}]})

test('album updates keep chronological order and allow multiple illustrations per turn', () => {
  const first = Object.freeze({id:'a', thread:'mine', at:3, time:10})
  const second = Object.freeze({id:'b', thread:'mine', at:3, time:11})
  const before = Object.freeze([first])
  const both = updateAlbum(before, second)
  assert.deepEqual(both, [first, second])
  const favorite = {...first, star:true}
  const changed = updateAlbum(both, favorite)
  assert.deepEqual(changed, [favorite, second])
  assert.deepEqual(both, [first, second])
  assert.deepEqual(updateAlbum(changed, favorite, true), [second])
})

test('image and vector configurations are purpose-specific; public profiles do not expose keys', async()=>{
  for(const path of ['chat/completions','images/generations','images/edits','embeddings']) {
    assert.equal(relayBase(`${relay.base}/${path}/`),relay.base)
  }
  const list=publicModels([art,search])
  assert.deepEqual(list.map(m=>m.purpose),['image','vector'])
  assert(!JSON.stringify(list).includes(relay.key))
  assert.throws(()=>connection({...relay,kind:'qwen',purpose:'image'}))
  await assert.rejects(draw(input,search),/绘图/)
  await assert.rejects(vectors({inputs:['query']},art),/向量/)
  await assert.rejects(Array.fromAsync(reply({},art)),/文本/)
})

test('drawing without references sends only a description and generation parameters',async()=>{
  const result=await draw(input,art,undefined,async(url,req)=>{
    assert.equal(url,relay.base+'/images/generations')
    assert.equal(req.redirect,'error')
    assert.equal(req.headers.Authorization,`Bearer ${relay.key}`)
    assert.deepEqual(JSON.parse(req.body),{...input,model:relay.model,n:1})
    return picture()
  })
  assert(result.image.startsWith('data:image/webp;base64,'))
})

test('selected references go to edits as ordered image files; malformed images are rejected',async()=>{
  await draw({...input,refs:[raw,raw]},art,undefined,async(url,req)=>{
    assert.equal(url,relay.base+'/images/edits')
    assert.equal(req.body.get('prompt'),input.prompt)
    const files=req.body.getAll('image[]')
    assert.equal(files.length,2)
    assert.equal(files[0].type,'image/webp')
    assert.deepEqual(Buffer.from(await files[0].arrayBuffer()),portrait)
    return picture()
  })
  await assert.rejects(draw({...input,refs:['invalid']},art),/图片格式/)
  await assert.rejects(draw({...input,refs:Array(7).fill(raw)},art),/参考图/)
  await assert.rejects(draw(input,art,undefined,async()=>Response.json({data:[{url:'https://example.com/'}]})),/b64_json/)
})

test('embedding results are aligned by index before cosine scoring, duplicate indices are rejected',async()=>{
  const inputs=['问题','反向','正交','同向']
  const rows=[[1,0],[-2,0],[0,1],[3,0]].map((embedding,index)=>({index,embedding})).reverse()
  const result=await vectors({inputs},search,undefined,async(url,req)=>{
    assert.equal(url,relay.base+'/embeddings')
    assert.deepEqual(JSON.parse(req.body).input,inputs)
    return Response.json({data:rows})
  })
  assert.deepEqual(result.scores,[-1,0,1])
  rows[0].index=1
  await assert.rejects(vectors({inputs},search,undefined,async()=>Response.json({data:rows})),/有效向量/)
})
