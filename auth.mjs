import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ChatError } from './connections.mjs'

const derive = promisify(scrypt)
const SHORT_LIFETIME = 12 * 60 * 60
const REMEMBER_IDLE_LIFETIME = 14 * 24 * 60 * 60
const REMEMBER_MAX_LIFETIME = 30 * 24 * 60 * 60
const OWNER_ID = 'owner'
const OWNER_USERNAME = 'admin'
const RESERVED_USERNAMES = new Set(['admin', 'owner', 'root', 'system', 'administrator', 'echo'])
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'

const validOwnerPassword = password =>
  typeof password === 'string' && password.trim().length >= 15 && password.length <= 256 && !/[\r\n\0]/.test(password)
const validMemberPassword = password =>
  typeof password === 'string' && password.trim().length >= 8 && password.length <= 128 && !/[\r\n\0]/.test(password)
const hashPassword = (password, salt) => derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
const sha256 = value => createHash('sha256').update(value).digest('hex')

let ownerRevision = 0
const ownerCache = new Map()

function cleanUsername(value) {
  if (typeof value !== 'string') throw new ChatError('请输入用户名。')
  const name = value.trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/.test(name)) {
    throw new ChatError('用户名需为 3–24 位字母、数字、下划线或短横线，且以字母或数字开头。')
  }
  if (RESERVED_USERNAMES.has(name.toLowerCase())) {
    throw new ChatError('该用户名为系统保留名称，请换一个。')
  }
  return name
}

function normalizeInviteCode(value) {
  if (typeof value !== 'string') return null
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (cleaned.length === 16 && cleaned.startsWith('ECHO')) return cleaned
  if (cleaned.length === 12) return 'ECHO' + cleaned
  return null
}

function generateInviteCode() {
  const bytes = randomBytes(12)
  let raw = ''
  for (let i = 0; i < 12; i++) raw += INVITE_ALPHABET[bytes[i] & 31]
  return `ECHO-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`
}

function generateTempPassword(length = 12) {
  const chars = []
  const limit = 256 - (256 % TEMP_PASSWORD_ALPHABET.length)
  while (chars.length < length) {
    const bytes = randomBytes(length * 2)
    for (const byte of bytes) {
      if (byte < limit && chars.length < length) {
        chars.push(TEMP_PASSWORD_ALPHABET[byte % TEMP_PASSWORD_ALPHABET.length])
      }
    }
  }
  return chars.join('')
}

function deviceLabel(req) {
  const ua = String(req.headers['user-agent'] || '')
  if (!ua) return '未知设备'
  const os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Android/i.test(ua) ? 'Android'
    : /Windows/i.test(ua) ? 'Windows'
    : /Macintosh|Mac OS X/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux'
    : '设备'
  const browser = /Edg\//i.test(ua) ? 'Edge'
    : /Chrome\//i.test(ua) && !/OPR\//i.test(ua) ? 'Chrome'
    : /Firefox\//i.test(ua) ? 'Firefox'
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua) ? 'Safari'
    : '浏览器'
  return `${os} · ${browser}`.slice(0, 48)
}

async function writeJsonAtomic(directory, filename, value) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => {})
  const file = join(directory, filename)
  const temp = join(directory, `${randomBytes(12).toString('hex')}.tmp`)
  await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  await chmod(temp, 0o600).catch(() => {})
  try { await rename(temp, file) }
  finally { await unlink(temp).catch(() => {}) }
}

function readJsonSync(directory, filename, fallback, label) {
  const file = join(directory, filename)
  if (!existsSync(file)) return { data: fallback, corrupted: false }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') throw Error('invalid')
    return { data: parsed, corrupted: false }
  } catch {
    console.warn(`Echo: ${label} (${filename}) is unreadable.`)
    return { data: fallback, corrupted: true }
  }
}

