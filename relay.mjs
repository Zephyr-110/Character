// Used by the form and rechecked independently on the server before key reuse.
export function normalizeRelay(value) {
  if (typeof value !== 'string' || value.length > 512 || /[?#\\\s]/.test(value.trim())) return null
  let url
  try { url = new URL(value.trim()) } catch { return null }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  if (url.username || url.password || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) return null
  const path = url.pathname.replace(/\/+$/, '')
  return url.origin + (path ? path.replace(/\/(?:chat\/completions|images\/(?:edits|generations)|embeddings)$/, '') : '/v1')
}
