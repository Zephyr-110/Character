import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createEchoServer } from '../server.mjs'
import { setOwnerPassword, siteOrigin } from '../auth.mjs'

const assets = fileURLToPath(new URL('../public/', import.meta.url))
const credentials = () => ({ username: 'admin', password: randomBytes(24).toString('base64url') })

async function startInstance({ directory, publicOrigin, now }) {
  const server = await createEchoServer({ directory, assets, publicOrigin, now })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const origin = publicOrigin || `http://127.0.0.1:${port}`
  function send(path, { body, cookie, headers, method } = {}) {
    const post = body !== undefined
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1',
        port,
        path,
        method: method || (post ? 'POST' : 'GET'),
        headers: {
          ...(publicOrigin ? { host: new URL(publicOrigin).host, 'x-forwarded-proto': 'https' } : {}),
          ...(cookie ? { cookie } : {}),
          ...(post ? { origin, 'content-type': 'application/json' } : {}),
          ...headers,
        },
      }, res => {
        let text = ''
        res.setEncoding('utf8').on('data', chunk => { text += chunk }).on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          text,
          json: () => JSON.parse(text),
          cookie: res.headers['set-cookie']?.[0].split(';')[0],
        }))
      })
      req.on('error', reject)
      req.end(post ? JSON.stringify(body) : undefined)
    })
  }
  async function close() {
    server.close()
    await once(server, 'close')
  }
  return { server, port, origin, send, close }
}

async function fixture(t, publicOrigin) {
  const directory = await mkdtemp(join(tmpdir(), 'echo-auth-'))
  let time = Date.now()
  let current = await startInstance({ directory, publicOrigin, now: () => time })
  t.after(async () => {
    await current.close().catch(() => {})
    await rm(directory, { recursive: true, force: true })
  })
  return {
    send: (...args) => current.send(...args),
    directory,
    advance: ms => { time += ms },
    restart: async () => {
      await current.close()
      current = await startInstance({ directory, publicOrigin, now: () => time })
    },
  }
}

test('uninitialized site is locked: only the sign-in shell is public; no online setup', async t => {
  const { send, directory } = await fixture(t)
  assert.match((await send('/')).text, /Echo · 角色聊天/)
  assert.equal((await send('/', { method: 'HEAD' })).text, '')
  assert.equal((await send('/owner.css')).status, 200)
  assert.equal((await send('/owner.js')).status, 200)
  for (const mod of ['/login/auth.js', '/login/gallery.js', '/login/motion.js', '/login/validation.js']) {
    assert.equal((await send(mod)).status, 200, mod)
  }
  for (const bad of ['/login/../owner.json', '/login/missing.js', '/login/auth.mjs']) {
    assert.notEqual((await send(bad)).status, 200, bad)
  }
  assert.equal((await send('/login-art/mio.webp')).status, 200)
  for (const path of ['/login-art/../portraits/mio.webp', '/login-art/missing.webp', '/login-art/mio.png']) {
    assert.notEqual((await send(path)).status, 200, path)
  }
  assert.equal((await send('/api/session')).json().configured, false)
  assert.equal((await send('/api/login', { body: credentials() })).status, 503)
  assert.equal((await send('/api/register', { body: { code: 'ECHO-AAAA-BBBB-CCCC', username: 'alice', password: 'password123' } })).status, 503)
  for (const path of ['/api/reset', '/api/chat', '/api/image', '/api/vectors', '/api/models', '/api/models/test', '/api/models/discover', '/api/admin/invites', '/api/admin/users']) {
    assert.equal((await send(path, { body: {} })).status, 401, path)
  }
  for (const path of ['/api/models', '/assets/app.js', '/portraits/mio.webp', '/.echo-local/owner.json']) {
    assert.equal((await send(path)).status, 401, path)
  }
  await assert.rejects(setOwnerPassword(directory, 'short'), /15/)
  await writeFile(join(directory, 'owner.json'), 'not valid')
  assert.equal((await send('/api/login', { body: credentials() })).status, 503)
  assert.equal((await send('/api/models')).status, 401)
})

