// The HttpOnly cookie is the only credential. Never copy it into Echo's journal.
export async function api(path, options) {
  const res = await fetch(path, { ...options, redirect: 'error' })
  if (res.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('echo:locked', { detail: { reason: 'expired' } }))
  }
  return res
}

function broadcastAuth(message) {
  if (typeof window === 'undefined' || !('BroadcastChannel' in window)) return
  const channel = new BroadcastChannel('echo.auth')
  channel.postMessage(message)
  channel.close()
}

export async function signOut() {
  const res = await fetch('/api/logout', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!res.ok || !(await res.json()).ok) throw Error('退出失败')
  broadcastAuth({ type: 'logout' })
  window.dispatchEvent(new CustomEvent('echo:locked', { detail: { reason: 'logout' } }))
}

export async function reauthenticate({ username, password, remember }) {
  const res = await fetch('/api/login', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, remember: !!remember }),
  })
  const result = await res.json().catch(() => ({}))
  if (!res.ok) throw Error(result.error || '重新登录失败，请检查密码。')
  broadcastAuth({ type: 'unlocked', userId: result.user?.id })
  return result
}

export function watchSession(currentUserId, onEvent) {
  let checking = false
  let stopped = false

  const emit = event => {
    if (stopped) return
    onEvent(event)
  }

  const check = async () => {
    if (checking || stopped || document.hidden) return
    checking = true
    try {
      const res = await fetch('/api/session', {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) return emit({ type: 'expired' })
      const state = await res.json()
      if (!state.authenticated) return emit({ type: 'expired' })
      if (state.user?.id && state.user.id !== currentUserId) return emit({ type: 'switched' })
      emit({ type: 'unlocked' })
    } catch { /* A temporary network error is not a logout. */ }
    finally { checking = false }
  }

  const onLocked = e => emit({ type: e?.detail?.reason === 'logout' ? 'logout' : 'expired' })
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('echo.auth') : null
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data === 'logout' || data?.type === 'logout') emit({ type: 'logout' })
      else if (data?.type === 'unlocked') {
        emit({ type: data.userId && data.userId !== currentUserId ? 'switched' : 'unlocked' })
      }
    }
  }
  window.addEventListener('echo:locked', onLocked)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', check)
  const timer = setInterval(check, 60000)
  return () => {
    stopped = true
    channel?.close()
    clearInterval(timer)
    window.removeEventListener('echo:locked', onLocked)
    window.removeEventListener('pageshow', check)
    document.removeEventListener('visibilitychange', check)
  }
}
