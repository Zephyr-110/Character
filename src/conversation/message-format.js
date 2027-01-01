const wordLike = value => !!value && /[\p{L}\p{N}_]/u.test(value)

function canOpenAction(text, index) {
  return text[index] === '*' && text[index + 1] !== '*' && text[index - 1] !== '*' &&
    (index === 0 || !wordLike(text[index - 1]))
}

function canCloseAction(text, index) {
  return text[index] === '*' && text[index - 1] !== '*' && text[index + 1] !== '*'
}

function nextActionEnd(text, start) {
  for (let index = start + 1; index < text.length; index++) {
    if (canCloseAction(text, index)) return index
  }
  return -1
}

function nextThoughtEnd(text, start) {
  const end = text.indexOf('〕', start + 1)
  return end > start + 1 ? end : -1
}

export const speechModes = [
  { id: 'dialogue', name: '只读台词' },
  { id: 'dialogue-action', name: '台词 + 动作' },
  { id: 'all', name: '全部朗读' },
]

/**
 * Echo's intentionally small message syntax. It is not Markdown: the markers
 * only carry the two semantics that need a distinct reading treatment.
 */
export function parseMessage(text = '') {
  const source = String(text)
  const parts = []
  let plain = ''
  const flush = () => {
    if (plain) parts.push({ type: 'text', text: plain })
    plain = ''
  }
  for (let index = 0; index < source.length; index++) {
    if (canOpenAction(source, index)) {
      const end = nextActionEnd(source, index)
      if (end !== -1) {
        flush()
        parts.push({ type: 'action', text: source.slice(index + 1, end) })
        index = end
        continue
      }
    }
    if (source[index] === '〔') {
      const end = nextThoughtEnd(source, index)
      if (end !== -1) {
        flush()
        parts.push({ type: 'thought', text: source.slice(index + 1, end) })
        index = end
        continue
      }
    }
    plain += source[index]
  }
  flush()
  return parts
}

export function hasSemanticMarkers(text = '') {
  return parseMessage(text).some(part => part.type !== 'text')
}

function filterMessageParts(parts, keep) {
  let droppedAny = false
  let droppedBefore = false
  const kept = []
  for (const part of parts) {
    if (!keep(part)) {
      droppedAny = true
      droppedBefore = true
      continue
    }
    let piece = { ...part }
    if (droppedBefore && piece.type === 'text') {
      const prev = kept.at(-1)
      if (!prev) {
        piece.text = piece.text.replace(/^[ \t]*\r?\n+/, '')
      } else if (prev.type === 'text' && /\r?\n[ \t]*$/.test(prev.text) && /^[ \t]*\r?\n/.test(piece.text)) {
        piece.text = piece.text.replace(/^[ \t]*\r?\n/, '')
      } else if (prev.type !== 'text' && /^[ \t]*\r?\n{2,}/.test(piece.text)) {
        piece.text = piece.text.replace(/^[ \t]*\r?\n/, '')
      }
    }
    droppedBefore = false
    if (!piece.text) continue
    const prev = kept.at(-1)
    if (prev && prev.type === 'text' && piece.type === 'text') prev.text += piece.text
    else kept.push(piece)
  }
  if (droppedAny && droppedBefore) {
    while (kept.length && kept.at(-1).type === 'text') {
      const tail = kept.at(-1)
      tail.text = tail.text.replace(/(?:\r?\n[ \t]*)+$/, '')
      if (tail.text) break
      kept.pop()
    }
  }
  if (droppedAny && kept.length === 1 && kept[0].type === 'text' && !kept[0].text.trim()) {
    return []
  }
  return droppedAny ? kept : parts
}

export function visibleMessageParts(text = '', { showThoughts = true } = {}) {
  const parts = parseMessage(text)
  if (showThoughts) return parts
  return filterMessageParts(parts, part => part.type !== 'thought')
}

export function plainMessageText(text = '', { includeThoughts = true, includeActions = true } = {}) {
  const parts = parseMessage(text)
  if (includeThoughts && includeActions) return parts.map(part => part.text).join('')
  const filtered = filterMessageParts(parts, part =>
    (includeThoughts || part.type !== 'thought') && (includeActions || part.type !== 'action'))
  return filtered.map(part => part.text).join('')
}

export function semanticMessageText(text = '', { includeThoughts = true } = {}) {
  return visibleMessageParts(text, { showThoughts: includeThoughts }).map(part => {
    if (part.type === 'action') return `*${part.text}*`
    if (part.type === 'thought') return `〔${part.text}〕`
    return part.text
  }).join('')
}

export function copyMessageText(text = '', { format = 'plain', includeThoughts = true } = {}) {
  if (format === 'raw' || format === 'semantic') {
    return semanticMessageText(text, { includeThoughts })
  }
  return plainMessageText(text, { includeThoughts })
}

// Read only spoken language by default. Users can opt into including actions
// or all message segments from reading appearance settings.
export function speechMessageText(text = '', mode = 'dialogue') {
  const parts = parseMessage(text)
  const selected = mode === 'all' ? parts
    : mode === 'dialogue-action' ? parts.filter(part => part.type === 'text' || part.type === 'action')
    : parts.filter(part => part.type === 'text')
  return selected.map(part => part.text).join(' ').replace(/\s+/g, ' ').trim()
}

export function previewMessageText(text = '', { includeThoughts = true } = {}) {
  const value = plainMessageText(text, { includeThoughts }).replace(/\s+/g, ' ').trim()
  if (!value && !includeThoughts && plainMessageText(text).trim()) return '（角色心声）'
  return value
}
