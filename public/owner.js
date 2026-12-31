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
const inviteCode = document.querySelector('#invite-code')
const regUsername = document.querySelector('#reg-username')
const regPassword = document.querySelector('#reg-password')
const regConfirm = document.querySelector('#reg-confirm')
const regRemember = document.querySelector('#reg-remember')
const retry = document.querySelector('#retry')
const statusChip = document.querySelector('#status-chip')
const statusLabel = document.querySelector('#status-label')

const params = new URLSearchParams(location.search)
const initialInvite = (params.get('invite') || '').trim()
if (initialInvite) {
  inviteCode.value = initialInvite
  try { history.replaceState(null, '', '/') } catch { /* ignore */ }
}

let mode = initialInvite ? 'register' : 'login'

function setStatus(kind, label) {
  if (!statusChip || !statusLabel) return
  statusChip.classList.toggle('is-ready', kind === 'ready')
  statusChip.classList.toggle('is-error', kind === 'error')
  statusLabel.textContent = label
}

function switchMode(next, focus = true) {
  mode = next
  const isLogin = mode === 'login'
  tabLogin.setAttribute('aria-selected', String(isLogin))
  tabRegister.setAttribute('aria-selected', String(!isLogin))
  loginForm.hidden = !isLogin
  registerForm.hidden = isLogin
  loginError.textContent = ''
  registerError.textContent = ''
  heading.textContent = isLogin ? '账号登录' : '邀请码注册'
  message.textContent = isLogin
    ? '仅限站主及受邀成员访问。默认保持登录 12 小时，勾选记住设备可保持 14 天。'
    : '输入站主发放的邀请码，创建你的独立账号。'
  if (focus) {
    if (isLogin) (username.value ? password : username).focus()
    else (inviteCode.value ? regUsername : inviteCode).focus()
  }
}

tabLogin.onclick = () => switchMode('login')
tabRegister.onclick = () => switchMode('register')

for (const btn of document.querySelectorAll('.toggle-vis')) {
  btn.onclick = () => {
    const input = document.getElementById(btn.dataset.for)
    if (!input) return
    input.type = input.type === 'password' ? 'text' : 'password'
    btn.textContent = input.type === 'password' ? '显示' : '隐藏'
    btn.setAttribute('aria-label', btn.textContent + '密码')
    input.focus()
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
  try {
    const state = await session()
    if (state.authenticated) return location.replace('/')
    if (!state.configured) throw Error('站主尚未初始化。请在服务器项目目录运行 npm run owner:init，设置密码后重新检查。')
    setStatus('ready', '服务在线')
    tabs.hidden = false
    switchMode(mode, true)
  } catch (e) {
    setStatus('error', '连接异常')
    message.textContent = e instanceof TypeError ? '无法连接 Echo，请检查网络或服务。' : e.message
    retry.hidden = false
  }
}

retry.onclick = () => location.reload()

loginForm.onsubmit = async e => {
  e.preventDefault()
  const submit = loginForm.querySelector('[type=submit]')
  if (submit.disabled || loginForm.hidden) return
  submit.disabled = true
  setStatus('pending', '验证中')
  submit.textContent = '正在登录…'
  loginError.textContent = ''
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: username.value.trim(),
        password: password.value,
        remember: loginRemember.checked,
      }),
    })
    const result = await res.json().catch(() => ({}))
    if (!res.ok) throw Error(result.error || '登录失败，请重试。')
    if (!(await session()).authenticated) throw Error('登录未生效，请允许此站点使用 Cookie。')
    password.value = ''
    location.replace('/')
  } catch (e) {
    const offline = e instanceof TypeError
    setStatus(offline ? 'error' : 'ready', offline ? '连接异常' : '服务在线')
    loginError.textContent = offline ? '无法连接 Echo，请重试。' : e.message
    password.select()
    submit.textContent = '登录 Echo →'
    submit.disabled = false
  }
}

