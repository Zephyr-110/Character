import { narrator } from '../story.js'

export const HISTORY_PAGE_SIZE = 60

export function speakerFor(c, id) {
  if (id === narrator.id) return narrator
  if (c?.members?.length) {
    return c.members.find(m => m.id === id || m.templateId === id)
  }
  if (c && (!id || c.id === id || c.templateId === id)) return c
  return undefined
}

export function computeVisibleWindow(total, visibleCount = HISTORY_PAGE_SIZE, hitIndex) {
  if (total <= 0) return { start: 0, hidden: 0 }
  const count = Math.max(1, visibleCount)
  let start = Math.max(0, total - count)
  if (Number.isInteger(hitIndex) && hitIndex >= 0 && hitIndex < start) {
    start = Math.max(0, hitIndex - 10)
  }
  return { start, hidden: start }
}

/**
 * Project case-insensitive query hits from the concatenated plain text back
 * onto parsed semantic segments so highlights work even across marker edges.
 */
export function highlightSegments(parts, query) {
  const term = query?.trim().toLowerCase()
  if (!term || !parts.length) {
    return parts.map(part => ({ type: part.type, chunks: [{ text: part.text, mark: false }] }))
  }
  const full = parts.map(part => part.text).join('').toLowerCase()
  const ranges = []
  for (let i = full.indexOf(term); i !== -1; i = full.indexOf(term, i + term.length)) {
    ranges.push([i, i + term.length])
  }
  if (!ranges.length) {
    return parts.map(part => ({ type: part.type, chunks: [{ text: part.text, mark: false }] }))
  }
  let offset = 0
  let rangeIndex = 0
  return parts.map(part => {
    const partStart = offset
    const partEnd = offset + part.text.length
    offset = partEnd
    while (rangeIndex < ranges.length && ranges[rangeIndex][1] <= partStart) rangeIndex++
    const chunks = []
    let cursor = partStart
    for (let r = rangeIndex; r < ranges.length && ranges[r][0] < partEnd; r++) {
      const [matchStart, matchEnd] = ranges[r]
      const clampedStart = Math.max(matchStart, partStart)
      const clampedEnd = Math.min(matchEnd, partEnd)
      if (clampedStart > cursor) {
        chunks.push({ text: part.text.slice(cursor - partStart, clampedStart - partStart), mark: false })
      }
      if (clampedEnd > clampedStart) {
        chunks.push({ text: part.text.slice(clampedStart - partStart, clampedEnd - partStart), mark: true })
      }
      cursor = clampedEnd
      if (matchEnd > partEnd) break
    }
    if (cursor < partEnd) {
      chunks.push({ text: part.text.slice(cursor - partStart), mark: false })
    }
    return { type: part.type, chunks }
  })
}
