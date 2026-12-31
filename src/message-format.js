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

export function plainMessageText(text = '') {
  return parseMessage(text).map(part => part.text).join('')
}

// Read only spoken language by default. Actions and visible inner monologue
// remain visible in the chat but should not be spoken by text-to-speech.
export function speechMessageText(text = '') {
  return parseMessage(text).filter(part => part.type === 'text').map(part => part.text).join(' ').replace(/\s+/g, ' ').trim()
}

export function previewMessageText(text = '') {
  return plainMessageText(text).replace(/\s+/g, ' ').trim()
}
