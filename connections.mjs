import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isLocalOrPrivateHost, normalizeRelay } from './relay.mjs'

export class ChatError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const services = {
  deepseek: { name:'DeepSeek', base:'https://api.deepseek.com', model:'deepseek-chat',
    options:{ thinking:{ type:'disabled' } } },
  qwen: { name:'通义千问', base:'https://dashscope.aliyuncs.com/compatible-mode/v1', model:'qwen-plus',
    options:{ enable_thinking:false } },
  openai: { name:'OpenAI', base:'https://api.openai.com/v1', model:'gpt-5.4-mini' },
}

export function relayBase(value, { allowLocal = true } = {}) {
  const base = normalizeRelay(value, { allowLocal })
  if (!base) {
    throw new ChatError(allowLocal
      ? '请输入可信的 HTTPS 中转地址，不含账号、查询参数或片段。本机回环地址可用 HTTP。'
      : '普通成员请使用公网可信的 HTTPS 中转地址，不支持本机或内网地址。')
  }
  return base
}

function isPrivateResolvedIp(address) {
  if (!address) return true
  const lower = address.toLowerCase()
  if (lower.startsWith('::ffff:')) return isLocalOrPrivateHost(lower.slice(7))
  if (lower.includes(':')) {
    return lower === '::' || lower === '::1' ||
      lower.startsWith('fc') || lower.startsWith('fd') ||
      lower.startsWith('fe8') || lower.startsWith('fe9') ||
      lower.startsWith('fea') || lower.startsWith('feb')
  }
  return isLocalOrPrivateHost(lower)
}

export async function assertPublicRelay(base) {
  let url
  try { url = new URL(base) } catch { throw new ChatError('中转地址无效。') }
  if (url.protocol !== 'https:' || isLocalOrPrivateHost(url.hostname)) {
    throw new ChatError('普通成员请使用公网可信的 HTTPS 中转地址，不支持本机或内网地址。', 403)
  }
  try {
    const records = await lookup(url.hostname, { all: true })
    if (records.some(r => isPrivateResolvedIp(r.address))) {
      throw new ChatError('中转域名解析到了受限的内网地址，请换用公网服务。', 403)
    }
  } catch (err) {
    if (err instanceof ChatError) throw err
    // Ignore offline/DNS resolution errors here; upstream fetch will handle connectivity.
  }
}

function clean(value, max, message) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/.test(value)) throw new ChatError(message)
  return value.trim()
}

export function connection(input, id = randomUUID(), managed = true, { allowLocal = true } = {}) {
  const { kind, base, key, model, name, purpose='text' } = input
  const relay = kind === 'relay'
  if (!['text','image','vector'].includes(purpose) || (purpose !== 'text' && !relay && kind !== 'openai')) throw new ChatError('请选择兼容该用途的接口。')
  if (!relay && !Object.hasOwn(services, kind)) throw new ChatError('请选择服务商。')
  const service = relay ? {name:'自定义中转',base:relayBase(base, { allowLocal })} : services[kind]
  const token = clean(key, 4096, '请填写 API Key。')
  if (!/^[\x21-\x7e]+$/.test(token)) throw new ChatError('API Key 不能包含空格或非英文字符。')
  const title = clean(name || service.name, 32, '配置名称须为 1–32 个字符。')
  const modelId = clean(model || (purpose === 'text' && service.model), 160, '请填写模型 ID。')
  if ([title, modelId, service.base].some(v => token.length >= 8 && v.includes(token))) throw new ChatError('请只在密钥栏输入 API Key。')
  return { id, kind, managed, purpose, key:token, name:title, model:modelId, base:service.base,
    url:`${service.base}/chat/completions`, options:service.options }
}

export function publicModels(list) {
  return list.map(({ id, kind, managed, purpose, name, model, base }) => ({ id, kind, managed, purpose, name, model, base }))
}

