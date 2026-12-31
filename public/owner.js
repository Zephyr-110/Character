const heading = document.querySelector('#heading')
const message = document.querySelector('#message')
const tabs = document.querySelector('#tabs')
const tabLogin = document.querySelector('#tab-login')
const tabRegister = document.querySelector('#tab-register')
const loginForm = document.querySelector('#login-form')
const registerForm = document.querySelector('#register-form')
const loginError = document.querySelector('#login-error')
const registerError = document.querySelector('#register-error')
const username = document.querySelector('#username')
const password = document.querySelector('#password')
const loginRemember = document.querySelector('#login-remember')
const inviteBanner = document.querySelector('#invite-banner')
const inviteBannerCode = document.querySelector('#invite-banner-code')
const inviteEdit = document.querySelector('#invite-edit')
const inviteField = document.querySelector('#invite-field')
const inviteCode = document.querySelector('#invite-code')
const inviteHint = document.querySelector('#invite-hint')
const regUsername = document.querySelector('#reg-username')
const regUserHint = document.querySelector('#reg-user-hint')
const regPassword = document.querySelector('#reg-password')
const regPwdHint = document.querySelector('#reg-pwd-hint')
const regConfirm = document.querySelector('#reg-confirm')
const regConfirmHint = document.querySelector('#reg-confirm-hint')
const regRemember = document.querySelector('#reg-remember')
const setupPanel = document.querySelector('#setup-panel')
const retry = document.querySelector('#retry')
const statusChip = document.querySelector('#status-chip')
const statusLabel = document.querySelector('#status-label')
const loginCaps = document.querySelector('#login-caps')
const regCaps = document.querySelector('#reg-caps')

const RESERVED_USERNAMES = new Set(['admin', 'owner', 'root', 'system', 'administrator', 'echo'])
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/

function formatInviteValue(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
  return cleaned.match(/.{1,4}/g)?.join('-') || ''
}

function isInviteFormatValid(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return (cleaned.length === 16 && cleaned.startsWith('ECHO')) || cleaned.length === 12
}

const params = new URLSearchParams(location.search)
const initialInvite = formatInviteValue(params.get('invite') || '')
let usingInviteBanner = false
if (initialInvite) {
  inviteCode.value = initialInvite
  usingInviteBanner = true
  inviteBannerCode.textContent = initialInvite
  inviteBanner.hidden = false
  inviteField.hidden = true
  try { history.replaceState(null, '', '/') } catch { /* ignore */ }
}

let mode = initialInvite ? 'register' : 'login'

const cooldowns = {
  login: { until: 0, timer: 0 },
  register: { until: 0, timer: 0 },
}

function setStatus(kind, label) {
  if (!statusChip || !statusLabel) return
  statusChip.classList.toggle('is-ready', kind === 'ready')
  statusChip.classList.toggle('is-error', kind === 'error')
  statusLabel.textContent = label
}

function setButtonState(btn, { label, loading = false, disabled = false }) {
  const textEl = btn.querySelector('.btn-label')
  if (textEl) textEl.textContent = label
  btn.classList.toggle('is-loading', loading)
  btn.disabled = disabled
}

function setFieldInvalid(input, invalid) {
  if (!input) return
  if (invalid) input.setAttribute('aria-invalid', 'true')
  else input.removeAttribute('aria-invalid')
}

function clearFormInvalid(form) {
  for (const el of form.querySelectorAll('[aria-invalid]')) {
    el.removeAttribute('aria-invalid')
  }
}

function setHint(el, text, state = '') {
  if (!el) return
  el.textContent = text
  el.classList.toggle('is-ok', state === 'ok')
  el.classList.toggle('is-bad', state === 'bad')
}

function startCooldown(kind, seconds, form, errorEl, defaultLabel) {
  const entry = cooldowns[kind]
  const submit = form.querySelector('[type=submit]')
  const duration = Math.max(1, Math.min(900, Math.ceil(Number(seconds) || 60)))
  entry.until = Date.now() + duration * 1000
  clearInterval(entry.timer)

  const tick = () => {
    const remaining = Math.ceil((entry.until - Date.now()) / 1000)
    if (remaining <= 0) {
      clearInterval(entry.timer)
      entry.timer = 0
      entry.until = 0
      setButtonState(submit, { label: defaultLabel, loading: false, disabled: false })
      return
    }
    setButtonState(submit, { label: `请等待 ${remaining} 秒后重试`, loading: false, disabled: true })
    if (errorEl) errorEl.textContent = `尝试过于频繁，请在 ${remaining} 秒后再试。`
  }

  tick()
  entry.timer = setInterval(tick, 1000)
}