test('interactive setup is exclusive, password is hashed, and session ends on logout, expiry or reset', async t => {
  const { send, directory, advance } = await fixture(t)
  const body = credentials()
  await setOwnerPassword(directory, body.password)
  await assert.rejects(setOwnerPassword(directory, body.password), { code: 'EEXIST' })
  assert.ok(!(await readFile(join(directory, 'owner.json'), 'utf8')).includes(body.password))
  const login = () => send('/api/login', { body })
  assert.equal((await send('/api/login', { body: credentials() })).status, 401)
  const first = await login()
  assert.equal(first.status, 200)
  assert.match(first.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Max-Age=43200/)
  const cookie = first.cookie
  assert.equal((await send('/api/models', { cookie })).text, '[]')
  assert.equal((await send('/.echo-local/owner.json', { cookie })).status, 404)
  assert.equal((await send('/api/models', { cookie: cookie + 'x' })).status, 401)
  assert.equal((await send('/api/logout', { cookie, body: {} })).status, 200)
  assert.equal((await send('/api/models', { cookie })).status, 401)
  const second = await login()
  assert.notEqual(second.cookie, cookie)
  advance(12 * 60 * 60 * 1000)
  assert.equal((await send('/api/models', { cookie: second.cookie })).status, 401)
  const third = await login()
  const replacement = credentials()
  await setOwnerPassword(directory, replacement.password, true)
  assert.equal((await send('/api/models', { cookie: third.cookie })).status, 401)
  assert.equal((await login()).status, 401)
  assert.equal((await send('/api/login', { body: replacement })).status, 200)
})

test('login is throttled per IP without locking out other IPs and recovers after window', async t => {
  const origin = 'https://echo.example.test'
  const { send, directory, advance } = await fixture(t, origin)
  const body = credentials()
  await setOwnerPassword(directory, body.password)
  for (let i = 0; i < 6; i++) {
    assert.equal((await send('/api/login', { body: {}, headers: { 'x-real-ip': '203.0.113.10' } })).status, 401)
  }
  const limited = await send('/api/login', { body, headers: { 'x-real-ip': '203.0.113.10' } })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers['retry-after'], '60')
  // A different IP (the real owner) is NOT locked out by the attacker IP.
  assert.equal((await send('/api/login', { body, headers: { 'x-real-ip': '198.51.100.7' } })).status, 200)
  advance(61000)
  assert.equal((await send('/api/login', { body, headers: { 'x-real-ip': '203.0.113.10' } })).status, 200)
})

test('public mode enforces HTTPS origin, handles multi-proxy proto, issues Secure cookies and blocks cross-origin writes', async t => {
  const origin = 'https://echo.example.test'
  for (const bad of ['http://echo.example.test', origin + '/nested', 'https://user@example.test']) assert.throws(() => siteOrigin(bad))
  await assert.rejects(createEchoServer({ dev: true, publicOrigin: origin }), /开发服务器/)
  const { send, directory } = await fixture(t, origin)
  const body = credentials()
  await setOwnerPassword(directory, body.password)
  for (const headers of [{ host: '127.0.0.1:4317' }, { origin: 'https://other.example.test' }, { origin: '' }, { 'x-forwarded-proto': 'http' }, { 'content-type': 'text/plain' }]) {
    assert.equal((await send('/api/login', { body, headers })).status, 403)
  }
  // Multi-proxy X-Forwarded-Proto header is accepted when client edge protocol is https.
  const response = await send('/api/login', { body, headers: { 'x-forwarded-proto': 'https, https' } })
  assert.equal(response.status, 200)
  assert.match(response.headers['set-cookie'][0], /^__Host-echo=.*; Path=\/; HttpOnly; SameSite=Strict; .*; Secure$/)
  const cookie = response.cookie
  for (const path of ['/api/chat', '/api/image', '/api/vectors', '/api/models', '/api/logout', '/api/admin/invites']) {
    assert.equal((await send(path, { body: {}, cookie, headers: { origin: 'https://other.example.test' } })).status, 403, path)
  }
  assert.equal((await send('/api/models', { cookie })).status, 200)
  const session = await send('/api/session', { cookie })
  const payload = session.json()
  assert.equal(payload.authenticated, true)
  assert.equal(payload.user.role, 'owner')
  assert.equal(payload.user.username, 'admin')
  assert.ok(!session.text.includes(cookie.split('=')[1]))
})

