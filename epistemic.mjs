// Shared epistemic isolation, thought stripping, multi-bubble parsing,
// and optional inline state-directive helpers used by both server & client.

export const STATE_MARKER = '<<<ECHO_STATE>>>'
export const BUBBLE_DELIMITER = '|||'

/**
 * Remove all `〔...〕` thought blocks (including any unclosed trailing `〔...`)
 * and collapse dangling blank lines left behind.
 */
export function stripThoughts(text = '') {
  const source = String(text ?? '')
  if (!source.includes('〔')) return source
  let out = ''
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '〔') {
      const end = source.indexOf('〕', i + 1)
      if (end === -1) break
      i = end
      continue
    }
    out += source[i]
  }
  return out
    .replace(/[ \t]+\r?\n/g, '\n')
    .replace(/\r?\n{3,}/g, '\n\n')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '')
    .trim()
}

export function isMessageVisibleTo(message, charId) {
  if (!charId) return true
  const list = message?.visibleTo
  if (!Array.isArray(list) || !list.length) return true
  return list.includes('*') || list.includes(charId)
}

export function isAuthoredByCharacter(message, { charId, charName }) {
  if (message?.role !== 'assistant') return false
  if (message.author && charId) return message.author === charId
  if (!message.author && charName) {
    if (!message.speaker) return true
    return message.speaker === charName
  }
  return false
}

/**
 * Enforce physical presence (`visibleTo`) and cognitive thought boundaries
 * (`〔...〕`) at the data layer before messages ever reach any LLM prompt.
 *
 * - `god`: full world visibility (strictly scoped to one world upstream).
 * - `public`: strips ALL thoughts from ALL speakers (narrator, director, memory).
 * - `character`: drops unseen messages; strips thoughts from the player and every
 *   other character while preserving this character's own past thoughts.
 */
export function sanitizeMessageForAudience(message, audience = { kind: 'public' }) {
  if (!message || typeof message.content !== 'string') return null
  if (audience.kind === 'god') return message

  const cleanContent = stripControlBlock(message.content)

  if (audience.kind === 'public') {
    const text = stripThoughts(cleanContent)
    if (!text) return null
    return { ...message, content: text }
  }

  // audience.kind === 'character'
  if (!isMessageVisibleTo(message, audience.charId)) return null

  if (isAuthoredByCharacter(message, audience)) {
    const own = cleanContent.trim()
    return own ? { ...message, content: own } : null
  }

  const visible = stripThoughts(cleanContent)
  if (!visible) {
    // Player wrote ONLY an inner thought (`〔...〕`) without speaking aloud:
    // keep the turn structure intact without leaking a single character of it.
    if (message.role === 'user' && cleanContent.trim()) {
      return { ...message, content: '（沉默，没有开口）' }
    }
    return null
  }
  return { ...message, content: visible }
}

export function sanitizeHistoryForAudience(messages = [], audience = { kind: 'public' }) {
  const out = []
  for (const msg of messages) {
    const cleaned = sanitizeMessageForAudience(msg, audience)
    if (cleaned) out.push(cleaned)
  }
  return out
}

/**
 * Filter messages to ONLY those witnessed by EVERY character in `presentIds`,
 * stripping all thoughts and hidden control blocks. Any historical private chat
 * unseen by all (or some) currently present characters is completely excluded.
 */
export function filterMessagesVisibleToAll(messages = [], presentIds = []) {
  const ids = Array.isArray(presentIds) ? presentIds.filter(Boolean) : []
  const out = []
  for (const msg of messages) {
    if (!msg || typeof msg.content !== 'string') continue
    if (ids.length && !ids.every(id => isMessageVisibleTo(msg, id))) continue
    const cleaned = sanitizeMessageForAudience(msg, { kind: 'public' })
    if (cleaned) out.push(cleaned)
  }
  return out
}

export function isAudienceAllowed(knowers, charId) {
  if (!charId) return true
  if (!Array.isArray(knowers)) return true
  if (!knowers.length) return false
  return knowers.includes('*') || knowers.includes(charId)
}

/**
 * Filter world memories strictly by `knowers` and project this character's
 * personal belief/attitude when an event has multiple viewpoints.
 */
export function filterMemoriesForCharacter(memories = [], charId) {
  if (!Array.isArray(memories) || !memories.length) return []
  const result = []
  for (const mem of memories) {
    if (!mem || mem.status === 'retracted') continue
    if (!isAudienceAllowed(mem.knowers, charId)) continue
    const belief = charId && mem.beliefs && typeof mem.beliefs === 'object'
      ? mem.beliefs[charId]
      : undefined
    result.push(belief ? { ...mem, personalView: belief } : mem)
  }
  return result
}

function queryTerms(text) {
  const s = stripThoughts(String(text || '')).toLowerCase()
  return new Set([
    ...(s.match(/[a-z0-9]{2,}/g) || []),
    ...Array.from(s.matchAll(/(?=([\p{Script=Han}]{2}))/gu), m => m[1]),
  ])
}

/**
 * Rank already-authorized world memories by relevance to a thought-stripped query
 * (or optional embedding cosine scores), always keeping `locked` memories first.
 */