function switchMode(next, focus = true, animate = true) {
  const panelEl = document.querySelector('#panel')
  const prevHeight = animate && (!loginForm.hidden || !registerForm.hidden) ? panelEl?.offsetHeight || 0 : 0
  mode = next
  const isLogin = mode === 'login'
  tabs.dataset.active = mode
  tabLogin.setAttribute('aria-selected', String(isLogin))
  tabRegister.setAttribute('aria-selected', String(!isLogin))
  tabLogin.tabIndex = isLogin ? 0 : -1
  tabRegister.tabIndex = isLogin ? -1 : 0
  loginForm.hidden = !isLogin
  registerForm.hidden = isLogin
  if (Date.now() >= cooldowns.login.until) loginError.textContent = ''
  if (Date.now() >= cooldowns.register.until) registerError.textContent = ''
  heading.textContent = isLogin ? '欢迎回来' : '凭邀请加入'
  message.textContent = isLogin
    ? '验证身份，回到你的私密聊天空间。'
    : '输入站主邀请码，开启你的独立空间。'
  if (prevHeight) motion.flip(panelEl, prevHeight)
  if (focus) {
    if (isLogin) (username.value ? password : username).focus()
    else if (usingInviteBanner || inviteCode.value) regUsername.focus()
    else inviteCode.focus()
  }
}

tabLogin.onclick = () => switchMode('login')
tabRegister.onclick = () => switchMode('register')

tabs.addEventListener('keydown', e => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault()
    const next = mode === 'login' ? 'register' : 'login'
    switchMode(next, false)
    ;(next === 'login' ? tabLogin : tabRegister).focus()
  } else if (e.key === 'Home') {
    e.preventDefault()
    switchMode('login', false)
    tabLogin.focus()
  } else if (e.key === 'End') {
    e.preventDefault()
    switchMode('register', false)
    tabRegister.focus()
  }
})

if (inviteEdit) {
  inviteEdit.onclick = () => {
    usingInviteBanner = false
    inviteBanner.hidden = true
    inviteField.hidden = false
    inviteCode.focus()
    inviteCode.select()
  }
}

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
  if (!formatted) {
    setHint(inviteHint, '')
  } else if (isInviteFormatValid(formatted)) {
    setHint(inviteHint, '格式正确', 'ok')
  } else {
    setHint(inviteHint, '需 12 位码或 ECHO-XXXX-XXXX-XXXX')
  }
})

// Live validation helpers for registration
function checkRegUsername(showEmpty = false) {
  const val = regUsername.value.trim()
  if (!val) {
    setHint(regUserHint, '3–24 位字母、数字、_ 或 -', showEmpty ? 'bad' : '')
    setFieldInvalid(regUsername, showEmpty)
    return false
  }
  if (!USERNAME_RE.test(val)) {
    setHint(regUserHint, '需以字母或数字开头，共 3–24 位', 'bad')
    setFieldInvalid(regUsername, true)
    return false
  }
  if (RESERVED_USERNAMES.has(val.toLowerCase())) {
    setHint(regUserHint, '该名称为系统保留，请换一个', 'bad')
    setFieldInvalid(regUsername, true)
    return false
  }
  setHint(regUserHint, '用户名可用', 'ok')
  setFieldInvalid(regUsername, false)
  return true
}

function checkRegPassword(showEmpty = false) {
  const val = regPassword.value
  if (!val) {
    setHint(regPwdHint, '8–128 位字符', showEmpty ? 'bad' : '')
    setFieldInvalid(regPassword, showEmpty)
    return false
  }
  if (val.trim().length < 8 || val.length > 128) {
    setHint(regPwdHint, `还差 ${Math.max(0, 8 - val.trim().length)} 位有效字符`, 'bad')
    setFieldInvalid(regPassword, true)
    return false
  }
  setHint(regPwdHint, '长度符合要求', 'ok')
  setFieldInvalid(regPassword, false)
  return true
}

