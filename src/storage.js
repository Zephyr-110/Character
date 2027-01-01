import { api } from './session.js'
import { roster } from './characters.js'
import { resolveMentions } from './mentions.js'
import { previewMessageText } from './message-format.js'

const storageKey = 'echo.chat.v1'
let storageScope = { dbName: 'echo.studio', legacyMigrate: true, defaultNickname: '漫游者' }
let database

export function configureStorage(user) {
  const isOwner = !user || user.role === 'owner' || user.id === 'owner'
  const dbName = isOwner ? 'echo.studio' : `echo.studio.u.${user.id}`
  const defaultNickname = !isOwner && user?.username ? user.username.slice(0, 24) : '漫游者'
  if (storageScope.dbName !== dbName && database) {
    database.then(conn => conn.close()).catch(() => {})
    database = null
  }
  storageScope = { dbName, legacyMigrate: isOwner, defaultNickname }
}

function db() {
  if (!database) {
    const targetName = storageScope.dbName
    database = new Promise((resolve, reject) => {
      const req = indexedDB.open(targetName, 1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore('state')
        const art = req.result.createObjectStore('art', { keyPath: 'id' })
        art.createIndex('thread', 'thread')
        art.createIndex('owner', 'owner')
      }
      req.onerror = () => reject(req.error)
      req.onsuccess = () => resolve(req.result)
    })
  }
  return database
}

async function transaction(store, mode, operation) {
  const connection = await db()
  return new Promise((resolve, reject) => {
    const tx = connection.transaction(store, mode)
    const req = operation(tx.objectStore(Array.isArray(store) ? store[0] : store), tx)
    tx.oncomplete = () => resolve(req?.result)
    tx.onabort = () => reject(tx.error)
  })
}

export async function load() {
  const initial = { custom: [], favorites: [], threads: [], nickname: storageScope.defaultNickname, provider: '', memory: 16 }
  const saved = await transaction('state', 'readonly', s => s.get('current'))
  if (saved) return { ...initial, ...saved }
  const raw = storageScope.legacyMigrate ? localStorage.getItem(storageKey) : null
  const data = raw ? { ...initial, ...JSON.parse(raw) } : initial
  if (['qwen', 'openai', 'relay', 'deepseek'].includes(data.provider)) data.provider = ''
  // A second tab may have finished migration between the read and this transaction.
  return saveChanges(data, data)
}

export async function exportLocalBackup() {
  const [state, art] = await Promise.all([
    load(),
    transaction('art', 'readonly', s => s.getAll()),
  ])
  return { format: 'echo-backup', version: 1, exportedAt: Date.now(), state, art: art || [] }
}

export async function importLocalBackup(payload, validModels = null) {
  const isWrapped = payload?.format === 'echo-backup' && payload.state && typeof payload.state === 'object'
  const rawState = isWrapped ? payload.state : payload
  if (!rawState || typeof rawState !== 'object' || !Array.isArray(rawState.threads) || !Array.isArray(rawState.custom)) {
    throw Error('备份文件格式无效，请选择 Echo 导出的 JSON 备份。')
  }
  const initial = { custom: [], favorites: [], threads: [], nickname: storageScope.defaultNickname, provider: '', memory: 16 }
  const keepModel = (id, purpose) => !validModels ? (id || '') : (validModels.some(m => m.id === id && m.purpose === purpose) ? id : '')
  const imageProvider = keepModel(rawState.imageProvider, 'image')
  const nextState = {
    ...initial,
    ...rawState,
    provider: keepModel(rawState.provider, 'text'),
    memoryProvider: keepModel(rawState.memoryProvider, 'text'),
    promptProvider: keepModel(rawState.promptProvider, 'text'),
    imageProvider,
    vectorProvider: keepModel(rawState.vectorProvider, 'vector'),
    autoArt: !!imageProvider && !!rawState.autoArt,
    custom: Array.isArray(rawState.custom) ? rawState.custom : [],
    favorites: Array.isArray(rawState.favorites) ? rawState.favorites : [],
    threads: Array.isArray(rawState.threads) ? rawState.threads : [],
  }
  const rawArt = isWrapped && Array.isArray(payload.art)
    ? payload.art.filter(item => item && typeof item.id === 'string' && typeof item.image === 'string')
    : null
  const connection = await db()
  return new Promise((resolve, reject) => {
    const tx = connection.transaction(rawArt ? ['state', 'art'] : 'state', 'readwrite')
    const stateStore = tx.objectStore('state')
    const req = stateStore.get('current')
    let saved, failure
    req.onsuccess = () => {
      try {
        const revision = (req.result?.revision || 0) + 1
        saved = { ...nextState, revision }
        stateStore.put(saved, 'current')
        if (rawArt) {
          const artStore = tx.objectStore('art')
          artStore.clear()
          for (const item of rawArt) artStore.put(item)
        }
      } catch (err) { failure = err; tx.abort() }
    }
    tx.oncomplete = () => resolve(saved)
    tx.onabort = () => reject(failure || tx.error)
  })
}

