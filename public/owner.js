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

const params = new URLSearchParams(location.search)
const initialInvite = (params.get('invite') || '').trim()
if (initialInvite) {
  inviteCode.value = initialInvite
  try { history.replaceState(null, '', '/') } catch { /* ignore */ }
}

let mode = initialInvite ? 'register' : 'login'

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
  try {
    const state = await session()
    if (state.authenticated) return location.replace('/')
    if (!state.configured) throw Error('站主尚未初始化。请在服务器项目目录运行 npm run owner:init，设置密码后重新检查。')
    tabs.hidden = false
    switchMode(mode, true)
  } catch (e) {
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
    loginError.textContent = e instanceof TypeError ? '无法连接 Echo，请重试。' : e.message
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
    registerError.textContent = e instanceof TypeError ? '无法连接 Echo，请重试。' : e.message
    submit.textContent = '注册并进入 Echo →'
    submit.disabled = false
  }
}

start()
