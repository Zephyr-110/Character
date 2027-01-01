import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverModels, openConnections, openUserConnections, testConnection } from '../connections.mjs'
import { normalizeRelay, relayEndpoint, sanitizeApiKey } from '../relay.mjs'

test('model profiles use portable authenticated encryption and reload on the same host', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'echo-profiles-'))
  t.after(() => rm(directory, { recursive:true, force:true }))
  const key = 'sk-test-portable-profile-1234567890'
  const first = await openConnections(directory)
  const saved = await first.change({ kind:'qwen', purpose:'text', model:'qwen-plus', name:'测试配置', key })
  assert.equal(saved.models.length, 1)
  const encrypted = await readFile(join(directory, 'profiles.bin'))
  assert.match(encrypted.toString('utf8'), /^EchoProfiles\/2\n/)
  assert.ok(!encrypted.toString('utf8').includes(key))
  assert.equal((await stat(join(directory, 'profiles.key'))).size, 32)

  const second = await openConnections(directory)
  assert.equal(second.all()[0].key, key)
  assert.equal(second.all()[0].name, '测试配置')
})

test('missing portable profile key locks existing model profiles instead of overwriting them', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'echo-profiles-'))
  t.after(() => rm(directory, { recursive:true, force:true }))
  const first = await openConnections(directory)
  await first.change({ kind:'qwen', purpose:'text', model:'qwen-plus', name:'保留', key:'sk-test-profile-key-loss-123456' })
  await rm(join(directory, 'profiles.key'))
  const locked = await openConnections(directory)
  await assert.rejects(locked.change({ kind:'qwen', purpose:'text', model:'qwen-plus', name:'覆盖', key:'sk-test-new-key-123456' }), error =>
    error.status === 409 && /profiles\.key/.test(error.message))
  assert.equal((await openConnections(directory)).all().length, 0)
})

test('per-user connection stores are cryptographically isolated with AAD binding and member SSRF restrictions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'echo-user-profiles-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const manager = await openUserConnections(directory)
  const owner = await manager.forUser({ userId: 'owner', role: 'owner' })
  const alice = await manager.forUser({ userId: 'u_0123456789abcdef', role: 'member' })
  const bob = await manager.forUser({ userId: 'u_fedcba9876543210', role: 'member' })

  await owner.change({ kind: 'relay', purpose: 'text', base: 'http://127.0.0.1:11434/v1', model: 'local', name: '站主本机', key: 'sk-owner-secret-key' })
  await alice.change({ kind: 'qwen', purpose: 'text', model: 'qwen-plus', name: 'Alice模型', key: 'sk-alice-secret-key' })
  await assert.rejects(
    bob.change({ kind: 'relay', purpose: 'text', base: 'http://127.0.0.1:11434/v1', model: 'local', key: 'sk-bob-secret-key' }),
    /公网/
  )

  assert.equal(owner.all().length, 1)
  assert.equal(alice.all().length, 1)
  assert.equal(bob.all().length, 0)

  // Swapping Alice's ciphertext file into Bob's slot must fail decryption (HKDF + AAD mismatch).
  await copyFile(join(directory, 'profiles', 'u_0123456789abcdef.bin'), join(directory, 'profiles', 'u_fedcba9876543210.bin'))
  const fresh = await openUserConnections(directory)
  const reloadedBob = await fresh.forUser({ userId: 'u_fedcba9876543210', role: 'member' })
  assert.equal(reloadedBob.all().length, 0)
  await assert.rejects(reloadedBob.change({ kind: 'qwen', purpose: 'text', model: 'qwen-plus', key: 'sk-overwrite-attempt' }), { status: 409 })
})

test('sanitizeApiKey cleans Bearer prefix, quotes and whitespace; relayEndpoint matches purpose', () => {
  assert.deepEqual(sanitizeApiKey('sk-abc123'), { value: 'sk-abc123', changed: false })
  assert.deepEqual(sanitizeApiKey('  Bearer sk-abc123\n'), { value: 'sk-abc123', changed: true })
  assert.deepEqual(sanitizeApiKey('Authorization: Bearer "sk-abc123"'), { value: 'sk-abc123', changed: true })
  assert.deepEqual(sanitizeApiKey('"sk-abc123"'), { value: 'sk-abc123', changed: true })
  assert.equal(normalizeRelay('https://proxy.example/v1/models'), 'https://proxy.example/v1')
  assert.equal(relayEndpoint('https://proxy.example/v1', 'text'), 'https://proxy.example/v1/chat/completions')
  assert.equal(relayEndpoint('https://proxy.example/v1', 'image'), 'https://proxy.example/v1/images/generations')
  assert.equal(relayEndpoint('https://proxy.example/v1', 'vector'), 'https://proxy.example/v1/embeddings')
})

test('testConnection and discoverModels support saved keys, clean diagnostics, and member SSRF rules', async () => {
  const saved = [{
    id: 'cfg-1', kind: 'relay', managed: true, purpose: 'text',
    name: '中转', model: 'gpt-4o-mini', base: 'https://proxy.example/v1',
    url: 'https://proxy.example/v1/chat/completions', key: 'sk-saved-secret-key',
  }]
  const seen = []
  const fakeFetch = async (url, init) => {
    seen.push({ url, method: init.method, auth: init.headers.Authorization })
    if (url.endsWith('/models')) {
      return Response.json({ data: [{ id: 'models/gemini-2.5-flash' }, { id: 'gpt-4o-mini' }, { id: 'gpt-4o-mini' }] })
    }
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }

  const ok = await testConnection({ id: 'cfg-1', kind: 'relay', purpose: 'text', base: 'https://proxy.example/v1', model: 'gpt-4o-mini', key: '' }, saved, { request: fakeFetch })
  assert.equal(ok.ok, true)
  assert.ok(ok.latencyMs >= 1)
  assert.equal(seen[0].auth, 'Bearer sk-saved-secret-key')

  const imgOk = await testConnection({ kind: 'relay', purpose: 'image', base: 'https://proxy.example/v1', model: 'gpt-image-1', key: 'sk-img-key' }, [], { request: fakeFetch })
  assert.equal(imgOk.ok, true)
  assert.equal(seen[1].method, 'GET')
  assert.ok(seen[1].url.endsWith('/models'))

  const found = await discoverModels({ id: 'cfg-1', kind: 'relay', purpose: 'text', base: 'https://proxy.example/v1', key: '' }, saved, { request: fakeFetch })
  assert.deepEqual(found.models, ['gemini-2.5-flash', 'gpt-4o-mini'])

  await assert.rejects(
    testConnection({ kind: 'qwen', purpose: 'text', model: 'qwen-plus', key: 'sk-bad-key' }, [], {
      request: async () => new Response('invalid api key sk-bad-key', { status: 401 }),
    }),
    err => err.status === 502 && err.message.includes('401') && !err.message.includes('sk-bad-key'),
  )

  await assert.rejects(
    discoverModels({ kind: 'relay', purpose: 'text', base: 'http://127.0.0.1:11434/v1', key: 'sk-local' }, [], { allowLocal: false, request: fakeFetch }),
    /公网/,
  )
})