const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b)
function checkWrite(old, current, next) {
  if (!equal(old,current) && !equal(next,current)) throw new Error('另一页已修改同一条记录', { cause:'conflict' })
}

// Apply only this action, not the entire snapshot of the tab that initiated it.
// A stale favorite must never roll back a new message, role or another favorite.
export function mergeChanges(before, after, stored) {
  const merged = { ...stored }
  for (const key of Object.keys(after)) {
    const old = before[key], value = after[key]
    if (old === value || key === 'revision') continue
    if (key === 'favorites') {
      const added = value.filter(id => !old.includes(id))
      const removed = old.filter(id => !value.includes(id))
      merged[key] = [...added, ...stored[key].filter(id => !removed.includes(id) && !added.includes(id))]
    } else if (key === 'threads' || key === 'custom') {
      const original = new Map(old.map(row => [row.id,row]))
      const changes = new Map(value.map(row => [row.id,row]))
      const current = new Map(stored[key].map(row => [row.id,row]))
      for (const row of old) {
        if (changes.get(row.id) === row) continue
        checkWrite(row,current.get(row.id),changes.get(row.id))
        if (!changes.has(row.id)) current.delete(row.id)
      }
      const changed = value.filter(row => original.get(row.id) !== row)
      for (const row of changed) current.delete(row.id)
      merged[key] = [...changed,...current.values()]
    } else {
      checkWrite(old, stored[key], value)
      merged[key] = value
    }
  }
  // A role deletion racing with a new conversation must not orphan that thread.
  if (before.custom!==after.custom || before.threads!==after.threads) {
    const ids=new Set([...roster,...merged.custom].map(c=>c.id))
    if (merged.threads.some(t => (t.owner && !ids.has(t.owner)) || t.group?.ids.some(id => !ids.has(id)))) {
      throw new Error('角色已在另一页发生变化',{cause:'conflict'})
    }
  }
  return merged
}

// Read, merge and delete affected albums inside ONE serialized IndexedDB write.
export async function saveChanges(before, after, removedThreads=[]) {
  const connection=await db()
  return new Promise((resolve,reject)=>{
    const tx=connection.transaction(removedThreads.length ? ['state','art'] : 'state','readwrite')
    const store=tx.objectStore('state'), req=store.get('current')
    let saved, failure
    req.onsuccess=()=>{
      try {
        const current=req.result
        if (current && before===after) { saved=current; return }
        const revision=current?.revision || 0
        const value=!current || revision===(before.revision || 0) ? after : mergeChanges(before,after,current)
        saved={...value,revision:revision+1}
        for (const id of removedThreads) clearAlbum(tx.objectStore('art'),id)
        store.put(saved,'current')
      } catch (err) { failure=err; tx.abort() }
    }
    tx.oncomplete=()=>resolve(saved)
    tx.onabort=()=>reject(failure || tx.error)
  })
}

export const storePicture=picture=>transaction('art','readwrite',s=>s.put(picture))
export const deletePicture=id=>transaction('art','readwrite',s=>s.delete(id))
export const albumCount=id=>transaction('art','readonly',s=>s.index('thread').count(id))
export const pictures=(index,id)=>transaction('art','readonly',s=>s.index(index).getAll(id))

