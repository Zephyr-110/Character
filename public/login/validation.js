export const RESERVED_USERNAMES = new Set(['admin', 'owner', 'root', 'system', 'administrator', 'echo'])
export const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/

export function formatInviteValue(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
  return cleaned.match(/.{1,4}/g)?.join('-') || ''
}

export function isInviteFormatValid(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return (cleaned.length === 16 && cleaned.startsWith('ECHO')) || cleaned.length === 12
}

export function validateUsername(raw) {
  const val = String(raw || '').trim()
  if (!val) return { ok: false, empty: true, hint: '3–24 位字母、数字、_ 或 -' }
  if (!USERNAME_RE.test(val)) return { ok: false, hint: '需以字母或数字开头，共 3–24 位' }
  if (RESERVED_USERNAMES.has(val.toLowerCase())) return { ok: false, hint: '该名称为系统保留，请换一个' }
  return { ok: true, hint: '用户名可用' }
}

export function validatePassword(raw) {
  const val = String(raw || '')
  if (!val) return { ok: false, empty: true, hint: '8–128 位字符' }
  if (val.trim().length < 8 || val.length > 128) {
    return { ok: false, hint: `还差 ${Math.max(0, 8 - val.trim().length)} 位有效字符` }
  }
  return { ok: true, hint: '长度符合要求' }
}

export function validatePasswordConfirm(password, confirm) {
  const val = String(confirm || '')
  if (!val) return { ok: false, empty: true, hint: '请再次输入密码' }
  if (val !== String(password || '')) return { ok: false, hint: '两次密码不一致' }
  return { ok: true, hint: '已匹配' }
}

export function setFieldInvalid(input, invalid) {
  if (!input) return
  if (invalid) input.setAttribute('aria-invalid', 'true')
  else input.removeAttribute('aria-invalid')
}

export function clearFormInvalid(form) {
  for (const el of form.querySelectorAll('[aria-invalid]')) {
    el.removeAttribute('aria-invalid')
  }
}

export function setHint(el, text, state = '') {
  if (!el) return
  el.textContent = text
  el.classList.toggle('is-ok', state === 'ok')
  el.classList.toggle('is-bad', state === 'bad')
}

