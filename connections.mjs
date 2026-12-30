import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeRelay } from './relay.mjs'

export class ChatError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const services = {
  deepseek: { name:'DeepSeek', base:'https://api.deepseek.com', model:'deepseek-flash',
    options:{ thinking:{ type:'disabled' } } },
  qwen: { name:'通义千问', base:'https://dashscope.aliyuncs.com/compatible-mode/v1', model:'qwen-plus',
    options:{ enable_thinking:false } },
  openai: { name:'OpenAI', base:'https://api.openai.com/v1', model:'gpt-5.4-mini' },
}

export function relayBase(value) {
  const base = normalizeRelay(value)
  if (!base) throw new ChatError('请输入可信的 HTTPS 中转地址，不含账号、查询参数或片段。本机回环地址可用 HTTP。')
  return base
}

function clean(value, max, message) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/.test(value)) throw new ChatError(message)
  return value.trim()
}

export function connection(input, id = randomUUID(), managed = true) {
  const { kind, base, key, model, name, purpose='text' } = input
  const relay = kind === 'relay'
  if (!['text','image','vector'].includes(purpose) || (purpose !== 'text' && !relay && kind !== 'openai')) throw new ChatError('请选择兼容该用途的接口。')
  if (!relay && !Object.hasOwn(services, kind)) throw new ChatError('请选择服务商。')
  const service = relay ? {name:'自定义中转',base:relayBase(base)} : services[kind]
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

// Only the operation is in the command line. Profile data travels through private pipes.
function protect(bytes, decrypt = false) {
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

export async function openConnections(directory) {
  const file = join(directory,'profiles.bin')
  let saved = [], locked = false, writing = false
  if (existsSync(file)) {
    try {
      const decoded = await protect(readFileSync(file), true)
      saved = JSON.parse(decoded.toString('utf8')).map(p => connection(p,p.id))
    } catch {
      locked = true
      console.warn('Echo：已保留无法在当前账户解锁的模型配置。')
    }
  }
  const all = () => [...saved]
  async function change(input) {
    if (locked) throw new ChatError('已有配置无法解密，请使用原 Windows 用户启动。', 409)
    if (writing) throw new ChatError('正在保存其他配置，请稍后重试。',409)
    const old = saved.find(p => p.id === input.id)
    if (input.id && !old) throw new ChatError('未找到可修改的本地配置。',404)
    let next, selected
    if (input.remove && old) next = saved.filter(p => p !== old)
    else {
      if (!old && saved.length >= 24) throw new ChatError('最多保存 24 个配置。')
      // Reusing a key is only allowed with the originally selected destination.
      const source = old || saved.find(p => p.id === input.reuse)
      if (source && (source.kind !== input.kind || (source.kind === 'relay' && relayBase(input.base) !== source.base))) {
        throw new ChatError('切换服务商或地址需另建配置，不能复用已有密钥。')
      }
      if (old && old.purpose !== input.purpose) throw new ChatError('请另建配置切换用途。')
      selected = connection({ ...input, key:input.key || source?.key }, old?.id)
      next = [...saved.filter(p => p !== old), selected]
    }
    writing = true
    try {
      const bytes = await protect(Buffer.from(JSON.stringify(next)))
      mkdirSync(directory, { recursive:true })
      const temp = join(directory, `${randomUUID()}.tmp`)
      writeFileSync(temp, bytes, {flag:'wx'})
      renameSync(temp, file)
      saved = next
      return { models:publicModels(all()), id:selected?.id }
    } catch (e) {
      if (e instanceof ChatError) throw e
      throw new ChatError('保存模型配置失败，请检查项目目录权限。',500)
    } finally { writing = false }
  }
  return { all, change }
}
