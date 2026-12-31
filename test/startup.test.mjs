import test from 'node:test'
import assert from 'node:assert/strict'
import { probeService, selectService } from '../startup.mjs'

test('the same page title cannot make a legacy API look ready',async()=>{
  const response=version=>async url=>url.endsWith('/api/session')
    ? Response.json([],{headers:version?{'X-Echo-API':version}:{}})
    : new Response('<title>Echo · 角色聊天</title>')
  assert.equal(await probeService(4317,response(null)),'legacy')
  assert.equal(await probeService(4317,response('2')),'legacy')
  assert.equal(await probeService(4318,response('3')),'ready')
  assert.equal(await probeService(4318,async()=>new Response('Other app')),'occupied')
})

test('launcher prefers the original port, falls back to a compatible or free 4318',async()=>{
  for (const state of ['ready','free']) {
    assert.deepEqual(await selectService(4317,()=>state),{port:4317,running:state==='ready'})
    const probe=port=>port===4317?'legacy':state
    assert.deepEqual(await selectService(4317,probe),{port:4318,running:state==='ready'})
  }
})

test('never launch a different application or silently change a custom port',async()=>{
  await assert.rejects(selectService(4317,()=> 'occupied'),/已被占用/)
  await assert.rejects(selectService(4400,port=>port===4400?'legacy':'ready'),/4400/)
  await assert.rejects(selectService(NaN),/无效/)
})
