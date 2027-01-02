import { api } from './session.js'
import { defaultClock, formatClock } from '../world-clock.mjs'

async function requestJson(path, { method = 'GET', body, signal } = {}) {
  const res = await api(path, {
    method,
    cache: 'no-store',
    signal,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  let payload = null
  try { payload = await res.json() } catch { /* ignore */ }
  if (!res.ok) {
    const err = new Error(payload?.error || `请求失败（${res.status}）`)
    err.status = res.status
    throw err
  }
  return payload
}

export const fetchSync = (worldId = '') =>
  requestJson(worldId ? `/api/sync?worldId=${encodeURIComponent(worldId)}` : '/api/sync')

export const saveServerPrefs = (patch, expectedRevision) =>
  requestJson('/api/prefs', { method: 'PUT', body: { ...patch, ...(expectedRevision !== undefined ? { expectedRevision } : {}) } })

export const saveServerTemplate = template =>
  requestJson('/api/templates', { method: 'POST', body: template })

export const deleteServerTemplate = id =>
  requestJson(`/api/templates/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const fetchWorlds = () => requestJson('/api/worlds')

export const fetchWorld = id => requestJson(`/api/worlds/${encodeURIComponent(id)}`)

export const createServerWorld = input =>
  requestJson('/api/worlds', { method: 'POST', body: input })

export const importServerWorldPack = pack =>
  requestJson('/api/worlds/import', { method: 'POST', body: { pack } })

export const deleteServerWorld = id =>
  requestJson(`/api/worlds/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const applyServerWorldOps = (worldId, ops, expectedRevision) =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/ops`, {
    method: 'POST',
    body: { ops, ...(expectedRevision !== undefined ? { expectedRevision } : {}) },
  })

export const commitServerTurn = (worldId, sceneId, payload) =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/scenes/${encodeURIComponent(sceneId)}/turn`, {
    method: 'POST',
    body: payload,
  })

export const undoServerTurn = (worldId, sceneId, payload = {}) =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/scenes/${encodeURIComponent(sceneId)}/undo`, {
    method: 'POST',
    body: payload,
  })

export const replaceServerLast = (worldId, sceneId, payload) =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/scenes/${encodeURIComponent(sceneId)}/replace-last`, {
    method: 'POST',
    body: payload,
  })

export const restoreServerVersion = (worldId, sceneId, payload = {}) =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/scenes/${encodeURIComponent(sceneId)}/restore-version`, {
    method: 'POST',
    body: payload,
  })

export const callServerGod = (worldId, payload, signal) =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/agent`, {
    method: 'POST',
    body: payload,
    signal,
  })

export const callWorldAgent = callServerGod

export const clearServerDirector = worldId =>
  requestJson(`/api/worlds/${encodeURIComponent(worldId)}/director/clear`, {
    method: 'POST',
    body: {},
  })

export const fetchAgentHistory = () => requestJson('/api/agent/history')

export const uploadAgentImage = payload =>
  requestJson('/api/agent/upload', { method: 'POST', body: payload })

export const callCreatorAgent = (payload, signal) =>
  requestJson('/api/agent/chat', { method: 'POST', body: payload, signal })

export const applyAgentProposal = payload =>
  requestJson('/api/agent/apply', { method: 'POST', body: payload })

export const dismissAgentProposal = payload =>
  requestJson('/api/agent/dismiss', { method: 'POST', body: payload })

export const clearAgentHistory = () =>
  requestJson('/api/agent/clear', { method: 'POST', body: {} })

export const listServerArt = ({ worldId, sceneId, ownerId } = {}) => {
  const q = new URLSearchParams()
  if (worldId) q.set('worldId', worldId)
  if (sceneId) q.set('sceneId', sceneId)
  if (ownerId) q.set('ownerId', ownerId)
  const qs = q.toString()
  return requestJson(qs ? `/api/art?${qs}` : '/api/art')
}

export const saveServerArt = payload =>
  requestJson('/api/art', { method: 'POST', body: payload })