// Apply a completed write to a loaded album without reading all image data again.
export function updateAlbum(rows, picture, removed = false) {
  if (removed) return rows.filter(p => p.id !== picture.id)
  const index = rows.findIndex(p => p.id === picture.id)
  if (index < 0) return [...rows, picture]
  const next = [...rows]
  next[index] = picture
  return next
}

function clearAlbum(store,thread) {
  const request=store.index('thread').openKeyCursor(thread)
  request.onsuccess=()=>{
    const cursor=request.result
    if (cursor) { store.delete(cursor.primaryKey); cursor.continue() }
  }
}

export function newThread(c) {
  return { id: crypto.randomUUID(), owner: c.id, time: Date.now(),
    messages: [{ role: 'assistant', content: c.greeting }] }
}

export function chatProfile(t, characters) {
  if (Array.isArray(t.castPreview) && t.castPreview.length) {
    const resolved = t.castPreview.map(m => {
      const tpl = characters.find(c => c.id === m.templateId || c.id === m.id)
      return tpl ? { ...tpl, ...m, image: m.image || tpl.image, position: m.position || tpl.position } : { tags: ['自由世界'], subtitle: '', ...m }
    })
    if (resolved.length === 1 && !t.group) return resolved[0]
    return {
      id: t.id,
      name: t.title || t.group?.name || resolved[0]?.name || '世界',
      members: resolved,
      tags: ['群聊'],
      subtitle: resolved.map(c => c.name).join('、'),
    }
  }
  if (!t.group) return characters.find(c => c.id === t.owner)
  const members = t.group.ids.map(id => characters.find(c => c.id === id)).filter(Boolean)
  return { id:t.id, name:t.group.name, members, tags:['群聊'], subtitle:members.map(c => c.name).join('、') }
}

export function preview(t, options) {
  const m = t.messages.at(-1)
  if (!m) return t.group?.scene || '邀请大家说点什么吧'
  return (m.speaker ? `${m.speaker}：` : '') + previewMessageText(m.content, options)
}

export function groupQueue(members, text, target) {
  if (target) return members.filter(m => m.id === target)
  return resolveMentions(members,text).mentions
}

export function historyFor(messages, memory, group, through=0) {
  // Manual compression may cover more than the fixed history window. Keep
  // the last input for regeneration, and the original solo greeting.
  const start = Math.max(0,messages.length-memory,Math.min(through,messages.length-1))
  const recent = messages.slice(start)
  if (!group && start>0) recent.unshift(messages[0])
  return recent.map(({ role, content, speaker, author, visibleTo }) => ({
    role,
    content,
    ...(speaker ? { speaker } : {}),
    ...(author ? { author } : {}),
    ...(Array.isArray(visibleTo) ? { visibleTo } : {}),
  }))
}

/**
 * Turn-based history selector for Unified Worlds (eliminates context gaps):
 * - When `autoMemory` is enabled, carries ALL unarchived messages from `through`
 *   onward so the window grows naturally from retainTurns (16) up to threshold (24)
 *   before compressing the oldest turns.
 * - When `autoMemory` is disabled, retains the latest `retainTurns` complete
 *   dialogue turns (plus any in-flight user message) without dropping mid-turn messages.
 */
export function historyForTurns(messages, {
  retainTurns = 16,
  through = 0,
  autoMemory = false,
  keepOpening = true,
  maxMessages = 240,
} = {}) {
  if (!Array.isArray(messages) || !messages.length) return []
  const baseStart = Math.max(0, Math.min(through, messages.length - 1))
  let start = baseStart

  // Collect turn boundaries from baseStart onward
  const turnStarts = []
  for (let i = baseStart; i < messages.length; i++) {
    if (messages[i]?.role === 'user') turnStarts.push(i)
  }

  if (!autoMemory && turnStarts.length > retainTurns) {
    const lastIsPendingUser = messages.at(-1)?.role === 'user'
    const keepCount = lastIsPendingUser ? retainTurns + 1 : retainTurns
    if (turnStarts.length > keepCount) {
      start = turnStarts[turnStarts.length - keepCount]
    }
  }

  const opening = keepOpening && start > 0 && messages[0]?.opening ? messages[0] : null
  const cap = Math.max(1, maxMessages - (opening ? 1 : 0))
  if (messages.length - start > cap) {
    const minIndex = messages.length - cap
    // Prefer trimming on a whole turn boundary when possible
    const boundary = turnStarts.find(idx => idx >= minIndex)
    start = boundary !== undefined ? boundary : minIndex
  }

  const recent = messages.slice(start)
  if (opening) recent.unshift(opening)
  return recent.map(({ role, content, speaker, author, visibleTo }) => ({
    role,
    content,
    ...(speaker ? { speaker } : {}),
    ...(author ? { author } : {}),
    ...(Array.isArray(visibleTo) ? { visibleTo } : {}),
  }))
}