export function rankMemoriesForQuery(memories = [], query = '', { scores, limit } = {}) {
  if (!Array.isArray(memories) || !memories.length) return []
  const locked = []
  const unlocked = []
  for (const m of memories) {
    if (m?.locked) locked.push(m)
    else if (m) unlocked.push(m)
  }
  const keys = queryTerms(query)
  const scored = unlocked.map((mem, i) => {
    let score = 0
    if (Array.isArray(scores) && Number.isFinite(scores[i])) {
      score = scores[i]
    } else if (keys.size > 0) {
      const memText = `${mem.content || ''} ${mem.personalView || ''}`
      for (const k of queryTerms(memText)) {
        if (keys.has(k)) score++
      }
    }
    return { mem, score, updatedAt: Number(mem.updatedAt || mem.createdAt || 0), i }
  })
  scored.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.i - b.i)
  const picked = Number.isFinite(limit) && limit > 0 ? scored.slice(0, limit).map(x => x.mem) : scored.map(x => x.mem)
  return [...locked, ...picked]
}

/**
 * Determine programmatically (0 LLM calls) whether present speakers have any
 * epistemic asymmetry (private secrets, divergent knowers/beliefs, restricted
 * scene summaries, unseen messages, or character-private thoughts). When true,
 * multi-character turns MUST use isolated per-character requests rather than
 * single-call ensemble.
 */
export function hasEpistemicDivergence(presentIds = [], messages = [], memories = [], summaryKnowers = null) {
  if (!Array.isArray(presentIds) || presentIds.length < 2) return false
  if (Array.isArray(summaryKnowers) && !summaryKnowers.includes('*')) {
    const summaryKnownCount = presentIds.filter(id => summaryKnowers.includes(id)).length
    if (summaryKnownCount > 0 && summaryKnownCount < presentIds.length) return true
  }
  for (const mem of memories) {
    if (!mem || mem.status === 'retracted') continue
    const knownCount = presentIds.filter(id => isAudienceAllowed(mem.knowers, id)).length
    if (mem.scope === 'secret' && knownCount > 0) return true
    if (mem.beliefs && typeof mem.beliefs === 'object') {
      const presentBeliefs = presentIds.filter(id => Boolean(mem.beliefs[id]))
      if (presentBeliefs.length > 0 || Object.keys(mem.beliefs).length > 1) return true
    }
    if (knownCount > 0 && knownCount < presentIds.length) return true
  }
  for (const msg of messages) {
    if (Array.isArray(msg?.visibleTo) && msg.visibleTo.length && !msg.visibleTo.includes('*')) {
      const seenCount = presentIds.filter(id => msg.visibleTo.includes(id)).length
      if (seenCount > 0 && seenCount < presentIds.length) return true
      if (seenCount === 0) continue
    }
    if (msg?.role === 'assistant' && typeof msg.content === 'string' && msg.content.includes('〔')) {
      return true
    }
  }
  return false
}

/**
 * Format multi-character history as natural screenplay/dialogue lines instead
 * of a raw JSON array (which pushes models toward stiff, report-like prose).
 */
export function formatDialogueTranscript(messages = [], { nickname = '玩家', fallbackName = '角色' } = {}) {
  return messages.map(m => {
    const speaker = m.role === 'user'
      ? nickname
      : m.speaker === '旁白'
        ? '旁白'
        : m.speaker || fallbackName
    const body = String(m.content || '').replace(/\s*\|\|\|\s*/g, '\n').trim()
    return body ? `${speaker}：${body}` : ''
  }).filter(Boolean).join('\n')
}

/**
 * Split multi-bubble responses (`|||`) into clean individual bubbles while
 * keeping legacy messages untouched.
 */
export function splitMultiBubbles(text = '') {
  const source = stripControlBlock(String(text ?? ''))
  if (!source.includes(BUBBLE_DELIMITER)) return source ? [source] : []
  const parts = source.split(/\s*\|\|\|\s*/).map(s => s.trim()).filter(Boolean)
  return parts.length ? parts : [source]
}

/**
 * Strip completed or partially-streamed inline state directive blocks so
 * hidden world-state JSON never flickers inside a visible chat bubble.
 */
export function stripControlBlock(text = '', { streaming = false } = {}) {
  const source = String(text ?? '')
  const exact = source.indexOf(STATE_MARKER)
  if (exact !== -1) return source.slice(0, exact).replace(/\s+$/, '')
  if (streaming) {
    // Hide partial trailing prefix like `\n<<<ECHO` while streaming.
    const partial = source.lastIndexOf('<<<')
    if (partial !== -1 && STATE_MARKER.startsWith(source.slice(partial).trim())) {
      return source.slice(0, partial).replace(/\s+$/, '')
    }
  }
  return source
}

export function extractStateDirective(raw = '') {
  const source = String(raw ?? '')
  const idx = source.indexOf(STATE_MARKER)
  if (idx === -1) return { text: source.trim(), directive: null }
  const text = source.slice(0, idx).replace(/\s+$/, '')
  const tail = source.slice(idx + STATE_MARKER.length).trim()
  const start = tail.indexOf('{')
  const end = tail.lastIndexOf('}')
  if (start === -1 || end <= start) return { text, directive: null }
  try {
    const parsed = JSON.parse(tail.slice(start, end + 1))
    return { text, directive: parsed && typeof parsed === 'object' ? parsed : null }
  } catch {
    return { text, directive: null }
  }
}