registerForm.onsubmit = async e => {
  e.preventDefault()
  const submit = registerForm.querySelector('[type=submit]')
  if (submit.disabled || registerForm.hidden) return
  registerError.textContent = ''
  if (regPassword.value !== regConfirm.value) {
    registerError.textContent = '两次输入的密码不一致。'
    regConfirm.select()
    return
  }
  submit.disabled = true
  setStatus('pending', '创建中')
  submit.textContent = '正在注册…'
  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: inviteCode.value.trim(),
        username: regUsername.value.trim(),
        password: regPassword.value,
        remember: regRemember.checked,
      }),
    })
    const result = await res.json().catch(() => ({}))
    if (!res.ok) throw Error(result.error || '注册失败，请检查邀请码与填写内容。')
    if (!(await session()).authenticated) throw Error('注册已完成，但会话未生效，请允许此站点使用 Cookie 后登录。')
    regPassword.value = ''
    regConfirm.value = ''
    location.replace('/')
  } catch (e) {
    const offline = e instanceof TypeError
    setStatus(offline ? 'error' : 'ready', offline ? '连接异常' : '服务在线')
    registerError.textContent = offline ? '无法连接 Echo，请重试。' : e.message
    submit.textContent = '注册并进入 Echo →'
    submit.disabled = false
  }
}

function startSky() {
  const canvas = document.querySelector('#sky')
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (!canvas || reduced.matches) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  let w = 0, h = 0, stars = [], meteors = [], next = 1.2, frame = 0, last = 0, elapsed = 0
  const rand = (a, b) => a + Math.random() * (b - a)
  function resize() {
    w = Math.max(1, innerWidth); h = Math.max(1, innerHeight)
    const dpr = Math.min(devicePixelRatio || 1, 1.5)
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const count = Math.min(85, Math.max(36, Math.round((w * h) / 16000)))
    stars = Array.from({ length: count }, () => ({
      x: Math.random(), y: Math.random(), r: rand(0.6, 1.8),
      base: rand(0.25, 0.78), speed: rand(0.8, 2.2), phase: rand(0, Math.PI * 2),
      color: Math.random() < 0.35 ? '#c6e6ff' : Math.random() < 0.55 ? '#e4d4ff' : '#ffffff',
    }))
  }
  function tick(now) {
    if (document.hidden || reduced.matches) { frame = 0; return }
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 0.016
    last = now; elapsed += dt
    ctx.clearRect(0, 0, w, h)
    for (const s of stars) {
      ctx.globalAlpha = Math.max(0.08, Math.min(0.95, s.base + Math.sin(elapsed * s.speed + s.phase) * 0.32))
      ctx.fillStyle = s.color
      ctx.beginPath(); ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2); ctx.fill()
    }
    next -= dt
    if (next <= 0 && meteors.length < 2) {
      const ang = (152 + rand(-6, 6)) * (Math.PI / 180)
      const spd = rand(0.32, 0.52)
      meteors.push({ x: rand(0.25, 0.98), y: rand(0.04, 0.35), vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, len: rand(0.09, 0.16), life: 0, max: rand(0.9, 1.4) })
      next = rand(1.8, 4.2)
    }
    for (let i = meteors.length - 1; i >= 0; i--) {
      const m = meteors[i]
      m.life += dt; m.x += m.vx * dt; m.y += m.vy * dt
      if (m.life >= m.max || m.x < -0.2 || m.y > 0.9) { meteors.splice(i, 1); continue }
      const p = m.life / m.max
      const fade = p < 0.2 ? p / 0.2 : Math.pow(1 - (p - 0.2) / 0.8, 1.35)
      const hx = m.x * w, hy = m.y * h, sc = Math.min(w, h)
      const mag = Math.hypot(m.vx, m.vy)
      const tx = hx - (m.vx / mag) * m.len * sc, ty = hy - (m.vy / mag) * m.len * sc
      const g = ctx.createLinearGradient(hx, hy, tx, ty)
      g.addColorStop(0, `rgba(255,255,255,${0.9 * fade})`)
      g.addColorStop(0.3, `rgba(145,241,213,${0.48 * fade})`)
      g.addColorStop(1, 'rgba(145,241,213,0)')
      ctx.globalAlpha = 1; ctx.strokeStyle = g; ctx.lineWidth = 1.6; ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(tx, ty); ctx.stroke()
    }
    ctx.globalAlpha = 1
    frame = requestAnimationFrame(tick)
  }
  const run = () => { if (!frame && !document.hidden && !reduced.matches) { last = 0; frame = requestAnimationFrame(tick) } }
  resize()
  addEventListener('resize', resize)
  document.addEventListener('visibilitychange', () => document.hidden ? (cancelAnimationFrame(frame), frame = 0) : run())
  run()
}

startSky()
start()