async function resolveCandidate(input, saved = [], { allowLocal = true, requireModel = true } = {}) {
  const old = input?.id ? saved.find(p => p.id === input.id) : null
  if (input?.id && !old) throw new ChatError('未找到对应的接口配置。', 404)
  const source = old || (input?.reuse ? saved.find(p => p.id === input.reuse) : null)
  if (source && (source.kind !== input.kind || (source.kind === 'relay' && relayBase(input.base, { allowLocal }) !== source.base))) {
    throw new ChatError('切换服务商或地址需另建配置，不能复用已有密钥。')
  }
  const model = requireModel ? input.model : (input.model || 'model-discovery')
  const candidate = connection({ ...input, model, key: input.key || source?.key }, old?.id, true, { allowLocal })
  if (!allowLocal && candidate.kind === 'relay') await assertPublicRelay(candidate.base)
  return candidate
}

function probeErrorMessage(status, fallback) {
  const reasons = {
    400: '请求被拒绝（400），请检查模型 ID 是否正确。',
    401: 'API Key 无效或已过期（401）。',
    402: '账号余额不足（402）。',
    403: '无权限访问该接口或模型（403）。',
    404: fallback || '模型不存在或接口地址有误（404）。',
    429: '请求过于频繁或额度不足（429）。',
  }
  return reasons[status] || `服务暂时异常（${status}），请稍后重试。`
}

