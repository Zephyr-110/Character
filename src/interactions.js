import { findMentions, resolveMentions } from './mentions.js'
import { plainMessageText } from './message-format.js'

// The preview and the actual request must agree, even after returning to a draft.
export function recipients(members, text, target, smart) {
  const {unknown,mentions} = resolveMentions(members,text)
  const explicit = mentions !== members
  const picked = members.find(m => m.id === target)
  const missing = !!target && !picked
  const conflict = !!picked && explicit && (mentions.length !== 1 || mentions[0] !== picked)
  const blocked = missing || conflict || !!unknown
  const queue = blocked ? [] : picked ? [picked] : mentions
  const choose = !blocked && !!smart && !target && !explicit
  const names = queue === members ? '全员' : queue.map(m => m.name).join('、')
  const label = !queue.length ? '请确认发言人' : choose ? '智能 · 导演 1 + 回复 1–2 次' : names + ' · ' + queue.length + ' 次'
  return { queue, choose, blocked, unknown, missing, conflict, label, mentions, picked }
}

// Offer a one-tap correction only when the edit is unambiguous. Leave prose,
// other names and email addresses untouched; never silently truncate a draft.
export function retarget(members, text, target, limit=3000) {
  const hits = findMentions(members,text)
  const picked = members.find(m => m.id === target)
  if (hits.length !== 1 || !picked) return null
  const {start,end} = hits[0]
  const corrected = text.slice(0,start+1) + picked.name + text.slice(end)
  return corrected.length <= limit ? corrected : null
}

export function withAnswer(previous, content, speaker, interrupted=false) {
  const reply = { role:'assistant', content, ...speaker }
  if (interrupted) reply.interrupted=true
  if (previous) {
    const { versions=[], ...original } = previous
    reply.versions=[...versions,original].slice(-5)
  }
  return reply
}

export function previousAnswer(reply) {
  const {versions, ...current}=reply
  return { ...versions.at(-1), versions:[current,...versions.slice(0,-1)] }
}

export function messageHits(messages, query, options) {
  const term = query?.trim().toLowerCase()
  if (!term) return []
  return messages.flatMap((m,i)=>plainMessageText(m.content, options).toLowerCase().includes(term) ? [i] : [])
}
