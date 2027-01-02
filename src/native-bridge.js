// Native bridge helpers for the Echo Android WebView shell.
// In standard browsers all functions fall back cleanly to standard Web behavior.

export function isAndroidApp() {
  return typeof window !== 'undefined' && Boolean(window.AndroidBridge)
}

export function getAndroidVersion() {
  if (!isAndroidApp() || typeof window.AndroidBridge.getAppVersion !== 'function') return null
  try {
    const raw = window.AndroidBridge.getAppVersion()
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    const versionCode = Number(parsed?.versionCode)
    const versionName = typeof parsed?.versionName === 'string' ? parsed.versionName.trim() : ''
    if (!Number.isInteger(versionCode) || versionCode <= 0 || !versionName) return null
    return { versionCode, versionName }
  } catch {
    return null
  }
}

export function textToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''))
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('文件读取失败。'))
    reader.readAsDataURL(blob)
  })
}

function base64ToBlob(base64Data, mimeType) {
  const binary = atob(base64Data)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' })
}

export function saveFile(filename, mimeType, base64Data) {
  if (isAndroidApp() && typeof window.AndroidBridge.saveFile === 'function') {
    window.AndroidBridge.saveFile(String(filename || 'echo-file'), String(mimeType || 'application/octet-stream'), String(base64Data || ''))
    return true
  }
  const blob = base64ToBlob(base64Data, mimeType)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename || 'echo-file'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
  return false
}

export function installUpdate(url) {
  const target = url || '/api/app/android/apk'
  if (isAndroidApp() && typeof window.AndroidBridge.downloadAndInstallApk === 'function') {
    window.AndroidBridge.downloadAndInstallApk(target)
    return true
  }
  const link = document.createElement('a')
  link.href = target
  link.download = 'echo-android.apk'
  link.rel = 'noopener'
  link.click()
  return false
}

const WEB_HAPTIC_PATTERNS = {
  tap: 6,
  light: 6,
  tick: 6,
  select: 8,
  medium: 12,
  send: 12,
  impact: 12,
  long: 18,
  menu: 16,
  success: [8, 28, 12],
  confirm: [8, 28, 12],
  warning: [14, 24, 14],
  error: [14, 24, 14],
  reject: [14, 24, 14],
}

let lastHapticAt = 0

export function triggerHaptic(kind = 'tap') {
  if (typeof window === 'undefined') return false
  const now = Date.now()
  if (now - lastHapticAt < 25) return false
  lastHapticAt = now

  const normalized = String(kind || 'tap').toLowerCase()
  if (isAndroidApp() && typeof window.AndroidBridge.haptic === 'function') {
    try {
      window.AndroidBridge.haptic(normalized)
      return true
    } catch { /* fall through */ }
  }
  try {
    const isCoarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
    if (isCoarse && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(WEB_HAPTIC_PATTERNS[normalized] ?? 6)
      return true
    }
  } catch { /* ignore unsupported browsers */ }
  return false
}

export async function fetchAndroidLatest() {
  try {
    const res = await fetch('/api/app/android/latest', { cache: 'no-store' })
    if (!res.ok) return { available: false }
    const data = await res.json()
    return data && typeof data === 'object' ? data : { available: false }
  } catch {
    return { available: false }
  }
}