export async function testConnection(input, saved = [], { allowLocal = true, signal, request = fetch } = {}) {
  const conn = await resolveCandidate(input, saved, { allowLocal, requireModel: true })
  const started = Date.now()
  let url = conn.url
  let method = 'POST'
  let payload = null
  if (conn.purpose === 'image') {
    url = `${conn.base}/models`
    method = 'GET'
  } else if (conn.purpose === 'vector') {
    url = `${conn.base}/embeddings`
    payload = { model: conn.model, input: 'ping' }
  } else {
    const limit = conn.kind === 'openai' ? { max_completion_tokens: 16 } : { max_tokens: 8 }
    payload = { model: conn.model, stream: false, ...limit, ...conn.options, messages: [{ role: 'user', content: 'hi' }] }
  }
  let response
  try {
    response = await request(url, {
      method,
      signal,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${conn.key}`,
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    })
  } catch (err) {
    if (signal?.aborted) throw new ChatError('连接超时，请检查网络或地址是否可达。', 504)
    throw new ChatError('无法连接该地址，请检查网络或 Base URL。', 502)
  }
  const latencyMs = Math.max(1, Date.now() - started)
  if (!response.ok) {
    await response.body?.cancel()
    const notFoundHint = conn.purpose === 'image'
      ? '该服务未提供 /models 校验接口（404），保存后可直接在场景画室测试。'
      : '模型 ID 不存在或 Base URL 路径有误（404）。'
    throw new ChatError(probeErrorMessage(response.status, notFoundHint), 502)
  }
  await response.body?.cancel()
  return {
    ok: true,
    latencyMs,
    message: conn.purpose === 'image' ? '接口与密钥校验通过' : '连接正常',
  }
}

export async function discoverModels(input, saved = [], { allowLocal = true, signal, request = fetch } = {}) {
  const conn = await resolveCandidate(input, saved, { allowLocal, requireModel: false })
  let response
  try {
    response = await request(`${conn.base}/models`, {
      method: 'GET',
      signal,
      redirect: 'error',
      headers: { Authorization: `Bearer ${conn.key}` },
    })
  } catch {
    if (signal?.aborted) throw new ChatError('拉取超时，请检查网络或手动填写模型 ID。', 504)
    throw new ChatError('无法连接该地址，请检查网络或 Base URL。', 502)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new ChatError(probeErrorMessage(response.status, '该服务不支持自动拉取模型列表，请手动填写模型 ID。'), 502)
  }
  let payload
  try { payload = await response.json() }
  catch { throw new ChatError('模型列表格式无法识别，请手动填写模型 ID。', 502) }
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : []
  const ids = [...new Set(rows
    .map(item => typeof item === 'string' ? item : item?.id || item?.name)
    .filter(id => typeof id === 'string' && id.trim() && id.trim().length <= 160)
    .map(id => id.trim().replace(/^models\//, '')))]
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 200)
  if (!ids.length) throw new ChatError('未返回可用模型，请手动填写模型 ID。', 502)
  return { models: ids }
}

// The legacy format used Windows DPAPI. Keep reading it on the original machine
// so an upgrade can migrate it to the portable format below without exposing keys.
function legacyProtect(bytes, decrypt = false) {
  if (process.platform !== 'win32') throw new ChatError('本地加密配置需要 Windows。')
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const program = `$ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $buffer=[Convert]::FromBase64String([Console]::In.ReadToEnd())
    $result=[Security.Cryptography.ProtectedData]::${decrypt ? 'Unprotect' : 'Protect'}($buffer, $null, 'CurrentUser')
    [Console]::Out.Write([Convert]::ToBase64String($result))`
  return new Promise((resolve, reject) => {
    const child = execFile(ps, ['-NoLogo','-NoProfile','-NonInteractive','-Command',program],
      {windowsHide:true, timeout:12000}, (error, stdout) => {
        if (error || !stdout) return reject(new ChatError('Windows 密钥保护不可用，请检查当前用户权限。', 500))
        resolve(Buffer.from(stdout.trim(), 'base64'))
      })
    child.stdin.on('error', reject)
    child.stdin.end(bytes.toString('base64'))
  })
}

const profileHeader = Buffer.from('EchoProfiles/2\n')
const profileKeyBytes = 32

function dataDirectory(directory) {
  mkdirSync(directory, { recursive:true, mode:0o700 })
  // chmod is a no-op for the important parts on Windows, and makes the
  // requirement explicit on Linux instead of relying on the process umask.
  chmodSync(directory, 0o700)
}

function profileKey(directory, create = true) {
  dataDirectory(directory)
  const file = join(directory, 'profiles.key')
  try {
    const key = readFileSync(file)
    if (key.length !== profileKeyBytes) throw Error('invalid profile key')
    chmodSync(file, 0o600)
    return key
  } catch (error) {
    if (error.code !== 'ENOENT' || !create) {
      const reason = Error('Echo 加密配置密钥丢失或损坏。')
      reason.code = 'EPROFILEKEY'
      throw reason
    }
    const key = randomBytes(profileKeyBytes)
    try {
      writeFileSync(file, key, { flag:'wx', mode:0o600 })
      chmodSync(file, 0o600)
      return key
    } catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError
      return profileKey(directory, false)
    }
  }
}

function scopedKey(directory, scope, create = true) {
  const master = profileKey(directory, create)
  if (!scope) return master
  return Buffer.from(hkdfSync('sha256', master, Buffer.from(scope), Buffer.from('echo-user-profiles-v1'), 32))
}

function portableProtect(bytes, directory, scope = null) {
  const key = scopedKey(directory, scope, true)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  if (scope) cipher.setAAD(Buffer.from(scope))
  const data = Buffer.concat([cipher.update(bytes), cipher.final()])
  const envelope = JSON.stringify({
    version:2,
    algorithm:'aes-256-gcm',
    iv:iv.toString('base64url'),
    tag:cipher.getAuthTag().toString('base64url'),
    data:data.toString('base64url'),
  })
  return Buffer.concat([profileHeader, Buffer.from(envelope)])
}

function portableUnprotect(bytes, directory, scope = null) {
  if (!bytes.subarray(0, profileHeader.length).equals(profileHeader)) return null
  let envelope
  try { envelope = JSON.parse(bytes.subarray(profileHeader.length).toString('utf8')) }
  catch { throw Error('invalid profile envelope') }
  if (envelope?.version !== 2 || envelope.algorithm !== 'aes-256-gcm' ||
      typeof envelope.iv !== 'string' || typeof envelope.tag !== 'string' || typeof envelope.data !== 'string') {
    throw Error('invalid profile envelope')
  }
  const iv = Buffer.from(envelope.iv, 'base64url')
  const tag = Buffer.from(envelope.tag, 'base64url')
  const data = Buffer.from(envelope.data, 'base64url')
  if (iv.length !== 12 || tag.length !== 16 || !data.length) throw Error('invalid profile envelope')
  const decipher = createDecipheriv('aes-256-gcm', scopedKey(directory, scope, false), iv)
  if (scope) decipher.setAAD(Buffer.from(scope))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()])
}

function writeProfiles(directory, targetDir, file, profiles, scope = null) {
  dataDirectory(targetDir)
  const bytes = portableProtect(Buffer.from(JSON.stringify(profiles)), directory, scope)
  const temp = join(targetDir, `${randomUUID()}.tmp`)
  try {
    writeFileSync(temp, bytes, {flag:'wx', mode:0o600})
    chmodSync(temp, 0o600)
    renameSync(temp, file)
  } finally {
    try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

export async function openConnections(directory, { file: customFile, targetDir = directory, scope = null, allowLocal = true } = {}) {
  const file = customFile || join(directory,'profiles.bin')
  let saved = [], locked = false, writing = false, lockMessage = '已有加密配置无法解密，请检查 profiles.key 是否丢失或损坏。'
  if (existsSync(file)) {
    try {
      const raw = readFileSync(file)
      const decoded = portableUnprotect(raw, directory, scope) || (!scope && await legacyProtect(raw, true))
      if (!decoded) throw Error('unrecognized profile format')
      saved = JSON.parse(decoded.toString('utf8')).map(p => connection(p, p.id, true, { allowLocal }))
      if (!scope && !raw.subarray(0, profileHeader.length).equals(profileHeader)) {
        // A Windows DPAPI profile can be read only by its original Windows
        // user. Once it is read, immediately rewrite it in the portable format
        // so the same project can be moved to Ubuntu afterward.
        try { writeProfiles(directory, targetDir, file, saved, scope) }
        catch { console.warn('Echo: legacy model config was read but not migrated.') }
      }
    } catch {
      locked = true
      lockMessage = !scope && process.platform === 'win32'
        ? '已有模型配置无法解密，请使用原 Windows 账户启动，或检查 profiles.key。'
        : '已有模型配置无法解密，请确认 profiles.bin 与 profiles.key 来自同一部署目录。'
      console.warn('Echo: encrypted model config is locked.')
    }
  }
  const all = () => [...saved]
  async function change(input) {
    if (locked) throw new ChatError(lockMessage, 409)
    if (writing) throw new ChatError('正在保存其他配置，请稍后重试。',409)
    const old = saved.find(p => p.id === input.id)
    if (input.id && !old) throw new ChatError('未找到可修改的本地配置。',404)
    let next, selected
    if (input.remove && old) next = saved.filter(p => p !== old)
    else {
      if (!old && saved.length >= 24) throw new ChatError('最多保存 24 个配置。')
      // Reusing a key is only allowed with the originally selected destination.
      const source = old || saved.find(p => p.id === input.reuse)
      if (source && (source.kind !== input.kind || (source.kind === 'relay' && relayBase(input.base, { allowLocal }) !== source.base))) {
        throw new ChatError('切换服务商或地址需另建配置，不能复用已有密钥。')
      }
      if (old && old.purpose !== input.purpose) throw new ChatError('请另建配置切换用途。')
      selected = connection({ ...input, key:input.key || source?.key }, old?.id, true, { allowLocal })
      if (!allowLocal && selected.kind === 'relay') await assertPublicRelay(selected.base)
      next = [...saved.filter(p => p !== old), selected]
    }
    writing = true
    try {
      writeProfiles(directory, targetDir, file, next, scope)
      saved = next
      return { models:publicModels(all()), id:selected?.id }
    } catch (e) {
      if (e instanceof ChatError) throw e
      throw new ChatError('保存模型配置失败，请检查项目目录权限。',500)
    } finally { writing = false }
  }
  return { all, change }
}

export async function openUserConnections(directory) {
  const ownerStore = await openConnections(directory, { allowLocal: true })
  const memberStores = new Map()
  async function forUser(user) {
    if (!user || user.role === 'owner' || user.userId === 'owner') return ownerStore
    const id = user.userId
    if (!/^u_[a-f0-9]{16}$/.test(id)) throw new ChatError('无效的用户标识。', 403)
    if (!memberStores.has(id)) {
      const targetDir = join(directory, 'profiles')
      const file = join(targetDir, `${id}.bin`)
      const loading = openConnections(directory, { file, targetDir, scope: id, allowLocal: false })
        .catch(err => { memberStores.delete(id); throw err })
      memberStores.set(id, loading)
    }
    return memberStores.get(id)
  }
  return { forUser, owner: ownerStore }
}
