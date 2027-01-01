// Used by the form and rechecked independently on the server before key reuse.
function isPrivateIp4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const parts = match.slice(1).map(Number)
  if (parts.some(n => n > 255)) return true
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || a >= 224
}

export function isLocalOrPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '')
  if (!host) return true
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return true
  if (host.startsWith('[') && host.endsWith(']')) return true
  if (isPrivateIp4(host)) return true
  if (!host.includes('.')) return true
  if (/\.(?:localhost|local|internal|lan|home\.arpa|localdomain)$/.test(host)) return true
  return false
}

export function normalizeRelay(value, { allowLocal = true } = {}) {
  if (typeof value !== 'string' || value.length > 512 || /[?#\\\s]/.test(value.trim())) return null
  let url
  try { url = new URL(value.trim()) } catch { return null }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password) return null
  if (!allowLocal) {
    if (url.protocol !== 'https:' || isLocalOrPrivateHost(url.hostname)) return null
  } else if (!(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) {
    return null
  }
  const path = url.pathname.replace(/\/+$/, '')
  return url.origin + (path ? path.replace(/\/(?:chat\/completions|images\/(?:edits|generations)|embeddings|models)$/, '') : '/v1')
}

export function relayEndpoint(base, purpose = 'text') {
  if (!base) return ''
  const suffix = purpose === 'image' ? '/images/generations'
    : purpose === 'vector' ? '/embeddings'
    : '/chat/completions'
  return `${base}${suffix}`
}

export function sanitizeApiKey(raw) {
  const original = String(raw ?? '')
  const unwrap = s => ((s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith('`') && s.endsWith('`'))) ? s.slice(1, -1).trim() : s
  let cleaned = unwrap(original.trim())
  cleaned = cleaned.replace(/^authorization\s*:\s*/i, '').replace(/^bearer[\s:]+/i, '').trim()
  cleaned = unwrap(cleaned).replace(/[\r\n\t]+/g, '')
  return { value: cleaned, changed: cleaned !== original && cleaned.length > 0 }
}