function checkRegConfirm(showEmpty = false) {
  const val = regConfirm.value
  if (!val) {
    setHint(regConfirmHint, showEmpty ? '请再次输入密码' : '', showEmpty ? 'bad' : '')
    setFieldInvalid(regConfirm, showEmpty)
    return false
  }
  if (val !== regPassword.value) {
    setHint(regConfirmHint, '两次密码不一致', 'bad')
    setFieldInvalid(regConfirm, true)
    return false
  }
  setHint(regConfirmHint, '已匹配', 'ok')
  setFieldInvalid(regConfirm, false)
  return true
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

// Caps Lock detection on password fields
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

// Password visibility toggle (SVG eye/eye-off)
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

async function session() {
  const res = await fetch('/api/session', { cache: 'no-store', redirect: 'error' })
  if (res.headers.get('X-Echo-API') !== '3') throw Error('请确认前后端版本一致，并重新启动 Echo。')
  const state = await res.json()
  if (!res.ok) throw Error(state.error || '暂时无法登录。')
  if (state.origin !== location.origin || !window.isSecureContext) throw Error('请使用配置好的 HTTPS 站点地址打开 Echo。')
  return state
}

async function start() {
  setStatus('pending', '连接中')
  setupPanel.hidden = true
  retry.hidden = true
  try {
    const state = await session()
    if (state.authenticated) return location.replace('/')
    if (!state.configured) {
      setStatus('pending', '待初始化')
      heading.textContent = '初始化站主账号'
      message.textContent = '站点尚未设置站主密码，请先在服务器终端完成初始化。'
      setupPanel.hidden = false
      retry.hidden = false
      setButtonState(retry, { label: '已完成初始化，重新检查', loading: false, disabled: false })
      return
    }
    setStatus('ready', '在线')
    tabs.hidden = false
    motion.suppressFocus(() => switchMode(mode, true, false))
  } catch (e) {
    setStatus('error', '连接异常')
    heading.textContent = '暂时无法连接'
    message.textContent = e instanceof TypeError ? '无法连接 Echo，请检查网络或确认本地服务已启动。' : e.message
    retry.hidden = false
    setButtonState(retry, { label: '重新检查', loading: false, disabled: false })
  }
}

retry.onclick = () => {
  setButtonState(retry, { label: '正在检查…', loading: true, disabled: true })
  location.reload()
}

loginForm.onsubmit = async e => {
  e.preventDefault()
  const submit = loginForm.querySelector('[type=submit]')
  if (submit.disabled || loginForm.hidden) return
  clearFormInvalid(loginForm)
  loginError.textContent = ''

  const user = username.value.trim()
  const pass = password.value
  if (!user) {
    loginError.textContent = '请输入账号（站主填 admin，受邀成员填用户名）。'
    setFieldInvalid(username, true)
    motion.shake()
    username.focus()
    return
  }
  if (!pass) {
    loginError.textContent = '请输入登录密码。'
    setFieldInvalid(password, true)
    motion.shake()
    password.focus()
    return
  }

  setStatus('pending', '调频中')
  setButtonState(submit, { label: '调频中…', loading: true, disabled: true })
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: user,
        password: pass,
        remember: loginRemember.checked,
      }),
    })
    const result = await res.json().catch(() => ({}))
    if (res.status === 429) {
      setStatus('ready', '在线')
      startCooldown('login', res.headers.get('Retry-After'), loginForm, loginError, '登录 Echo')
      motion.shake()
      return
    }
    if (!res.ok) throw Error(result.error || '登录失败，请重试。')
    if (!(await session()).authenticated) throw Error('登录未生效，请允许此站点使用 Cookie。')
    password.value = ''
    setStatus('ready', '已接入')
    await motion.success(submit, '已进入午夜电台')
    location.replace('/')
  } catch (e) {
    const offline = e instanceof TypeError
    setStatus(offline ? 'error' : 'ready', offline ? '连接异常' : '在线')
    loginError.textContent = offline ? '无法连接 Echo，请检查网络后重试。' : e.message
    motion.shake()
    if (!offline) {
      setFieldInvalid(password, true)
      password.select()
    }
    setButtonState(submit, { label: '登录 Echo', loading: false, disabled: false })
  }
}

