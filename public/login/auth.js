import {
  bindValidationUI,
  clearFormInvalid,
  formatInviteValue,
  isInviteFormatValid,
  setFieldInvalid,
} from './validation.js'

export function createAuth(motion) {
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
  const androidDownload = document.querySelector('#android-download')
  const androidDownloadLabel = document.querySelector('#android-download-label')

  async function checkAndroidApk() {
    if (!androidDownload || window.AndroidBridge) return
    try {
      const res = await fetch('/api/app/android/latest', { cache: 'no-store' })
      if (!res.ok) return
      const info = await res.json()
      if (info?.available === true && info.versionName) {
        if (androidDownloadLabel) androidDownloadLabel.textContent = `下载 Android 客户端（v${info.versionName}）`
        androidDownload.href = info.downloadUrl || '/api/app/android/apk'
        androidDownload.hidden = false
      }
    } catch { /* keep hidden when unavailable */ }
  }

  const validation = bindValidationUI({
    username, password, loginCaps,
    inviteCode, inviteHint,
    regUsername, regUserHint,
    regPassword, regPwdHint,
    regConfirm, regConfirmHint,
    regCaps,
  })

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
      ? '验证身份，进入你的私密空间。'
      : '输入邀请码，创建你的独立账号。'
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
    checkAndroidApk()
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

    setStatus('pending', '验证中')
    setButtonState(submit, { label: '登录中…', loading: true, disabled: true })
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
      setStatus('ready', '已进入')
      await motion.success(submit, '已进入 Echo', setButtonState)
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
      registerError.textContent = '请输入有效的邀请码（例如 ECHO-XXXX-XXXX-XXXX）。'
      setFieldInvalid(inviteCode, true)
      motion.shake()
      inviteCode.focus()
      return
    }
    if (!validation.checkRegUsername(true)) {
      registerError.textContent = '请检查用户名格式（3–24 位字母、数字、下划线或短横线，且以字母或数字开头）。'
      motion.shake()
      regUsername.focus()
      return
    }
    if (!validation.checkRegPassword(true)) {
      registerError.textContent = '密码需为 8–128 位有效字符，且不能只填空格。'
      motion.shake()
      regPassword.focus()
      return
    }
    if (!validation.checkRegConfirm(true)) {
      registerError.textContent = '两次输入的密码不一致，请核对后重试。'
      motion.shake()
      regConfirm.select()
      return
    }

    setStatus('pending', '创建中')
    setButtonState(submit, { label: '创建账号中…', loading: true, disabled: true })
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
      setStatus('ready', '已进入')
      await motion.success(submit, '欢迎加入 Echo', setButtonState)
      location.replace('/')
    } catch (e) {
      const offline = e instanceof TypeError
      setStatus(offline ? 'error' : 'ready', offline ? '连接异常' : '在线')
      registerError.textContent = offline ? '无法连接 Echo，请检查网络后重试。' : e.message
      motion.shake()
      setButtonState(submit, { label: '注册并进入 Echo', loading: false, disabled: false })
    }
  }

  return { start }
}