export function bindValidationUI({
  username, password, loginCaps,
  inviteCode, inviteHint,
  regUsername, regUserHint,
  regPassword, regPwdHint,
  regConfirm, regConfirmHint,
  regCaps,
}) {
  // Auto-format invite code while preserving cursor position
  inviteCode.addEventListener('input', () => {
    const before = inviteCode.value
    const caret = inviteCode.selectionStart ?? before.length
    const alnumBeforeCaret = before.slice(0, caret).replace(/[^a-zA-Z0-9]/g, '').length
    const formatted = formatInviteValue(before)
    if (formatted !== before) {
      inviteCode.value = formatted
      let nextPos = formatted.length
      if (alnumBeforeCaret === 0) {
        nextPos = 0
      } else {
        let seen = 0
        for (let i = 0; i < formatted.length; i++) {
          if (formatted[i] !== '-') seen++
          if (seen >= alnumBeforeCaret) {
            nextPos = i + 1
            break
          }
        }
      }
      try { inviteCode.setSelectionRange(nextPos, nextPos) } catch { /* ignore */ }
    }
    setFieldInvalid(inviteCode, false)
    if (!formatted) setHint(inviteHint, '')
    else if (isInviteFormatValid(formatted)) setHint(inviteHint, '格式正确', 'ok')
    else setHint(inviteHint, '需 12 位码或 ECHO-XXXX-XXXX-XXXX')
  })

  function checkRegUsername(showEmpty = false) {
    const result = validateUsername(regUsername.value)
    if (result.empty) {
      setHint(regUserHint, result.hint, showEmpty ? 'bad' : '')
      setFieldInvalid(regUsername, showEmpty)
      return false
    }
    setHint(regUserHint, result.hint, result.ok ? 'ok' : 'bad')
    setFieldInvalid(regUsername, !result.ok)
    return result.ok
  }

  function checkRegPassword(showEmpty = false) {
    const result = validatePassword(regPassword.value)
    if (result.empty) {
      setHint(regPwdHint, result.hint, showEmpty ? 'bad' : '')
      setFieldInvalid(regPassword, showEmpty)
      return false
    }
    setHint(regPwdHint, result.hint, result.ok ? 'ok' : 'bad')
    setFieldInvalid(regPassword, !result.ok)
    return result.ok
  }

  function checkRegConfirm(showEmpty = false) {
    const result = validatePasswordConfirm(regPassword.value, regConfirm.value)
    if (result.empty) {
      setHint(regConfirmHint, showEmpty ? result.hint : '', showEmpty ? 'bad' : '')
      setFieldInvalid(regConfirm, showEmpty)
      return false
    }
    setHint(regConfirmHint, result.hint, result.ok ? 'ok' : 'bad')
    setFieldInvalid(regConfirm, !result.ok)
    return result.ok
  }

  regUsername.addEventListener('blur', () => { if (regUsername.value.trim()) checkRegUsername() })
  regUsername.addEventListener('input', () => {
    if (regUsername.getAttribute('aria-invalid') === 'true' || regUsername.value.trim().length >= 3) {
      checkRegUsername()
    }
  })

  regPassword.addEventListener('input', () => {
    if (regPassword.value || regPassword.getAttribute('aria-invalid') === 'true') checkRegPassword()
    if (regConfirm.value) checkRegConfirm()
  })

  regConfirm.addEventListener('input', () => {
    if (regConfirm.value || regConfirm.getAttribute('aria-invalid') === 'true') checkRegConfirm()
  })

  username.addEventListener('input', () => setFieldInvalid(username, false))
  password.addEventListener('input', () => setFieldInvalid(password, false))

  function bindCapsHint(input, hintEl) {
    if (!input || !hintEl) return
    const update = e => {
      if (typeof e.getModifierState === 'function') {
        hintEl.hidden = !e.getModifierState('CapsLock')
      }
    }
    input.addEventListener('keydown', update)
    input.addEventListener('keyup', update)
    input.addEventListener('blur', () => { hintEl.hidden = true })
  }
  bindCapsHint(password, loginCaps)
  bindCapsHint(regPassword, regCaps)
  bindCapsHint(regConfirm, regCaps)

  // Password visibility toggle
  for (const btn of document.querySelectorAll('.toggle-vis')) {
    btn.onclick = () => {
      const input = document.getElementById(btn.dataset.for)
      if (!input) return
      const nextVisible = input.type === 'password'
      const start = input.selectionStart
      const end = input.selectionEnd
      input.type = nextVisible ? 'text' : 'password'
      btn.setAttribute('aria-pressed', String(nextVisible))
      btn.setAttribute('aria-label', nextVisible ? '隐藏密码' : '显示密码')
      input.focus()
      if (start !== null && end !== null) {
        try { input.setSelectionRange(start, end) } catch { /* ignore */ }
      }
    }
  }

  // Copy command buttons (setup & forgot-password)
  for (const btn of document.querySelectorAll('.copy-cmd')) {
    btn.onclick = async () => {
      const text = btn.dataset.copy || ''
      if (!text) return
      let copied = false
      try {
        await navigator.clipboard.writeText(text)
        copied = true
      } catch {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        try { copied = document.execCommand('copy') } catch { /* ignore */ }
        area.remove()
      }
      if (!copied) return
      btn.textContent = '已复制'
      btn.classList.add('is-copied')
      clearTimeout(btn._t)
      btn._t = setTimeout(() => {
        btn.textContent = '复制'
        btn.classList.remove('is-copied')
      }, 1800)
    }
  }

  return { checkRegUsername, checkRegPassword, checkRegConfirm }
}