// Not reachable over HTTP. Initial creation is exclusive; a reset atomically
// replaces the verifier with a fresh salt, revoking old sessions on next use.
export async function setOwnerPassword(directory, password, reset = false) {
  if (!validOwnerPassword(password)) throw Error('请使用 15–256 个字符的密码，不要只填空格。')
  const salt = randomBytes(16)
  const record = JSON.stringify({
    version: 1,
    salt: salt.toString('hex'),
    hash: (await hashPassword(password, salt)).toString('hex'),
  })
  const file = join(directory, 'owner.json')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => {})
  const options = { flag: 'wx', mode: 0o600 }
  if (!reset) {
    await writeFile(file, record, options)
    await chmod(file, 0o600).catch(() => {})
    ownerRevision++
    ownerCache.delete(directory)
    return
  }
  const temp = join(directory, `${randomBytes(12).toString('hex')}.tmp`)
  await writeFile(temp, record, options)
  await chmod(temp, 0o600).catch(() => {})
  try { await rename(temp, file) }
  finally { await unlink(temp).catch(() => {}) }
  ownerRevision++
  ownerCache.delete(directory)
}

async function readOwner(directory) {
  const file = join(directory, 'owner.json')
  try {
    const info = await stat(file, { bigint: true })
    const cached = ownerCache.get(directory)
    if (cached && cached.gen === ownerRevision && cached.ino === info.ino &&
        cached.mtimeNs === info.mtimeNs && cached.ctimeNs === info.ctimeNs && cached.size === info.size) {
      return cached.record
    }
    const record = JSON.parse(await readFile(file, 'utf8'))
    if (record?.version !== 1 || !/^[a-f0-9]{32}$/.test(record.salt) || !/^[a-f0-9]{64}$/.test(record.hash)) {
      throw Error('invalid owner record')
    }
    ownerCache.set(directory, {
      gen: ownerRevision,
      ino: info.ino,
      mtimeNs: info.mtimeNs,
      ctimeNs: info.ctimeNs,
      size: info.size,
      record,
    })
    return record
  } catch (e) {
    ownerCache.delete(directory)
    if (e.code === 'ENOENT') return null
    throw new ChatError('站主配置不可用，请在服务器上检查文件或重置密码。', 503)
  }
}

export function siteOrigin(value) {
  if (!value) return null
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw Error('PUBLIC_ORIGIN 请填写 HTTPS 站点根地址，例如 https://echo.example.com')
  }
  return url
}

