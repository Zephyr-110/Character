import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openConnections, openUserConnections } from '../connections.mjs'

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