registerForm.onsubmit = async e => {
  e.preventDefault()
  const submit = registerForm.querySelector('[type=submit]')
  if (submit.disabled || registerForm.hidden) return
  clearFormInvalid(registerForm)
  registerError.textContent = ''

  const code = inviteCode.value.trim()
  if (!code || !isInviteFormatValid(code)) {
    if (usingInviteBanner) {
      usingInviteBanner = false
      inviteBanner.hidden = true
      inviteField.hidden = false
    }
    registerError.textContent = '请输入有效的站主邀请码（例如 ECHO-XXXX-XXXX-XXXX）。'
    setFieldInvalid(inviteCode, true)
    motion.shake()
    inviteCode.focus()
    return
  }
  if (!checkRegUsername(true)) {
    registerError.textContent = '请检查用户名格式（3–24 位字母、数字、下划线或短横线，且以字母或数字开头）。'
    motion.shake()
    regUsername.focus()
    return
  }
  if (!checkRegPassword(true)) {
    registerError.textContent = '密码需为 8–128 位有效字符，且不能只填空格。'
    motion.shake()
    regPassword.focus()
    return
  }
  if (!checkRegConfirm(true)) {
    registerError.textContent = '两次输入的密码不一致，请核对后重试。'
    motion.shake()
    regConfirm.select()
    return
  }

  setStatus('pending', '调频中')
  setButtonState(submit, { label: '调频创建中…', loading: true, disabled: true })
  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        username: regUsername.value.trim(),
        password: regPassword.value,
        remember: regRemember.checked,
      }),
    })
    const result = await res.json().catch(() => ({}))
    if (res.status === 429) {
      setStatus('ready', '在线')
      startCooldown('register', res.headers.get('Retry-After'), registerForm, registerError, '注册并进入 Echo')
      motion.shake()
      return
    }
    if (!res.ok) {
      if (res.status === 409) {
        setFieldInvalid(regUsername, true)
        regUsername.focus()
      } else if (usingInviteBanner && /邀请码/.test(result.error || '')) {
        usingInviteBanner = false
        inviteBanner.hidden = true
        inviteField.hidden = false
        setFieldInvalid(inviteCode, true)
        inviteCode.focus()
      }
      throw Error(result.error || '注册失败，请检查邀请码与填写内容。')
    }
    if (!(await session()).authenticated) throw Error('注册已完成，但会话未生效，请允许此站点使用 Cookie 后登录。')
    regPassword.value = ''
    regConfirm.value = ''
    setStatus('ready', '已接入')
    await motion.success(submit, '欢迎加入 Echo')
    location.replace('/')
  } catch (e) {
    const offline = e instanceof TypeError
    setStatus(offline ? 'error' : 'ready', offline ? '连接异常' : '在线')
    registerError.textContent = offline ? '无法连接 Echo，请检查网络后重试。' : e.message
    motion.shake()
    setButtonState(submit, { label: '注册并进入 Echo', loading: false, disabled: false })
  }
}