test('owner-only non-viral invite registration, revocation, expiry and member admin controls', async t => {
  const { send, directory, advance } = await fixture(t)
  const ownerCreds = credentials()
  await setOwnerPassword(directory, ownerCreds.password)
  const ownerLogin = await send('/api/login', { body: ownerCreds })
  const ownerCookie = ownerLogin.cookie

  // Owner creates a single-use invite (expires in 24h) and a second invite to revoke.
  const inv1Res = await send('/api/admin/invites', { cookie: ownerCookie, body: { note: '好友小王', expiresInHours: 24, maxUses: 1 } })
  assert.equal(inv1Res.status, 200)
  const { code: code1, invite: inv1 } = inv1Res.json()
  assert.match(code1, /^ECHO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
  // Invite code plaintext is never saved on disk.
  const storedInvites = await readFile(join(directory, 'invites.json'), 'utf8')
  assert.ok(!storedInvites.includes(code1))

  const inv2Res = await send('/api/admin/invites', { cookie: ownerCookie, body: { note: '撤销测试', expiresInHours: 24, maxUses: 1 } })
  const { code: code2, invite: inv2 } = inv2Res.json()
  assert.equal((await send('/api/admin/invites/revoke', { cookie: ownerCookie, body: { id: inv2.id } })).status, 200)
  assert.equal((await send('/api/register', { body: { code: code2, username: 'bob', password: 'memberpass1' } })).status, 400)

  // Reserved username or short password rejected without consuming invite.
  assert.equal((await send('/api/register', { body: { code: code1, username: 'admin', password: 'memberpass1' } })).status, 400)
  assert.equal((await send('/api/register', { body: { code: code1, username: 'alice', password: 'short' } })).status, 400)

  // Valid invite registration succeeds and immediately sets member session cookie.
  const regRes = await send('/api/register', { body: { code: code1.toLowerCase(), username: 'alice', password: 'memberpass1', remember: true } })
  assert.equal(regRes.status, 200)
  assert.equal(regRes.json().user.role, 'member')
  assert.equal(regRes.json().user.username, 'alice')
  const aliceCookie = regRes.cookie
  assert.match(regRes.headers['set-cookie'][0], /Max-Age=1209600/)

  // Single-use invite cannot be reused.
  assert.equal((await send('/api/register', { body: { code: code1, username: 'charlie', password: 'memberpass2' } })).status, 400)

  // Non-viral enforcement: member is forbidden from ALL /api/admin/* endpoints.
  for (const [path, body] of [
    ['/api/admin/invites', undefined],
    ['/api/admin/invites', { note: 'sneaky' }],
    ['/api/admin/invites/revoke', { id: inv1.id }],
    ['/api/admin/users', undefined],
    ['/api/admin/users/status', { userId: regRes.json().user.id, status: 'disabled' }],
    ['/api/admin/users/reset-password', { userId: regRes.json().user.id }],
  ]) {
    assert.equal((await send(path, { cookie: aliceCookie, body })).status, 403, path)
  }

  // Expired invite cannot be used.
  const inv3Res = await send('/api/admin/invites', { cookie: ownerCookie, body: { note: '过期测试', expiresInHours: 1, maxUses: 1 } })
  const code3 = inv3Res.json().code
  advance(2 * 3600 * 1000)
  assert.equal((await send('/api/register', { body: { code: code3, username: 'dave', password: 'memberpass3' } })).status, 400)

  // Owner lists users and disables alice -> active session immediately revoked & login blocked with 403.
  const usersList = (await send('/api/admin/users', { cookie: ownerCookie })).json()
  assert.equal(usersList.length, 1)
  assert.equal(usersList[0].username, 'alice')
  assert.equal(usersList[0].inviteNote, '好友小王')
  assert.equal((await send('/api/admin/users/status', { cookie: ownerCookie, body: { userId: usersList[0].id, status: 'disabled' } })).status, 200)
  assert.equal((await send('/api/models', { cookie: aliceCookie })).status, 401)
  assert.equal((await send('/api/login', { body: { username: 'alice', password: 'memberpass1' } })).status, 403)

  // Re-enable alice and reset her password.
  assert.equal((await send('/api/admin/users/status', { cookie: ownerCookie, body: { userId: usersList[0].id, status: 'active' } })).status, 200)
  const relogin = await send('/api/login', { body: { username: 'alice', password: 'memberpass1' } })
  assert.equal(relogin.status, 200)
  const resetRes = await send('/api/admin/users/reset-password', { cookie: ownerCookie, body: { userId: usersList[0].id } })
  assert.equal(resetRes.status, 200)
  const tempPwd = resetRes.json().temporaryPassword
  assert.ok(tempPwd && tempPwd.length >= 12)
  assert.equal((await send('/api/models', { cookie: relogin.cookie })).status, 401)
  assert.equal((await send('/api/login', { body: { username: 'alice', password: 'memberpass1' } })).status, 401)
  assert.equal((await send('/api/login', { body: { username: 'alice', password: tempPwd } })).status, 200)
})

test('model API keys are isolated per user and members cannot add local/private relay URLs', async t => {
  const { send, directory } = await fixture(t)
  const ownerCreds = credentials()
  await setOwnerPassword(directory, ownerCreds.password)
  const ownerCookie = (await send('/api/login', { body: ownerCreds })).cookie

  // Owner can add both official and local loopback relay models.
  assert.equal((await send('/api/models', {
    cookie: ownerCookie,
    body: { kind: 'relay', purpose: 'text', base: 'http://127.0.0.1:11434/v1', model: 'llama3', key: 'sk-owner-local-key', name: '本机模型' },
  })).status, 200)

  const { code } = (await send('/api/admin/invites', { cookie: ownerCookie, body: { maxUses: 2 } })).json()
  const aliceCookie = (await send('/api/register', { body: { code, username: 'alice', password: 'alicepassword' } })).cookie
  const bobCookie = (await send('/api/register', { body: { code, username: 'bob', password: 'bobpassword1' } })).cookie

  // Alice cannot see owner's models.
  assert.deepEqual((await send('/api/models', { cookie: aliceCookie })).json(), [])

  // Alice cannot configure loopback or private/internal relay URLs (SSRF defense).
  for (const badBase of ['http://127.0.0.1:11434/v1', 'https://localhost:8443/v1', 'https://192.168.1.2/v1', 'https://169.254.169.254/v1', 'https://[::1]/v1']) {
    const rejected = await send('/api/models', {
      cookie: aliceCookie,
      body: { kind: 'relay', purpose: 'text', base: badBase, model: 'test', key: 'sk-member-key-12345' },
    })
    assert.equal(rejected.status, 400, badBase)
  }

  // Alice saves her own official model; bob and owner cannot see it.
  const aliceSave = await send('/api/models', {
    cookie: aliceCookie,
    body: { kind: 'qwen', purpose: 'text', model: 'qwen-plus', key: 'sk-alice-only-key', name: 'Alice千问' },
  })
  assert.equal(aliceSave.status, 200)
  assert.equal((await send('/api/models', { cookie: aliceCookie })).json().length, 1)
  assert.deepEqual((await send('/api/models', { cookie: bobCookie })).json(), [])
  const ownerModels = (await send('/api/models', { cookie: ownerCookie })).json()
  assert.equal(ownerModels.length, 1)
  assert.equal(ownerModels[0].name, '本机模型')
})

test('sessions persist across server restarts and support self-service password change and device revocation', async t => {
  const { send, directory, restart } = await fixture(t)
  const ownerCreds = credentials()
  await setOwnerPassword(directory, ownerCreds.password)
  const first = await send('/api/login', { body: { ...ownerCreds, remember: true }, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0' } })
  const second = await send('/api/login', { body: ownerCreds, headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Safari/605.1' } })
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)

  // Persisted sessions survive server restart on the same port/directory (note: local cookie name includes port, so test public mode or verify sessions.json).
  const sessionsRaw = await readFile(join(directory, 'sessions.json'), 'utf8')
  assert.ok(!sessionsRaw.includes(first.cookie.split('=')[1]))
  assert.ok(JSON.parse(sessionsRaw).sessions.length >= 2)

  // List sessions and revoke other devices.
  const list = (await send('/api/account/sessions', { cookie: first.cookie })).json()
  assert.equal(list.length, 2)
  assert.equal(list.filter(s => s.current).length, 1)
  assert.equal((await send('/api/account/sessions/revoke', { cookie: first.cookie, body: { allOthers: true } })).status, 200)
  assert.equal((await send('/api/models', { cookie: second.cookie })).status, 401)
  assert.equal((await send('/api/models', { cookie: first.cookie })).status, 200)

  // Self-service password change keeps current browser logged in with a rotated cookie and invalidates old password.
  const nextPwd = randomBytes(24).toString('base64url')
  const changeRes = await send('/api/account/password', {
    cookie: first.cookie,
    body: { currentPassword: ownerCreds.password, newPassword: nextPwd },
  })
  assert.equal(changeRes.status, 200)
  assert.ok(changeRes.cookie && changeRes.cookie !== first.cookie)
  assert.equal((await send('/api/models', { cookie: changeRes.cookie })).status, 200)
  assert.equal((await send('/api/models', { cookie: first.cookie })).status, 401)
  assert.equal((await send('/api/login', { body: ownerCreds })).status, 401)

  // Verify persistence across actual server restart under publicOrigin (stable __Host-echo cookie name).
  await restart()
  const stable = await fixture(t, 'https://persist.example.test')
  await setOwnerPassword(stable.directory, nextPwd)
  const persisted = await stable.send('/api/login', { body: { username: 'admin', password: nextPwd, remember: true } })
  assert.equal(persisted.status, 200)
  await stable.restart()
  assert.equal((await stable.send('/api/models', { cookie: persisted.cookie })).status, 200)
})