export async function requestChat({
  character, nickname, provider, messages, memory, group, context, summaryKnowers, through,
  autoMemory, turnBased,
  world, playerProfile, clock, scene, characterConfig, sceneConfig,
  worldMemories, memoriesRanked, relations, direction, tempDirection, turnTarget, availableCast,
}, signal, update) {
  const { id, name, persona, voiceSamples, activity } = character
  const isMulti = Boolean(group || scene?.multi)
  const useTurns = Boolean(turnBased || world)
  const selectedMessages = useTurns
    ? historyForTurns(messages, { retainTurns: memory || 16, through: through || 0, autoMemory: Boolean(autoMemory), keepOpening: !isMulti })
    : historyFor(messages, memory, isMulti, through)
  return streamText({
    character: { id, name, persona, ...(voiceSamples ? { voiceSamples } : {}), ...(activity ? { activity } : {}) },
    nickname,
    provider,
    group,
    context,
    ...(summaryKnowers !== undefined ? { summaryKnowers } : {}),
    messages: selectedMessages,
    ...(world ? { world } : {}),
    ...(playerProfile ? { playerProfile } : {}),
    ...(clock ? { clock } : {}),
    ...(scene ? { scene } : {}),
    ...(characterConfig ? { characterConfig } : {}),
    ...(sceneConfig ? { sceneConfig } : {}),
    ...(worldMemories ? { worldMemories } : {}),
    ...(memoriesRanked ? { memoriesRanked: true } : {}),
    ...(relations ? { relations } : {}),
    ...(direction ? { direction } : {}),
    ...(tempDirection ? { tempDirection } : {}),
    ...(turnTarget ? { turnTarget } : {}),
    ...(availableCast ? { availableCast } : {}),
  }, signal, update)
}

export async function post(endpoint,payload,signal) {
  const response=await api('/api/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal})
  const result=await response.json()
  if(!response.ok) throw Error(result.error || '服务异常，请重试。')
  return result
}

export async function streamText(payload,signal,update=()=>{}) {
  const res = await api('/api/chat', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw Error((await res.json()).error || '连接失败，请重试。')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '', text = '', finished = false
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    const lines = (buffer + value).split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      if (!line.trim()) continue
      const item = JSON.parse(line)
      if (item.error) throw Error(item.error)
      if (item.done) {
        finished = true
        continue
      }
      text += item.text
      update(text)
    }
  }
  if (finished) return text
  throw Error('连接已中断，点击重试。')
}

export const avatarFrom=file=>resizeImage(file,true)
export const referenceFrom=file=>resizeImage(file,false)
async function resizeImage(file,avatar) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024) {
    throw Error('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。')
  }
  const bitmap = await createImageBitmap(file)
  const {width,height}=bitmap
  const size = Math.min(width,height)
  const scale = Math.min(1,1024/Math.max(width,height))
  const canvas = document.createElement('canvas')
  canvas.width = avatar ? 560 : Math.max(1,Math.round(width*scale))
  canvas.height = avatar ? 560 : Math.max(1,Math.round(height*scale))
  const ctx=canvas.getContext('2d')
  if(avatar) ctx.drawImage(bitmap,(width-size)/2,(height-size)/2,size,size,0,0,560,560)
  else ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
  bitmap.close()
  return canvas.toDataURL('image/webp', .82)
}

export function blankCharacter() {
  return { name: '', subtitle: '', persona: '', greeting: '', tags: ['日常陪伴'], image: roster[0].image }
}
