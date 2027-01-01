// Use the same boundaries in autocomplete, the call estimate and the request.
// A name can be a prefix of another name, or contain punctuation/whitespace.
// Ignore `@` inside hidden inner thoughts (`〔...〕`) so thoughts never summon speakers.
export function findMentions(members, text) {
  if (!text.includes('@')) return []
  const sorted = [...members].sort((a,b) => b.name.length - a.name.length)
  const matches = []
  let inThought = false
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '〔') { inThought = true; continue }
    if (text[i] === '〕') { inThought = false; continue }
    if (inThought || text[i] !== '@') continue
    if (i && /[\w.+-]/.test(text[i-1])) continue
    const member = sorted.find(m => text.startsWith(m.name,i+1))
    if (!member) {
      // A draft may outlive a member. Never convert a name that is no
      // longer recognized to a paid round for everyone.
      const unknown = text.slice(i+1).match(/^[\p{L}\p{N}_-]+/u)?.[0]
      if (unknown) matches.push({unknown,start:i,end:i+1+unknown.length})
      continue
    }
    matches.push({member, start:i, end:i+1+member.name.length})
    i += member.name.length
  }
  return matches
}

// Preserve cast order and return the original array for an implicit full round.
export function resolveMentions(members, text) {
  const hits = findMentions(members,text)
  const mentioned = new Set(hits.map(hit=>hit.member).filter(Boolean))
  return {
    unknown: hits.find(hit=>hit.unknown)?.unknown,
    mentions: mentioned.size ? members.filter(m=>mentioned.has(m)) : members,
  }
}

// Only complete the word at the caret, never an email or an already typed name.
export function mentionAt(members, text, end, limit = 3000) {
  if (!members || !end) return null
  const start = text.lastIndexOf('@', end - 1)
  if (start < 0 || (start > 0 && /[\w.+-]/.test(text[start - 1]))) return null
  const prefix = text.slice(start + 1, end)
  if (/\s/.test(prefix) || members.some(m => m.name === prefix)) return null
  const space = text[end] === ' ' ? 0 : 1
  const matches = members.filter(m => m.name.toLowerCase().startsWith(prefix.toLowerCase())
    && text.length - prefix.length + m.name.length + space <= limit)
  return matches.length ? { start, end, matches, index:0 } : null
}

export function insertMention(text, { start, end }, name) {
  const before = `${text.slice(0, start)}@${name} `
  return { text:before + text.slice(text[end] === ' ' ? end + 1 : end), caret:before.length }
}