// ───────── Motion & tactile feedback ─────────
// Progressive enhancement: inert under prefers-reduced-motion, and pointer
// tilt / magnetics only activate on fine pointers.
const CAST = [
  { id: 'mio', name: '星野澪', role: '深夜电台的温柔主播', line: '睡不着的话，要不要和我聊聊？', tint: '#8df2d2' },
  { id: 'lu', name: '陆时川', role: '只接离奇委托的侦探', line: '搭档，头版上写的是我们的名字。', tint: '#ff9e85' },
  { id: 'syl', name: '希露菲', role: '会读心的森林精灵', line: '跟紧我，别被蘑菇骗走了。', tint: '#6ee7b7' },
  { id: 'ke', name: '江屿', role: '隔壁那位独立摄影师', line: '上次借你的伞还在我这儿……要不要一起等日落？', tint: '#93c5fd' },
  { id: 'miku', name: '米可', role: '嘴硬心软的双排搭子', line: '队长，你来啦！今晚是认真上分，还是去恐怖游戏里比胆子？', tint: '#c4b5fd' },
  { id: 'yan', name: '赤羽', role: '背负旧誓的流浪剑客', line: '坐。过了这座桥，就是没有影子的城。', tint: '#fb7185' },
  { id: 'eli', name: '伊莱', role: '来自星海的领航员', line: '船长，那串求救信号……是我们自己的声音。', tint: '#7dd3fc' },
  { id: 'yu', name: '顾言', role: '旧书店里重逢的初恋', line: '好久不见。你找的那本书，我一直留着。', tint: '#fcd34d' },
  { id: 'cat', name: '煤球', role: '替月亮值夜班的小猫', line: '喵，月亮出差了，今晚归我管。', tint: '#fde68a' },
  { id: 'lin', name: '林远', role: '和你交换秘密的笔友', line: '终于收到你的回信了！你那边是哪一年？', tint: '#a5b4fc' },
  { id: 'tangli', name: '唐梨', role: '给坏心情起名的店长', line: '今天这杯，要加几分甜？', tint: '#f9a8d4' },
  { id: 'seven', name: '七号', role: '只剩三格电的维修员', line: '电量告急。陪你聊天除外。', tint: '#fbbf24' },
  { id: 'nina', name: '霓娜', role: '零点街机厅的谜题关主', line: '投一枚硬币，今晚的谜题就开始了。', tint: '#e879f9' },
  { id: 'cenye', name: '岑野', role: '总迷路的星际快递员', line: '你的包裹……我好像又送错星球了。', tint: '#67e8f9' },
  { id: 'zhuzhou', name: '烛昼', role: '把破烂当宝藏的巨龙', line: '别碰那堆瓶盖，那可是我的宝藏。', tint: '#fdba74' },
  { id: 'xizhi', name: '汐织', role: '把天气缝进衣裳的裁缝', line: '明天想穿晴天，还是一点小雨？', tint: '#99f6e4' },
]