export const updateServerArt = (id, patch) =>
  requestJson(`/api/art/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })

export const deleteServerArt = id =>
  requestJson(`/api/art/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const exportServerBackup = () => requestJson('/api/backup')

export const importServerBackup = bundle =>
  requestJson('/api/backup/import', { method: 'POST', body: bundle })

export const migrateLegacyToServer = bundle =>
  requestJson('/api/migrate-legacy', { method: 'POST', body: bundle })

/**
 * Create a local-only preview world when clicking a role on Discover.
 * Nothing is written to SQLite until the user sends a message or saves an edit.
 */
export function createPreviewWorld(character) {
  const worldId = `preview-${crypto.randomUUID()}`
  const sceneId = `scene-${crypto.randomUUID()}`
  const charId = character.id || crypto.randomUUID()
  const clock = defaultClock()
  const now = Date.now()
  const ch = {
    id: charId,
    worldId,
    kind: 'main',
    templateId: character.id || '',
    name: character.name,
    subtitle: character.subtitle || '',
    image: character.image || '/portraits/mio.webp',
    position: character.position || '50% 30%',
    appearance: character.appearance || '',
    persona: character.persona,
    greeting: character.greeting || '',
    tags: character.tags || ['日常陪伴'],
    feature: character.feature || '',
    suggestions: character.suggestions || [],
    voiceSamples: character.voiceSamples || [],
    activity: '',
    config: {
      replyLength: 'medium',
      actionFreq: 'normal',
      allowThoughts: true,
      proactivity: 'medium',
      improv: 'medium',
      multiBubble: false,
      customPrompt: '',
    },
    createdAt: now,
    updatedAt: now,
  }
  const opening = character.greeting
    ? [{ id: crypto.randomUUID(), sceneId, channel: 'main', seq: 1, role: 'assistant', author: charId, speaker: character.name, content: character.greeting, visibleTo: [charId], opening: true, createdAt: now }]
    : []
  return {
    id: worldId,
    previewOnly: true,
    templateId: character.id || '',
    name: character.name,
    genre: character.tags?.[0] || '自由世界',
    premise: '',
    rules: '',
    playerProfile: {},
    clock: { ...clock, label: formatClock(clock) },
    settings: {},
    activeSceneId: sceneId,
    directorNotes: '',
    revision: 0,
    createdAt: now,
    updatedAt: now,
    characters: [ch],
    relations: [],
    scenes: [{
      id: sceneId,
      worldId,
      kind: 'dynamic',
      title: character.name,
      location: '',
      description: '',
      presentIds: [charId],
      settings: {
        autoAdvance: true,
        allowEntryLeave: true,
        allowNpcSpawn: false,
        speechMode: 'smart',
        maxSpeakers: 2,
        soloMode: false,
        extraPrompt: '',
      },
      wallpaperId: '',
      summary: '',
      summaryThrough: 0,
      tempDirection: '',
      lastUndoableTurnId: '',
      legacyBranch: '',
      revision: 0,
      createdAt: now,
      updatedAt: now,
    }],
    memories: [],
    messagesByScene: { [sceneId]: opening },
    directorMessages: [],
  }
}

/**
 * Inspect browser IndexedDB without creating or modifying it, to offer
 * one-click migration of pre-upgrade local chats into server SQLite.
 */
export async function detectLegacyIndexedDb(user) {
  if (typeof indexedDB === 'undefined') return null
  const isOwner = !user || user.role === 'owner' || user.id === 'owner'
  const dbName = isOwner ? 'echo.studio' : `echo.studio.u.${user.id}`
  try {
    if (typeof indexedDB.databases === 'function') {
      const list = await indexedDB.databases()
      if (!list.some(d => d.name === dbName)) return null
    }
    const bundle = await readLegacyIndexedDb(dbName)
    if (!bundle) return null
    const threads = Array.isArray(bundle.state?.threads) ? bundle.state.threads : []
    const custom = Array.isArray(bundle.state?.custom) ? bundle.state.custom : []
    const art = Array.isArray(bundle.art) ? bundle.art : []
    const hasHuideng = Boolean(bundle.state?.worlds?.huideng?.events?.length || Object.keys(bundle.state?.worlds?.huideng?.chats || {}).length)
    if (!threads.length && !custom.length && !art.length && !hasHuideng) return null
    return {
      dbName,
      threadCount: threads.length,
      customCount: custom.length,
      artCount: art.length,
      hasHuideng,
      bundle,
    }
  } catch {
    return null
  }
}

function readLegacyIndexedDb(dbName) {
  return new Promise(resolve => {
    let created = false
    const req = indexedDB.open(dbName)
    req.onupgradeneeded = () => {
      created = true
      req.transaction?.abort()
    }
    req.onerror = () => resolve(null)
    req.onsuccess = () => {
      const conn = req.result
      if (created || !conn.objectStoreNames.contains('state')) {
        conn.close()
        resolve(null)
        return
      }
      const stores = conn.objectStoreNames.contains('art') ? ['state', 'art'] : ['state']
      const tx = conn.transaction(stores, 'readonly')
      const stateReq = tx.objectStore('state').get('current')
      const artReq = stores.includes('art') ? tx.objectStore('art').getAll() : null
      tx.oncomplete = () => {
        conn.close()
        const state = stateReq.result
        if (!state) return resolve(null)
        resolve({ format: 'echo-backup', version: 1, state, art: artReq?.result || [] })
      }
      tx.onerror = () => { conn.close(); resolve(null) }
    }
  })
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