export function checkOrigin(req, site) {
  const host = req.headers.host
  const port = req.socket.localPort
  const proto = req.headers['x-forwarded-proto']?.split(',')[0].trim().toLowerCase()
  const allowed = site
    ? host === site.host && proto === 'https'
    : (host === `127.0.0.1:${port}` || host === `localhost:${port}`) &&
      !req.headers['x-forwarded-host'] && !req.headers.forwarded && !req.headers['x-forwarded-proto']
  if (!allowed) throw new ChatError('请检查站点地址与 HTTPS 反向代理配置。', 403)
  const origin = site?.origin || `http://${host}`
  if ((req.headers.origin && req.headers.origin !== origin) || (req.method === 'POST' &&
    (req.headers.origin !== origin || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'))) {
    throw new ChatError('仅允许站点内的请求。', 403)
  }
}

function createRateLimiter(now, { shortLimit = 6, longLimit = 18 } = {}) {
  const buckets = new Map()
  function prune(time) {
    for (const [ip, list] of buckets) {
      const kept = list.filter(t => time - t < 900_000)
      if (kept.length) buckets.set(ip, kept)
      else buckets.delete(ip)
    }
    while (buckets.size > 2000) buckets.delete(buckets.keys().next().value)
  }
  function check(ip, res) {
    const time = now()
    const list = (buckets.get(ip) || []).filter(t => time - t < 900_000)
    const recent = list.filter(t => time - t < 60_000)
    if (recent.length >= shortLimit) {
      res.setHeader('Retry-After', '60')
      throw new ChatError('尝试次数过多，请 1 分钟后再试。', 429)
    }
    if (list.length >= longLimit) {
      res.setHeader('Retry-After', '300')
      throw new ChatError('尝试次数过多，请稍后再试。', 429)
    }
    if (buckets.size >= 2000 && !buckets.has(ip)) prune(time)
    list.push(time)
    buckets.set(ip, list)
  }
  function clear(ip) { buckets.delete(ip) }
  return { check, clear }
}

export function createOwnerAuth(directory, site, now = Date.now) {
  const usersLoad = readJsonSync(directory, 'users.json', { version: 1, users: [] }, 'users store')
  const invitesLoad = readJsonSync(directory, 'invites.json', { version: 1, invites: [] }, 'invites store')
  const sessionsLoad = readJsonSync(directory, 'sessions.json', { version: 1, sessions: [] }, 'sessions store')

  const usersLocked = usersLoad.corrupted
  const invitesLocked = invitesLoad.corrupted
  const users = new Map()
  if (Array.isArray(usersLoad.data?.users)) {
    for (const u of usersLoad.data.users) {
      if (u?.id && u?.usernameLower && u?.salt && u?.hash) users.set(u.id, u)
    }
  }
  const invites = new Map()
  if (Array.isArray(invitesLoad.data?.invites)) {
    for (const inv of invitesLoad.data.invites) {
      if (inv?.id && inv?.codeHash) invites.set(inv.id, inv)
    }
  }
  const sessions = new Map()
  if (!sessionsLoad.corrupted && Array.isArray(sessionsLoad.data?.sessions)) {
    const t = now()
    for (const s of sessionsLoad.data.sessions) {
      if (s?.tokenHash && s?.id && s?.userId && s?.expiresAt > t && s?.absoluteExpiresAt > t) {
        sessions.set(s.tokenHash, s)
      }
    }
  }

  let checking = 0
  let writeQueue = Promise.resolve()
  const loginLimiter = createRateLimiter(now, { shortLimit: 6, longLimit: 18 })
  const registerLimiter = createRateLimiter(now, { shortLimit: 6, longLimit: 18 })

  function serialize(fn) {
    const run = writeQueue.then(fn, fn)
    writeQueue = run.catch(() => {})
    return run
  }

  function clientIp(req) {
    if (site) {
      const real = req.headers['x-real-ip']?.split(',')[0].trim()
      if (real) return real
      const forwarded = req.headers['x-forwarded-for']?.split(',')[0].trim()
      if (forwarded) return forwarded
    }
    return req.socket.remoteAddress || 'unknown'
  }

  const cookieName = req => site ? '__Host-echo' : `echo_owner_${req.socket.localPort}`
  const formatCookie = (req, value, seconds) =>
    `${cookieName(req)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${site ? '; Secure' : ''}`

  function readToken(req) {
    const prefix = cookieName(req) + '='
    return req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(prefix))?.slice(prefix.length) || null
  }

  async function saveUsers() {
    if (usersLocked) throw new ChatError('成员配置文件损坏，无法写入，请检查服务器数据目录。', 503)
    await writeJsonAtomic(directory, 'users.json', { version: 1, users: [...users.values()] })
  }

  async function saveInvites() {
    if (invitesLocked) throw new ChatError('邀请码配置文件损坏，无法写入，请检查服务器数据目录。', 503)
    await writeJsonAtomic(directory, 'invites.json', { version: 1, invites: [...invites.values()] })
  }

  async function saveSessions() {
    const t = now()
    for (const [k, s] of sessions) {
      if (s.expiresAt <= t || s.absoluteExpiresAt <= t) sessions.delete(k)
    }
    await writeJsonAtomic(directory, 'sessions.json', { version: 1, sessions: [...sessions.values()] })
  }

  async function runScrypt(password, salt) {
    if (checking >= 4) throw new ChatError('认证服务繁忙，请稍后重试。', 429)
    checking++
    try { return await hashPassword(password, salt) }
    finally { checking-- }
  }

  function ownerStamp(owner) { return `${owner.salt}:${owner.hash}` }
  function memberStamp(user) { return `${user.passwordVersion}:${user.salt}` }

  function findUserByUsername(name) {
    const lower = name.toLowerCase()
    for (const user of users.values()) {
      if (user.usernameLower === lower) return user
    }
    return null
  }

  async function issueSession(req, res, { userId, role, stamp, remember }) {
    const rawToken = randomBytes(32).toString('base64url')
    const tokenHash = sha256(rawToken)
    const oldToken = readToken(req)
    const time = now()
    const lifetime = remember ? REMEMBER_IDLE_LIFETIME : SHORT_LIFETIME
    const maxLifetime = remember ? REMEMBER_MAX_LIFETIME : SHORT_LIFETIME
    const record = {
      id: `s_${randomBytes(8).toString('hex')}`,
      tokenHash,
      userId,
      role,
      stamp,
      remember: !!remember,
      device: deviceLabel(req),
      createdAt: time,
      lastSeenAt: time,
      expiresAt: time + lifetime * 1000,
      absoluteExpiresAt: time + maxLifetime * 1000,
    }
    await serialize(async () => {
      if (oldToken) sessions.delete(sha256(oldToken))
      for (const [k, s] of sessions) {
        if (s.expiresAt <= time || s.absoluteExpiresAt <= time) sessions.delete(k)
      }
      const userSessions = [...sessions.entries()].filter(([, s]) => s.userId === userId)
      while (userSessions.length >= 10) {
        const [oldestKey] = userSessions.shift()
        sessions.delete(oldestKey)
      }
      sessions.set(tokenHash, record)
      await saveSessions()
    })
    res.setHeader('Set-Cookie', formatCookie(req, rawToken, lifetime))
    return record
  }

  function inviteStatus(inv, time) {
    if (inv.revokedAt) return 'revoked'
    if (inv.usedCount >= inv.maxUses) return 'used'
    if (inv.expiresAt && inv.expiresAt <= time) return 'expired'
    return 'active'
  }

  function publicInvite(inv, time = now()) {
    return {
      id: inv.id,
      prefix: inv.prefix,
      note: inv.note || '',
      maxUses: inv.maxUses,
      usedCount: inv.usedCount,
      usedBy: inv.usedBy || [],
      createdAt: inv.createdAt,
      expiresAt: inv.expiresAt,
      revokedAt: inv.revokedAt || null,
      status: inviteStatus(inv, time),
    }
  }

  async function session(req, res = null) {
    const rawToken = readToken(req)
    if (!rawToken) return null
    const tokenHash = sha256(rawToken)
    const current = sessions.get(tokenHash)
    if (!current) return null
    const time = now()
    if (current.expiresAt <= time || current.absoluteExpiresAt <= time) {
      sessions.delete(tokenHash)
      serialize(() => saveSessions().catch(() => {}))
      return null
    }
    let username
    if (current.userId === OWNER_ID) {
      const owner = await readOwner(directory)
      if (sessions.get(tokenHash) !== current || !owner || current.stamp !== ownerStamp(owner)) {
        sessions.delete(tokenHash)
        serialize(() => saveSessions().catch(() => {}))
        return null
      }
      username = OWNER_USERNAME
    } else {
      const user = users.get(current.userId)
      if (sessions.get(tokenHash) !== current || !user || user.status !== 'active' || current.stamp !== memberStamp(user)) {
        sessions.delete(tokenHash)
        serialize(() => saveSessions().catch(() => {}))
        return null
      }
      username = user.username
    }
    if (time - current.lastSeenAt >= 5 * 60 * 1000) {
      current.lastSeenAt = time
      if (current.remember) {
        const nextExpires = Math.min(time + REMEMBER_IDLE_LIFETIME * 1000, current.absoluteExpiresAt)
        if (res && nextExpires - current.expiresAt >= 3600 * 1000) {
          current.expiresAt = nextExpires
          const remaining = Math.max(60, Math.floor((current.expiresAt - time) / 1000))
          res.setHeader('Set-Cookie', formatCookie(req, rawToken, remaining))
        }
      }
      serialize(() => saveSessions().catch(() => {}))
    }
    return {
      sessionId: current.id,
      userId: current.userId,
      username,
      role: current.role,
      expires: current.expiresAt,
      remember: current.remember,
    }
  }

  async function login(req, res, input) {
    const ip = clientIp(req)
    loginLimiter.check(ip, res)
    const owner = await readOwner(directory)
    if (!owner) throw new ChatError('站主尚未初始化，请在服务器终端设置密码。', 503)
    const rawUser = typeof input?.username === 'string' ? input.username.trim() : ''
    const password = typeof input?.password === 'string' ? input.password : ''
    const remember = Boolean(input?.remember)
    if (!rawUser || !password) throw new ChatError('账号或密码错误。', 401)

    if (rawUser.toLowerCase() === OWNER_USERNAME) {
      if (!validOwnerPassword(password)) throw new ChatError('账号或密码错误。', 401)
      const derived = await runScrypt(password, Buffer.from(owner.salt, 'hex'))
      if (!timingSafeEqual(derived, Buffer.from(owner.hash, 'hex'))) {
        throw new ChatError('账号或密码错误。', 401)
      }
      const created = await issueSession(req, res, {
        userId: OWNER_ID,
        role: 'owner',
        stamp: ownerStamp(owner),
        remember,
      })
      loginLimiter.clear(ip)
      return { user: { id: OWNER_ID, username: OWNER_USERNAME, role: 'owner' }, expires: created.expiresAt }
    }

    if (usersLocked) throw new ChatError('成员配置文件不可用，请联系站主检查。', 503)
    const user = findUserByUsername(rawUser)
    if (!user || !validMemberPassword(password)) throw new ChatError('账号或密码错误。', 401)
    const derived = await runScrypt(password, Buffer.from(user.salt, 'hex'))
    if (!timingSafeEqual(derived, Buffer.from(user.hash, 'hex'))) {
      throw new ChatError('账号或密码错误。', 401)
    }
    if (user.status !== 'active') {
      throw new ChatError('该账号已被站主停用，请联系站主。', 403)
    }
    await serialize(async () => {
      user.lastLoginAt = now()
      await saveUsers()
    })
    const created = await issueSession(req, res, {
      userId: user.id,
      role: 'member',
      stamp: memberStamp(user),
      remember,
    })
    loginLimiter.clear(ip)
    return { user: { id: user.id, username: user.username, role: 'member' }, expires: created.expiresAt }
  }

  async function register(req, res, input) {
    const ip = clientIp(req)
    registerLimiter.check(ip, res)
    const owner = await readOwner(directory)
    if (!owner) throw new ChatError('站主尚未初始化，请在服务器终端设置密码。', 503)
    if (usersLocked || invitesLocked) throw new ChatError('注册服务暂不可用，请联系站主检查数据目录。', 503)

    const normalizedCode = normalizeInviteCode(input?.code)
    if (!normalizedCode) throw new ChatError('邀请码无效、已使用或已过期。', 400)
    const username = cleanUsername(input?.username)
    const password = typeof input?.password === 'string' ? input.password : ''
    if (!validMemberPassword(password)) {
      throw new ChatError('密码需为 8–128 个字符，且不能只填空格。', 400)
    }
    const remember = Boolean(input?.remember)
    const codeHash = sha256(normalizedCode)

    // Pre-check before spending CPU on scrypt.
    const checkInvite = () => {
      const time = now()
      for (const inv of invites.values()) {
        if (inv.codeHash === codeHash) {
          if (inv.revokedAt || inv.usedCount >= inv.maxUses || (inv.expiresAt && inv.expiresAt <= time)) {
            return null
          }
          return inv
        }
      }
      return null
    }
    if (!checkInvite()) throw new ChatError('邀请码无效、已使用或已过期。', 400)
    if (findUserByUsername(username)) throw new ChatError('该用户名已被使用，请换一个。', 409)

    const salt = randomBytes(16)
    const hashed = (await runScrypt(password, salt)).toString('hex')
    let newUser
    await serialize(async () => {
      const inv = checkInvite()
      if (!inv) throw new ChatError('邀请码无效、已使用或已过期。', 400)
      if (findUserByUsername(username)) throw new ChatError('该用户名已被使用，请换一个。', 409)
      const time = now()
      newUser = {
        id: `u_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
        username,
        usernameLower: username.toLowerCase(),
        role: 'member',
        salt: salt.toString('hex'),
        hash: hashed,
        status: 'active',
        passwordVersion: 1,
        inviteId: inv.id,
        inviteNote: inv.note || '',
        createdAt: time,
        lastLoginAt: time,
      }
      users.set(newUser.id, newUser)
      inv.usedCount += 1
      inv.usedBy = [...(inv.usedBy || []), { userId: newUser.id, username: newUser.username, at: time }]
      await saveUsers()
      await saveInvites()
    })

    const created = await issueSession(req, res, {
      userId: newUser.id,
      role: 'member',
      stamp: memberStamp(newUser),
      remember,
    })
    registerLimiter.clear(ip)
    return { user: { id: newUser.id, username: newUser.username, role: 'member' }, expires: created.expiresAt }
  }

  async function logout(req, res) {
    const rawToken = readToken(req)
    if (rawToken) {
      await serialize(async () => {
        if (sessions.delete(sha256(rawToken))) await saveSessions()
      })
    }
    res.setHeader('Set-Cookie', formatCookie(req, '', 0))
  }

  async function changePassword(req, res, currentSession, input) {
    const currentPassword = typeof input?.currentPassword === 'string' ? input.currentPassword : ''
    const newPassword = typeof input?.newPassword === 'string' ? input.newPassword : ''
    if (!currentPassword || !newPassword) throw new ChatError('请填写当前密码和新密码。')

    let nextStamp
    if (currentSession.userId === OWNER_ID) {
      const owner = await readOwner(directory)
      if (!owner) throw new ChatError('站主尚未初始化。', 503)
      if (!validOwnerPassword(currentPassword)) throw new ChatError('当前密码不正确。', 401)
      const check = await runScrypt(currentPassword, Buffer.from(owner.salt, 'hex'))
      if (!timingSafeEqual(check, Buffer.from(owner.hash, 'hex'))) throw new ChatError('当前密码不正确。', 401)
      if (!validOwnerPassword(newPassword)) throw new ChatError('站主密码需为 15–256 个字符，不要只填空格。')
      await setOwnerPassword(directory, newPassword, true)
      const updatedOwner = await readOwner(directory)
      nextStamp = ownerStamp(updatedOwner)
    } else {
      const user = users.get(currentSession.userId)
      if (!user || user.status !== 'active') throw new ChatError('账号不可用。', 403)
      if (!validMemberPassword(currentPassword)) throw new ChatError('当前密码不正确。', 401)
      const check = await runScrypt(currentPassword, Buffer.from(user.salt, 'hex'))
      if (!timingSafeEqual(check, Buffer.from(user.hash, 'hex'))) throw new ChatError('当前密码不正确。', 401)
      if (!validMemberPassword(newPassword)) throw new ChatError('新密码需为 8–128 个字符，且不能只填空格。')
      const salt = randomBytes(16)
      const hashed = (await runScrypt(newPassword, salt)).toString('hex')
      await serialize(async () => {
        user.salt = salt.toString('hex')
        user.hash = hashed
        user.passwordVersion = (user.passwordVersion || 1) + 1
        await saveUsers()
      })
      nextStamp = memberStamp(user)
    }

    let revokedOthers = 0
    await serialize(async () => {
      for (const [k, s] of sessions) {
        if (s.userId === currentSession.userId) {
          if (s.id !== currentSession.sessionId) revokedOthers++
          sessions.delete(k)
        }
      }
      await saveSessions()
    })
    await issueSession(req, res, {
      userId: currentSession.userId,
      role: currentSession.role,
      stamp: nextStamp,
      remember: currentSession.remember,
    })
    return { ok: true, revokedOthers }
  }

  function listSessions(currentSession) {
    const time = now()
    return [...sessions.values()]
      .filter(s => s.userId === currentSession.userId && s.expiresAt > time && s.absoluteExpiresAt > time)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map(s => ({
        id: s.id,
        device: s.device || '未知设备',
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        expiresAt: s.expiresAt,
        remember: !!s.remember,
        current: s.id === currentSession.sessionId,
      }))
  }

  async function revokeSession(req, res, currentSession, input) {
    let removed = 0
    let revokedCurrent = false
    await serialize(async () => {
      for (const [k, s] of sessions) {
        if (s.userId !== currentSession.userId) continue
        if (input?.allOthers) {
          if (s.id !== currentSession.sessionId) { sessions.delete(k); removed++ }
        } else if (input?.sessionId && s.id === input.sessionId) {
          sessions.delete(k)
          removed++
          if (s.id === currentSession.sessionId) revokedCurrent = true
        }
      }
      if (removed) await saveSessions()
    })
    if (revokedCurrent) res.setHeader('Set-Cookie', formatCookie(req, '', 0))
    return { ok: true, removed, revokedCurrent }
  }

  // --- Owner-only administration ---
  function requireOwner(currentSession) {
    if (currentSession?.role !== 'owner') throw new ChatError('仅站主可执行此操作。', 403)
  }

  async function createInvite(currentSession, input = {}) {
    requireOwner(currentSession)
    if (invitesLocked) throw new ChatError('邀请码配置文件损坏，无法写入。', 503)
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    if (note.length > 60 || /[\x00-\x1f]/.test(note)) throw new ChatError('备注需在 60 个字符以内。')
    const maxUses = input.maxUses === undefined ? 1 : Number(input.maxUses)
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 20) {
      throw new ChatError('单枚邀请码的使用次数需在 1–20 之间。')
    }
    const hours = input.expiresInHours === undefined ? 168 : input.expiresInHours
    let expiresAt = null
    if (hours !== null && hours !== 0 && hours !== '') {
      const n = Number(hours)
      if (!Number.isInteger(n) || n < 1 || n > 8760) throw new ChatError('有效期需在 1–8760 小时之间，或设为永不过期。')
      expiresAt = now() + n * 3600 * 1000
    }
    const code = generateInviteCode()
    const record = {
      id: `inv_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      prefix: code.slice(0, 9),
      codeHash: sha256(normalizeInviteCode(code)),
      note,
      maxUses,
      usedCount: 0,
      usedBy: [],
      createdAt: now(),
      expiresAt,
      revokedAt: null,
    }
    await serialize(async () => {
      invites.set(record.id, record)
      await saveInvites()
    })
    return { code, invite: publicInvite(record) }
  }

  function listInvites(currentSession) {
    requireOwner(currentSession)
    const time = now()
    return [...invites.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(inv => publicInvite(inv, time))
  }

  async function revokeInvite(currentSession, input) {
    requireOwner(currentSession)
    const id = typeof input?.id === 'string' ? input.id : ''
    const inv = invites.get(id)
    if (!inv) throw new ChatError('未找到该邀请码。', 404)
    await serialize(async () => {
      if (!inv.revokedAt) {
        inv.revokedAt = now()
        await saveInvites()
      }
    })
    return { invite: publicInvite(inv) }
  }

  function listUsers(currentSession) {
    requireOwner(currentSession)
    const time = now()
    const activeCount = new Map()
    for (const s of sessions.values()) {
      if (s.expiresAt > time && s.absoluteExpiresAt > time) {
        activeCount.set(s.userId, (activeCount.get(s.userId) || 0) + 1)
      }
    }
    return [...users.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(u => ({
        id: u.id,
        username: u.username,
        status: u.status,
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt || null,
        inviteNote: u.inviteNote || '',
        activeSessions: activeCount.get(u.id) || 0,
      }))
  }

  async function setUserStatus(currentSession, input) {
    requireOwner(currentSession)
    const userId = typeof input?.userId === 'string' ? input.userId : ''
    const status = input?.status
    if (!['active', 'disabled'].includes(status)) throw new ChatError('无效的账号状态。')
    const user = users.get(userId)
    if (!user) throw new ChatError('未找到该成员。', 404)
    await serialize(async () => {
      user.status = status
      await saveUsers()
      if (status === 'disabled') {
        let removed = false
        for (const [k, s] of sessions) {
          if (s.userId === user.id) { sessions.delete(k); removed = true }
        }
        if (removed) await saveSessions()
      }
    })
    return { ok: true, user: { id: user.id, username: user.username, status: user.status } }
  }

  async function resetUserPassword(currentSession, input) {
    requireOwner(currentSession)
    const userId = typeof input?.userId === 'string' ? input.userId : ''
    const user = users.get(userId)
    if (!user) throw new ChatError('未找到该成员。', 404)
    const generated = !input?.newPassword
    const password = generated ? generateTempPassword(12) : String(input.newPassword)
    if (!validMemberPassword(password)) throw new ChatError('密码需为 8–128 个字符，且不能只填空格。')
    const salt = randomBytes(16)
    const hashed = (await runScrypt(password, salt)).toString('hex')
    await serialize(async () => {
      user.salt = salt.toString('hex')
      user.hash = hashed
      user.passwordVersion = (user.passwordVersion || 1) + 1
      await saveUsers()
      let removed = false
      for (const [k, s] of sessions) {
        if (s.userId === user.id) { sessions.delete(k); removed = true }
      }
      if (removed) await saveSessions()
    })
    return { ok: true, temporaryPassword: generated ? password : null }
  }

  return {
    session,
    login,
    register,
    logout,
    changePassword,
    listSessions,
    revokeSession,
    createInvite,
    listInvites,
    revokeInvite,
    listUsers,
    setUserStatus,
    resetUserPassword,
    configured: async () => !!(await readOwner(directory)),
  }
}