const motion = (() => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)')
  const calm = () => reduced.matches
  const hasLinear = typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', 'linear(0, 1)')
  const SPRING = hasLinear
    ? 'linear(0, .009, .035 2.1%, .141, .281 6.7%, .723 12.9%, .938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, .991, .977 51%, .974 53.8%, .975 57.1%, .997 69.8%, 1.003 76.9%, 1)'
    : 'cubic-bezier(.34, 1.56, .64, 1)'
  const SPRING_SOFT = hasLinear
    ? 'linear(0, .006, .025 2.8%, .101 6.1%, .539 18.9%, .721 25.3%, .849 31.5%, .937 38.1%, .968 41.8%, .991 45.7%, 1.006 50.1%, 1.015 55%, 1.017 63.9%, 1.001)'
    : 'cubic-bezier(.22, 1.18, .36, 1)'

  const gallery = document.querySelector('#gallery')
  const shift = document.querySelector('.gallery-shift')
  const hero = document.querySelector('.hero')
  const panelWrap = document.querySelector('#panel-wrap')
  const panel = document.querySelector('#panel')
  const mark = document.querySelector('#mark')
  const bars = [...document.querySelectorAll('#mark .bar')]
  const quoteAvatar = document.querySelector('#quote-avatar')
  const quoteName = document.querySelector('#quote-name')
  const quoteText = document.querySelector('#quote-text')

  // ── Character gallery ──
  let layoutKey = ''
  function buildGallery() {
    if (!gallery) return
    const w = innerWidth, h = innerHeight
    const cw = w < 600 ? 128 : w < 980 ? 156 : w < 1500 ? 186 : 208
    const gap = cw < 160 ? 12 : 18
    // Exact bounding box of viewport rotated by 11deg, plus parallax/zoom margin
    const rad = (11 * Math.PI) / 180
    const cos = Math.cos(rad), sin = Math.sin(rad)
    const spanW = w * cos + h * sin + 140
    const spanH = h * cos + w * sin + 140
    const step = (cw * 4) / 3 + gap
    const cols = Math.min(11, Math.max(4, Math.ceil(spanW / (cw + gap)) + 1))
    const per = Math.min(CAST.length, Math.max(4, Math.ceil((spanH + gap) / step) + 1))
    const key = `${cw}:${cols}:${per}:${Math.round(spanH / 40)}`
    if (key === layoutKey) return
    layoutKey = key
    gallery.style.setProperty('--cw', `${cw}px`)
    gallery.style.setProperty('--gap', `${gap}px`)
    gallery.style.setProperty('--span', `${Math.ceil(spanH)}px`)
    const frag = document.createDocumentFragment()
    for (let c = 0; c < cols; c++) {
      const col = document.createElement('div')
      const dur = 72 + ((c * 19) % 38)
      col.className = c % 2 ? 'col is-down' : 'col'
      col.style.setProperty('--dur', `${dur}s`)
      // Negative delay staggers column phase without exposing top/bottom edges
      col.style.animationDelay = `${-((c * 17.3) % dur).toFixed(2)}s`
      const list = Array.from({ length: per }, (_, i) => CAST[(c * 7 + i) % CAST.length])
      for (const who of [...list, ...list]) col.append(makeCard(who))
      frag.append(col)
    }
    gallery.replaceChildren(frag)
    markActive()
  }

  function makeCard(who) {
    const fig = document.createElement('figure')
    fig.className = 'card'
    fig.dataset.id = who.id
    const img = document.createElement('img')
    img.src = `/login-art/${who.id}.webp`
    img.alt = ''
    img.width = 300
    img.height = 400
    img.decoding = 'async'
    img.draggable = false
    const cap = document.createElement('figcaption')
    const name = document.createElement('strong')
    name.textContent = who.name
    const role = document.createElement('span')
    role.textContent = who.role
    cap.append(name, role)
    fig.append(img, cap)
    return fig
  }

  // ── Rotating character quote (typewriter) ──
  let current = 0
  let qToken = 0
  let qTimer = 0
  function markActive() {
    const id = CAST[current].id
    for (const card of gallery?.querySelectorAll('.card') || []) {
      card.classList.toggle('is-active', card.dataset.id === id)
    }
  }
  function playQuote(index) {
    const token = ++qToken
    clearTimeout(qTimer)
    current = (index + CAST.length) % CAST.length
    const who = CAST[current]
    if (!quoteAvatar || !quoteName || !quoteText) return
    quoteAvatar.src = `/login-art/${who.id}.webp`
    quoteName.textContent = `${who.name} · ${who.role}`
    panel?.style.setProperty('--panel-accent', who.tint || '#8df2d2')
    markActive()
    if (document.hidden) {
      quoteText.textContent = who.line
      return
    }
    if (calm()) {
      quoteText.textContent = who.line
      qTimer = setTimeout(() => playQuote(current + 1), 7000)
      return
    }
    quoteAvatar.animate(
      [{ opacity: 0, transform: 'scale(.7) rotate(-6deg)' }, { opacity: 1, transform: 'none' }],
      { duration: 520, easing: SPRING },
    )
    let n = 0
    const chars = [...who.line]
    const type = () => {
      if (token !== qToken || document.hidden) return
      quoteText.textContent = chars.slice(0, ++n).join('')
      if (n < chars.length) qTimer = setTimeout(type, /[，。？！…]/.test(chars[n - 1]) ? 220 : 42 + Math.random() * 46)
      else qTimer = setTimeout(erase, 3600)
    }
    const erase = () => {
      if (token !== qToken || document.hidden) return
      quoteText.textContent = chars.slice(0, --n).join('')
      if (n > 0) qTimer = setTimeout(erase, 18)
      else playQuote(current + 1)
    }
    quoteText.textContent = ''
    qTimer = setTimeout(type, 260)
  }

  // ── Springs: parallax + panel tilt ──
  const spring = v => ({ v, t: v, vel: 0 })
  const S = { px: spring(0), py: spring(0), rx: spring(0), ry: spring(0) }
  let raf = 0
  let last = 0
  function step(now) {
    if (document.hidden || calm()) { raf = 0; last = 0; return }
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    let moving = false
    for (const s of Object.values(S)) {
      const force = (s.t - s.v) * 90 - s.vel * 15
      s.vel += force * dt
      s.v += s.vel * dt
      if (Math.abs(s.t - s.v) > 0.0005 || Math.abs(s.vel) > 0.0005) moving = true
    }
    if (shift) shift.style.transform = `translate3d(${(-S.px.v * 40).toFixed(2)}px, ${(-S.py.v * 26).toFixed(2)}px, 0)`
    if (hero) hero.style.translate = `${(S.px.v * 10).toFixed(2)}px ${(S.py.v * 6).toFixed(2)}px`
    if (panelWrap) panelWrap.style.transform = `perspective(1400px) rotateX(${S.rx.v.toFixed(3)}deg) rotateY(${S.ry.v.toFixed(3)}deg)`
    raf = moving ? requestAnimationFrame(step) : 0
    if (!raf) last = 0
  }
  const kick = () => { if (!raf && !document.hidden && !calm()) raf = requestAnimationFrame(step) }

  function onPointer(e) {
    if (calm() || !fine.matches || document.hidden) return
    const x = e.clientX, y = e.clientY
    S.px.t = x / innerWidth - 0.5
    S.py.t = y / innerHeight - 0.5
    if (panel) {
      const r = panel.getBoundingClientRect()
      panel.style.setProperty('--mx', `${x - r.left}px`)
      panel.style.setProperty('--my', `${y - r.top}px`)
      const dx = Math.max(r.left - x, 0, x - r.right)
      const dy = Math.max(r.top - y, 0, y - r.bottom)
      const inside = dx === 0 && dy === 0
      panel.style.setProperty('--glow', String(Math.max(0, 1 - Math.hypot(dx, dy) / 180)))
      const typing = panel.contains(document.activeElement) && document.activeElement.matches('input')
      const k = inside ? (typing ? 0.35 : 1) : 0
      S.ry.t = ((x - (r.left + r.width / 2)) / r.width) * 5 * k
      S.rx.t = -((y - (r.top + r.height / 2)) / r.height) * 4 * k
    }
    kick()
  }
  function onLeave() {
    S.px.t = S.py.t = S.rx.t = S.ry.t = 0
    panel?.style.setProperty('--glow', '0')
    kick()
  }

  // ── Keystroke "signal" feedback ──
  let lastPulse = 0
  function pulse(input) {
    if (calm()) return
    const now = performance.now()
    if (now - lastPulse < 45) return
    lastPulse = now
    const boost = input.type === 'password' ? 1.2 : 1
    bars.forEach((bar, i) => {
      const peak = (0.55 + Math.random() * 0.95) * boost
      bar.animate([{ transform: `scaleY(${peak.toFixed(2)})` }, { transform: 'scaleY(.8)' }], { duration: 340 + i * 26, easing: SPRING })
    })
    if (mark && mark.querySelectorAll('.ring').length < 4) {
      const ring = document.createElement('span')
      ring.className = 'ring'
      mark.append(ring)
      ring.animate(
        [{ opacity: 0.78, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.9)' }],
        { duration: 720, easing: 'cubic-bezier(.2, .7, .3, 1)' },
      ).onfinish = () => ring.remove()
    }
    const icon = input.parentElement?.querySelector('.input-icon')
    if (icon) {
      icon.animate([{ transform: 'scale(1.2)' }, { transform: 'scale(1.08)' }], { duration: 280, easing: SPRING })
    }
    if (input.getAttribute('aria-invalid') !== 'true') {
      input.animate(
        [
          { boxShadow: '0 0 0 3px #8df2d248, 0 0 24px #8df2d236' },
          { boxShadow: '0 0 0 3px #8df2d21c, 0 8px 24px #03071645' },
        ],
        { duration: 420, easing: 'ease-out' },
      )
    }
  }

  // ── Buttons: magnetic pull, cursor sheen, ripple ──
  function bindButton(btn) {
    btn.addEventListener('pointermove', e => {
      if (calm() || !fine.matches || btn.disabled) return
      const r = btn.getBoundingClientRect()
      const mx = e.clientX - r.left, my = e.clientY - r.top
      btn.style.setProperty('--sx', `${mx}px`)
      btn.style.setProperty('--sy', `${my}px`)
      const tx = Math.max(-6, Math.min(6, (mx - r.width / 2) * 0.05))
      const ty = Math.max(-3, Math.min(3, (my - r.height / 2) * 0.18))
      btn.style.translate = `${tx.toFixed(1)}px ${(ty - 1).toFixed(1)}px`
    })
    btn.addEventListener('pointerleave', () => { btn.style.translate = '' })
    btn.addEventListener('pointerdown', e => {
      if (calm() || btn.disabled) return
      const r = btn.getBoundingClientRect()
      const dot = document.createElement('span')
      dot.className = 'ripple'
      dot.style.left = `${e.clientX - r.left}px`
      dot.style.top = `${e.clientY - r.top}px`
      btn.append(dot)
      const size = (Math.hypot(r.width, r.height) / 18) * 2.2
      dot.animate(
        [{ transform: 'scale(0)', opacity: 0.55 }, { transform: `scale(${size})`, opacity: 0 }],
        { duration: 700, easing: 'cubic-bezier(.2, .7, .3, 1)' },
      ).onfinish = () => dot.remove()
    })
  }

  // ── Error shake (macOS-style) + rose glow flash ──
  let flashTimer = 0
  function shake() {
    if (panel) {
      panel.classList.add('is-error-flash')
      clearTimeout(flashTimer)
      flashTimer = setTimeout(() => panel.classList.remove('is-error-flash'), 680)
      if (!calm()) {
        panel.animate(
          [
            { translate: '0 0' }, { translate: '-11px 0' }, { translate: '10px 0' },
            { translate: '-7px 0' }, { translate: '5px 0' }, { translate: '-2px 0' }, { translate: '0 0' },
          ],
          { duration: 480, easing: 'ease-out' },
        )
      }
    }
    if (!fine.matches) navigator.vibrate?.([16, 40, 16])
  }

  // ── Smooth height when switching tabs (FLIP) ──
  let flipAnim = null
  function flip(el, from) {
    if (!el || !from || calm()) return
    flipAnim?.cancel()
    const to = el.offsetHeight
    if (Math.abs(to - from) < 2) return
    el.style.overflow = 'hidden'
    flipAnim = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 520, easing: SPRING_SOFT })
    const clear = () => { el.style.overflow = ''; flipAnim = null }
    flipAnim.onfinish = clear
    flipAnim.oncancel = clear
  }

  // ── Success: confirm, then push into the gallery ──
  function success(btn, label) {
    btn.classList.add('is-success')
    setButtonState(btn, { label, loading: false, disabled: true })
    const arrow = btn.querySelector('.btn-arrow')
    if (arrow) arrow.textContent = '✓'
    if (calm()) return Promise.resolve()
    return new Promise(resolve => {
      setTimeout(() => document.body.classList.add('is-leaving'), 260)
      setTimeout(resolve, 1050)
    })
  }

  // Prevent initial programmatic autofocus from dimming the gallery before
  // the visitor actually clicks or starts typing.
  let suppressDepth = 0
  function suppressFocus(fn) {
    suppressDepth++
    try { return fn() } finally { suppressDepth-- }
  }

  function init() {
    buildGallery()
    playQuote(0)
    let resizeTimer = 0
    addEventListener('resize', () => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(buildGallery, 180)
    })
    gallery?.parentElement?.parentElement?.addEventListener('click', e => {
      const card = e.target.closest?.('.card')
      if (card) playQuote(CAST.findIndex(c => c.id === card.dataset.id))
    })
    document.querySelector('#quote')?.addEventListener('click', () => playQuote(current + 1))
    addEventListener('pointermove', onPointer, { passive: true })
    document.documentElement.addEventListener('pointerleave', onLeave)
    addEventListener('blur', onLeave)
    panel?.addEventListener('input', e => {
      if (e.target.matches?.('input:not([type=checkbox])')) {
        document.body.classList.add('is-focus')
        pulse(e.target)
      }
    })
    const syncFocus = () => {
      if (suppressDepth > 0) return
      const el = document.activeElement
      document.body.classList.toggle('is-focus', !!(panel?.contains(el) && el.matches('input:not([type=checkbox])')))
    }
    panel?.addEventListener('focusin', syncFocus)
    panel?.addEventListener('focusout', () => setTimeout(syncFocus, 0))
    for (const btn of document.querySelectorAll('button.primary')) bindButton(btn)
    const forgotBtn = document.querySelector('#forgot-toggle')
    const helpDrawer = document.querySelector('#help-drawer')
    if (forgotBtn && helpDrawer) {
      forgotBtn.onclick = () => {
        const prev = panel?.offsetHeight || 0
        const nextOpen = helpDrawer.hidden
        helpDrawer.hidden = !nextOpen
        forgotBtn.setAttribute('aria-expanded', String(nextOpen))
        if (prev) flip(panel, prev)
      }
    }
    document.addEventListener('visibilitychange', () => {
      document.body.classList.toggle('is-hidden', document.hidden)
      if (document.hidden) {
        clearTimeout(qTimer)
        if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0 }
      } else {
        playQuote(current)
      }
    })
  }

  return { init, flip, shake, success, suppressFocus }
})()

motion.init()
start()
