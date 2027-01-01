import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createEchoServer } from '../server.mjs'
import { setOwnerPassword } from '../auth.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const distDir = join(root, 'dist')

function findBrowser() {
  const candidates = [
    process.env.ECHO_BROWSER,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean)
  return candidates.find(path => existsSync(path))
}

async function launchBrowser(executablePath) {
  const userDataDir = await mkdtemp(join(tmpdir(), 'echo-cdp-'))
  const child = spawn(executablePath, [
    '--headless=new',
    '--disable-gpu',
    '--disable-crash-reporter',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`Browser failed to expose CDP endpoint:\n${stderr}`)), 15000)
    const onData = chunk => {
      stderr += chunk.toString('utf8')
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    }
    child.stderr.on('data', onData)
    child.stdout.on('data', onData)
    child.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`Browser exited early (${code}):\n${stderr}`))
    })
  })

  const { port } = new URL(wsUrl)
  const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`)
  const targets = await targetsRes.json()
  const pageTarget = targets.find(t => t.type === 'page') || targets[0]
  if (!pageTarget?.webSocketDebuggerUrl) throw new Error('No page target available')

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })

  let nextId = 1
  const pending = new Map()
  const pageErrors = []
  let nextDialogAction = null
  const dialogMessages = []
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params?.exceptionDetails
      pageErrors.push(details?.exception?.description || details?.text || 'Runtime exception')
    } else if (msg.method === 'Page.javascriptDialogOpening') {
      dialogMessages.push(msg.params?.message || '')
      const accept = nextDialogAction !== null ? nextDialogAction : true
      nextDialogAction = null
      send('Page.handleJavaScriptDialog', { accept }).catch(() => {})
    }
  })

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed')
    }
    return res.result?.value
  }

  async function waitFor(predicateJs, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const value = await evaluate(predicateJs)
        if (value) return value
      } catch { /* navigation in progress */ }
      await new Promise(r => setTimeout(r, 80))
    }
    throw new Error(`Timed out waiting for: ${predicateJs}`)
  }

  async function goto(url) {
    await send('Page.navigate', { url })
    await waitFor('document.readyState === "complete"')
  }

  async function reload() {
    await send('Page.reload', { ignoreCache: true })
    await waitFor('document.readyState === "complete"')
  }

  async function close() {
    try { ws.close() } catch { /* ignore */ }
    child.kill()
    await Promise.race([once(child, 'exit'), new Promise(r => setTimeout(r, 2000))])
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
  }

  function onNextDialog(accept) {
    nextDialogAction = accept
  }

  return { send, evaluate, waitFor, goto, reload, onNextDialog, dialogMessages, pageErrors, close }
}

const browserPath = findBrowser()
const hasBuild = existsSync(join(distDir, 'index.html')) && existsSync(join(distDir, 'owner.html'))

test('browser smoke: owner login, invite registration, semantic format rendering, and long-chat windowing', {
  skip: !browserPath ? 'No local Chromium/Edge binary found' : !hasBuild ? 'dist/ not built yet' : false,
  timeout: 60000,
}, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'echo-smoke-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }).catch(() => {}))
  const ownerPassword = randomBytes(18).toString('base64url')
  await setOwnerPassword(dataDir, ownerPassword)
  const server = await createEchoServer({ directory: dataDir, assets: distDir })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await once(server, 'close').catch(() => {})
  })
  const origin = `http://127.0.0.1:${server.address().port}`

  const browser = await launchBrowser(browserPath)
  t.after(() => browser.close())

  // 1. Login page loads cleanly with trimmed copy & decorative a11y semantics
  await browser.goto(`${origin}/`)
  await browser.waitFor('document.querySelector("#login-form") && !document.querySelector("#login-form").hidden')

  const loginAudit = await browser.evaluate(`(() => {
    const gallery = document.querySelector('.gallery')
    const quote = document.querySelector('#quote')
    const bodyText = document.body.textContent || ''
    return {
      hasPrivateSpace: bodyText.includes('私密空间'),
      hasPromoCopy: bodyText.includes('正在等你'),
      hasTrustList: !!document.querySelector('.trust'),
      galleryAriaHidden: gallery?.getAttribute('aria-hidden'),
      galleryPointerEvents: gallery && getComputedStyle(gallery).pointerEvents,
      quoteAriaHidden: quote?.getAttribute('aria-hidden'),
      quotePointerEvents: quote && getComputedStyle(quote).pointerEvents,
      quoteHasTitle: quote?.hasAttribute('title'),
    }
  })()`)
  assert.equal(loginAudit.hasPrivateSpace, true)
  assert.equal(loginAudit.hasPromoCopy, false)
  assert.equal(loginAudit.hasTrustList, false)
  assert.equal(loginAudit.galleryAriaHidden, 'true')
  assert.equal(loginAudit.galleryPointerEvents, 'none')
  assert.equal(loginAudit.quoteAriaHidden, 'true')
  assert.equal(loginAudit.quotePointerEvents, 'none')
  assert.equal(loginAudit.quoteHasTitle, false)

  // 2. Owner signs in via the real form
  await browser.evaluate(`(() => {
    const u = document.querySelector('#username')
    const p = document.querySelector('#password')
    u.value = 'admin'
    p.value = ${JSON.stringify(ownerPassword)}
    u.dispatchEvent(new Event('input', { bubbles: true }))
    p.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#login-form [type=submit]').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".sidebar") && !!document.querySelector(".card")')

  // Create an invite code as the signed-in owner
  const inviteCode = await browser.evaluate(`(async () => {
    const res = await fetch('/api/admin/invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'smoke-test', expiresInHours: 1, maxUses: 1 }),
    })
    const data = await res.json()
    return data.code
  })()`)
  assert.match(inviteCode, /^ECHO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)

  // Log out owner to test member invite registration
  await browser.evaluate(`fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })`)

  // 3. Invite registration flow via ?invite=CODE
  await browser.goto(`${origin}/?invite=${encodeURIComponent(inviteCode)}`)
  await browser.waitFor('document.querySelector("#register-form") && !document.querySelector("#register-form").hidden')
  const bannerCode = await browser.evaluate('document.querySelector("#invite-banner-code")?.textContent')
  assert.equal(bannerCode, inviteCode)

  await browser.evaluate(`(() => {
    const set = (sel, val) => {
      const el = document.querySelector(sel)
      el.value = val
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    set('#reg-username', 'smoke_user')
    set('#reg-password', 'SmokePass123!')
    set('#reg-confirm', 'SmokePass123!')
    document.querySelector('#register-form [type=submit]').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".sidebar") && !!document.querySelector(".card")')

  // 4. Seed formatted messages, a long conversation, & 回灯岛 via SQLite APIs, then reload
  const sessionState = await browser.evaluate(`fetch('/api/session', { cache: 'no-store' }).then(r => r.json())`)
  assert.equal(sessionState.authenticated, true)
  assert.equal(sessionState.user.username, 'smoke_user')

  const seededIds = await browser.evaluate(`(async () => {
    const postJson = async (url, body, method = 'POST') => {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status))
      return data
    }
    const w1 = await postJson('/api/worlds', {
      name: '星野澪',
      characters: [{ templateId: 'mio', name: '星野澪', subtitle: '深夜电台的温柔主播', image: '/portraits/mio.webp', persona: '温柔电台主播' }],
      scenes: [{
        title: '星野澪',
        kind: 'dynamic',
        present: ['星野澪'],
        messages: [
          { role: 'assistant', author: '星野澪', speaker: '星野澪', content: '*她轻轻合上笔记本。*\\n今晚的风很舒服。\\n〔其实我一直都在等你开口。〕' },
          { role: 'user', content: '我也是。' },
          { role: 'assistant', author: '星野澪', speaker: '星野澪', content: '〔如果能一直这样聊下去就好了。〕' },
        ],
      }],
    })
    const longMessages = Array.from({ length: 75 }, (_, i) => ({
      role: i % 2 ? 'user' : 'assistant',
      ...(i % 2 ? {} : { author: '陆时川', speaker: '陆时川' }),
      content: i === 0 ? '最早的开场白' : ('第 ' + (i + 1) + ' 条消息'),
    }))
    const w2 = await postJson('/api/worlds', {
      name: '陆时川',
      characters: [{ templateId: 'lu', name: '陆时川', subtitle: '侦探', image: '/portraits/lu.webp', persona: '私人侦探' }],
      scenes: [{ title: '陆时川', kind: 'dynamic', present: ['陆时川'], messages: longMessages }],
    })
    await postJson('/api/prefs', {
      huideng: {
        run: 'smoke-run',
        events: [],
        chats: {
          isleXia: [{ role: 'assistant', content: '*她抬头看了一眼灯塔。*\\n船快靠岸了。\\n〔希望这封信来得及。〕' }],
        },
      },
    }, 'PUT')
    location.hash = 'world/' + w1.id
    return { w1Id: w1.id, w2Id: w2.id }
  })()`)
  await browser.reload()
  await browser.waitFor('document.querySelectorAll(".message").length === 3')

  const rendered = await browser.evaluate(`(() => {
    const first = document.querySelectorAll('.message')[0]
    return {
      action: first.querySelector('.message-action')?.textContent,
      thought: first.querySelector('.message-thought')?.textContent,
      bubbleText: first.querySelector('.bubble')?.textContent,
    }
  })()`)
  assert.equal(rendered.action, '她轻轻合上笔记本。')
  assert.equal(rendered.thought, '其实我一直都在等你开口。')
  assert.ok(!rendered.bubbleText.includes('*'))
  assert.ok(!rendered.bubbleText.includes('〔'))
  assert.ok(!rendered.bubbleText.includes('〕'))

  // Open message actions and verify both plain copy & semantic/raw copy buttons exist
  await browser.evaluate(`document.querySelectorAll('.message')[0].querySelector('.read-actions').click()`)
  await browser.waitFor('!!document.querySelector(".message-buttons")')
  const copyLabels = await browser.evaluate(`Array.from(document.querySelectorAll('.message-buttons button')).map(b => b.getAttribute('aria-label'))`)
  assert.ok(copyLabels.includes('复制纯文本'))
  assert.ok(copyLabels.includes('复制原格式'))

  // Open lightweight format guide from the footer '?' button
  await browser.evaluate(`document.querySelector('.format-help-btn').click()`)
  await browser.waitFor('!!document.querySelector(".format-guide-list")')
  const guideText = await browser.evaluate(`document.querySelector('.format-guide-list').textContent`)
  assert.ok(guideText.includes('*文字*') && guideText.includes('〔文字〕'))
  await browser.evaluate(`document.querySelector('dialog[open] .primary').click()`)

  // Toggle "显示角色心声" OFF in Appearance and verify thought hiding + fallback placeholder
  await browser.evaluate(`document.querySelector('.appearance-trigger').click()`)
  await browser.waitFor('!!document.querySelector(".thoughts-toggle input")')
  const speechCount = await browser.evaluate(`document.querySelectorAll('.speech-switch button').length`)
  assert.equal(speechCount, 3)
  await browser.evaluate(`(() => {
    document.querySelector('.thoughts-toggle input').click()
    document.querySelector('dialog[open] .primary').click()
  })()`)
  await browser.waitFor('document.querySelectorAll(".message .message-thought").length === 0')

  const afterHide = await browser.evaluate(`(() => {
    const msgs = document.querySelectorAll('.message')
    return {
      firstBubble: msgs[0].querySelector('.bubble').textContent,
      thirdBubble: msgs[2].querySelector('.bubble').textContent,
      thirdHasTyping: !!msgs[2].querySelector('.typing'),
    }
  })()`)
  assert.ok(afterHide.firstBubble.includes('今晚的风很舒服。'))
  assert.ok(!afterHide.firstBubble.includes('其实我一直都在等你开口'))
  assert.equal(afterHide.thirdBubble, '（心声已隐藏）')
  assert.equal(afterHide.thirdHasTyping, false)

  // 5. Verify long-conversation chunked rendering ("显示更早的消息")
  await browser.evaluate(`location.hash = 'world/' + ${JSON.stringify(seededIds.w2Id)}`)
  await browser.waitFor('!!document.querySelector(".load-earlier")')
  const initialCount = await browser.evaluate(`document.querySelectorAll('.message').length`)
  assert.equal(initialCount, 60)
  await browser.evaluate(`document.querySelector('.load-earlier').click()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 75')

  // 6. Verify Worlds overview shows unified worlds AND 回灯岛 tab respects hidden thoughts
  await browser.evaluate(`location.hash = 'worlds'`)
  await browser.waitFor('document.querySelectorAll(".world-card").length >= 2')
  await browser.evaluate(`Array.from(document.querySelectorAll('.worlds-switch button')).find(b => b.textContent.includes('回灯岛')).click()`)
  await browser.waitFor('document.querySelectorAll(".islander").length === 3')
  const worldPreview = await browser.evaluate(`document.querySelector('.islander .islander-status span').textContent`)
  assert.ok(worldPreview.includes('船快靠岸了'))
  assert.ok(!worldPreview.includes('*'))
  assert.ok(!worldPreview.includes('〔'))
  assert.ok(!worldPreview.includes('希望这封信来得及'))

  // 7. Verify Settings -> ConnectionForm mobile-safe API Key input, presets, and test/discover buttons
  await browser.evaluate(`document.querySelector('.profile').click()`)
  await browser.waitFor('!!document.querySelector(".add-models")')
  await browser.evaluate(`Array.from(document.querySelectorAll('.add-models button')).find(b => b.textContent.includes('自定义中转')).click()`)
  await browser.waitFor('!!document.querySelector("#conn-key")')
  await browser.evaluate(`Array.from(document.querySelectorAll('.preset-chips button')).find(b => b.textContent === 'OpenRouter')?.click()`)
  await browser.waitFor('document.querySelector("#conn-base")?.value === "https://openrouter.ai/api/v1"')
  const keyFormCheck = await browser.evaluate(`(() => {
    const keyInput = document.querySelector('#conn-key')
    const baseInput = document.querySelector('#conn-base')
    const style = getComputedStyle(keyInput)
    return {
      keyType: keyInput.type,
      keyAutoComplete: keyInput.getAttribute('autocomplete'),
      userSelect: style.userSelect || style.webkitUserSelect,
      hasPasteBtn: !!document.querySelector('button[aria-label="粘贴 API Key"]'),
      hasRevealBtn: !!document.querySelector('button[aria-label="显示 API Key"]'),
      baseAfterPreset: baseInput.value,
      hasEndpointPreview: (document.querySelector('.field-note.ok')?.textContent || '').includes('/chat/completions'),
      hasDiscoverBtn: Array.from(document.querySelectorAll('dialog[open] button')).some(b => b.textContent.includes('拉取')),
      hasTestBtn: Array.from(document.querySelectorAll('dialog[open] button')).some(b => b.textContent.includes('测试')),
    }
  })()`)
  assert.equal(keyFormCheck.keyType, 'text')
  assert.equal(keyFormCheck.keyAutoComplete, 'off')
  assert.equal(keyFormCheck.userSelect, 'text')
  assert.equal(keyFormCheck.hasPasteBtn, true)
  assert.equal(keyFormCheck.hasRevealBtn, true)
  assert.equal(keyFormCheck.baseAfterPreset, 'https://openrouter.ai/api/v1')
  assert.equal(keyFormCheck.hasEndpointPreview, true)
  assert.equal(keyFormCheck.hasDiscoverBtn, true)
  assert.equal(keyFormCheck.hasTestBtn, true)

  // 8. Verify layered Back hierarchy: dirty confirm guard -> sub-dialog -> Settings -> page
  browser.onNextDialog(false)
  await browser.evaluate(`history.back()`)
  await browser.waitFor('!!document.querySelector("#conn-key")')
  assert.ok(browser.dialogMessages.at(-1)?.includes('放弃'))

  browser.onNextDialog(true)
  await browser.evaluate(`history.back()`)
  await browser.waitFor('!!document.querySelector(".add-models") && !document.querySelector("#conn-key")')
  await browser.evaluate(`history.back()`)
  await browser.waitFor('!document.querySelector("dialog[open]")')

  // Open character editor and verify spacious persona box + back button dismissal
  await browser.evaluate(`document.querySelector('.create').click()`)
  await browser.waitFor('!!document.querySelector("#role-persona")')
  const editorCheck = await browser.evaluate(`(() => {
    const el = document.querySelector('#role-persona')
    return { rows: Number(el.getAttribute('rows')), height: Math.round(el.getBoundingClientRect().height) }
  })()`)
  assert.ok(editorCheck.rows >= 7)
  assert.ok(editorCheck.height >= 160, `Expected spacious persona textarea, got ${editorCheck.height}px`)
  await browser.evaluate(`history.back()`)
  await browser.waitFor('!document.querySelector("dialog[open]")')

  // Switch home -> scroll to trigger scroll-reveal -> chats -> groups -> one Back returns straight to home
  await browser.evaluate(`Array.from(document.querySelectorAll('.sidebar nav button')).find(b => b.textContent.includes('发现角色')).click()`)
  await browser.waitFor('document.querySelectorAll(".card").length > 0')
  await browser.evaluate(`document.querySelector('.browse').scrollTop = 320`)
  await browser.waitFor('document.querySelectorAll(".card.is-revealed").length > 0')
  await browser.evaluate(`Array.from(document.querySelectorAll('.sidebar nav button')).find(b => b.textContent.includes('我的对话')).click()`)
  await browser.waitFor('document.querySelectorAll(".thread").length >= 2')
  const threadGlass = await browser.evaluate(`getComputedStyle(document.querySelector('.thread')).backdropFilter || getComputedStyle(document.querySelector('.thread')).webkitBackdropFilter`)
  assert.match(threadGlass, /blur/)
  await browser.evaluate(`Array.from(document.querySelectorAll('.sidebar nav button')).find(b => b.textContent.includes('角色群聊')).click()`)
  await browser.waitFor('location.hash === "#groups"')
  await browser.evaluate(`history.back()`)
  await browser.waitFor('location.hash === "" && !!document.querySelector(".hero")')

  // 9. E2E regression: Discover preview -> first message delivered intact, <<<ECHO_STATE>>> applied,
  //    409 conflict preserves draft without force-overwriting, and ensemble group replies persist!
  const mockRequests = []
  let failNextLlm = 0
  let customResponder = null
  const mockLlm = createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c)).on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      mockRequests.push(payload)
      if (failNextLlm > 0) {
        failNextLlm--
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'simulated upstream failure' } }))
        return
      }
      const sys = payload.messages?.[0]?.content || ''
      let content = customResponder ? customResponder(payload) : null
      if (content === null || content === undefined) {
        content = '喵，收到了！\n<<<ECHO_STATE>>>\n{"timeDeltaMin":45}'
        if (sys.includes('现场记录员')) {
          content = JSON.stringify({
            turns: [
              { speaker: '姐姐', content: '饭快好了，先洗手。' },
              { speaker: '妈妈', content: '今天炖了排骨汤。' },
            ],
          })
        } else if (sys.includes('你就是「姐姐」')) {
          content = '行，我帮你把书拿下来。'
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content } }] }))
    })
  })
  mockLlm.listen(0, '127.0.0.1')
  await once(mockLlm, 'listening')
  t.after(() => new Promise(r => mockLlm.close(() => r())))
  const mockBase = `http://127.0.0.1:${mockLlm.address().port}/v1`

  // Sign back in as owner so localhost mock relay is allowed
  await browser.evaluate(`fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })`)
  await browser.goto(`${origin}/`)
  await browser.waitFor('document.querySelector("#login-form") && !document.querySelector("#login-form").hidden')
  await browser.evaluate(`(() => {
    const u = document.querySelector('#username')
    const p = document.querySelector('#password')
    u.value = 'admin'
    p.value = ${JSON.stringify(ownerPassword)}
    u.dispatchEvent(new Event('input', { bubbles: true }))
    p.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#login-form [type=submit]').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".sidebar") && !!document.querySelector(".card")')

  // Register mock text model & activate as default provider
  await browser.evaluate(`(async () => {
    const res = await fetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'MockLLM', kind: 'relay', purpose: 'text', base: ${JSON.stringify(mockBase)}, model: 'mock-1', key: 'sk-local-mock' }),
    })
    const saved = await res.json()
    const id = saved.id || saved.models?.[0]?.id
    await fetch('/api/prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: id }),
    })
  })()`)
  await browser.reload()
  await browser.waitFor('!!document.querySelector(".card")')

  // Open a Discover role card -> preview only (0 worlds created yet)
  await browser.evaluate(`document.querySelector('.card-main').click()`)
  await browser.waitFor('!!document.querySelector(".composer textarea")')
  const beforeSendCount = await browser.evaluate(`fetch('/api/worlds').then(r => r.json()).then(w => w.length)`)
  assert.equal(beforeSendCount, 0, 'pure preview must create 0 worlds')

  // Send first message "我想寄一封信" -> verify model sees exact message & <<<ECHO_STATE>>> advances clock 19:30 -> 20:15
  await browser.evaluate(`(() => {
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '我想寄一封信')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 3 && !document.querySelector(".room[aria-busy=true]")')

  const firstChatReq = mockRequests.at(-1)
  const sentUserMsgs = (firstChatReq?.messages || []).filter(m => m.role === 'user').map(m => m.content)
  assert.ok(sentUserMsgs.includes('我想寄一封信'), `Expected model to receive exact first user message, got: ${JSON.stringify(sentUserMsgs)}`)
  assert.ok(!sentUserMsgs.includes('（沉默，没有开口）'), 'Preview ID mismatch must NOT drop first message')

  const firstReplyText = await browser.evaluate(`document.querySelectorAll('.message')[2].querySelector('.bubble').textContent`)
  assert.ok(firstReplyText.includes('喵，收到了！'))
  assert.ok(!firstReplyText.includes('<<<ECHO_STATE>>>'), 'State directive must be stripped from saved bubble text')

  const worldsAfterFirst = await browser.evaluate(`fetch('/api/worlds').then(r => r.json())`)
  assert.equal(worldsAfterFirst.length, 1)
  assert.equal(worldsAfterFirst[0].clock.hour, 20)
  assert.equal(worldsAfterFirst[0].clock.minute, 15)

  // Verify 409 conflict: bump revision externally, then send -> must NOT force-write over server
  const activeWId = worldsAfterFirst[0].id
  await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(activeWId)} + '/ops', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ops: [{ op: 'update_world', data: { premise: '另一设备已修改' } }] }),
  })`)
  await browser.evaluate(`(() => {
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '冲突测试消息')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".error-box") && !document.querySelector(".room[aria-busy=true]")')
  const worldAfterConflict = await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(activeWId)}).then(r => r.json())`)
  const activeMsgsAfterConflict = worldAfterConflict.messagesByScene[worldAfterConflict.activeSceneId]
  assert.equal(activeMsgsAfterConflict.some(m => m.content === '冲突测试消息'), false, '409 conflict MUST NOT force-commit message to server')
  const restoredComposerVal = await browser.evaluate(`document.querySelector('.composer textarea').value`)
  assert.equal(restoredComposerVal, '冲突测试消息', 'unsent message must be restored into composer on 409 conflict')

  // Verify ensemble (同屏) carries full world rules, directorNotes, tempDirection & public memories and persists replies
  const ensembleWorld = await browser.evaluate(`(async () => {
    const res = await fetch('/api/worlds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '客厅同屏测试',
        rules: '家庭日常严禁科幻设定',
        characters: [
          { name: '姐姐', persona: '嘴硬心软的大姐' },
          { name: '妈妈', persona: '温和的妈妈' },
        ],
        memories: [
          { scope: 'world_fact', content: '家里的老挂钟总是快五分钟', knowers: ['*'] },
        ],
        scenes: [{
          title: '客厅',
          kind: 'fixed',
          present: ['姐姐', '妈妈'],
          settings: { speechMode: 'ensemble', maxSpeakers: 2, autoAdvance: true },
        }],
      }),
    })
    const w = await res.json()
    await fetch('/api/worlds/' + w.id + '/ops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ops: [
          { op: 'set_long_direction', data: { text: '全员保持松弛斗嘴的家庭氛围' } },
          { op: 'set_temp_direction', data: { sceneId: w.activeSceneId, text: '今晚讨论排骨汤和周末聚餐' } },
        ],
      }),
    })
    location.hash = 'world/' + w.id
    return w
  })()`)
  await browser.waitFor('document.querySelector(".chat-title-stack b")?.textContent === "客厅同屏测试"')
  await browser.evaluate(`(() => {
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '今晚吃什么？')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 3 && !document.querySelector(".room[aria-busy=true]")')
  const ensemblePromptText = JSON.stringify(mockRequests.at(-1))
  assert.ok(ensemblePromptText.includes('家庭日常严禁科幻设定'), 'Ensemble prompt must carry world rules')
  assert.ok(ensemblePromptText.includes('全员保持松弛斗嘴的家庭氛围'), 'Ensemble prompt must carry long-term direction')
  assert.ok(ensemblePromptText.includes('今晚讨论排骨汤和周末聚餐'), 'Ensemble prompt must carry scene tempDirection')
  assert.ok(ensemblePromptText.includes('家里的老挂钟总是快五分钟'), 'Ensemble prompt must carry public long-term memories')

  const ensembleAfter = await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(ensembleWorld.id)}).then(r => r.json())`)
  const ensembleMsgs = ensembleAfter.messagesByScene[ensembleAfter.activeSceneId]
  assert.equal(ensembleMsgs.length, 3, 'Ensemble replies must be persisted instead of dropped')
  assert.equal(ensembleMsgs[1].content, '饭快好了，先洗手。')
  assert.equal(ensembleMsgs[2].content, '今天炖了排骨汤。')

  // 10. Issue 6 E2E: Network failure on SQLite commit shows pending-save box, leaves NO phantom messages,
  //     re-saves cleanly with 0 extra LLM calls, and deduplicates lost-response-after-commit retries!
  await browser.evaluate(`(() => {
    window.__origFetch = window.fetch.bind(window)
    window.__interceptTurn = 'fail-before'
    window.fetch = async (url, init) => {
      if (typeof url === 'string' && url.includes('/turn') && window.__interceptTurn === 'fail-before') {
        window.__interceptTurn = 'none'
        throw new TypeError('Simulated network outage before commit')
      }
      if (typeof url === 'string' && url.includes('/turn') && window.__interceptTurn === 'drop-after') {
        window.__interceptTurn = 'none'
        await window.__origFetch(url, init) // Server actually commits!
        throw new TypeError('Simulated connection reset after server commit')
      }
      return window.__origFetch(url, init)
    }
  })()`)
  await browser.evaluate(`(() => {
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '网络中断测试A')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".pending-save-box") && !document.querySelector(".room[aria-busy=true]")')

  const phantomCheck = await browser.evaluate(`(async () => {
    const uiCount = document.querySelectorAll('.message').length
    const w = await window.__origFetch('/api/worlds/' + ${JSON.stringify(ensembleWorld.id)}).then(r => r.json())
    const dbMsgs = w.messagesByScene[w.activeSceneId]
    return { uiCount, dbCount: dbMsgs.length, hasPending: !!document.querySelector('.pending-save-box') }
  })()`)
  assert.equal(phantomCheck.uiCount, 3, 'Failed commit MUST NOT leave phantom messages in UI message list')
  assert.equal(phantomCheck.dbCount, 3, 'Failed commit has not written to DB yet')
  assert.equal(phantomCheck.hasPending, true)

  const reqsBeforeResave = mockRequests.length
  await browser.evaluate(`document.querySelector('.pending-save-box .primary').click()`)
  await browser.waitFor('!document.querySelector(".pending-save-box") && document.querySelectorAll(".message").length === 6')
  assert.equal(mockRequests.length, reqsBeforeResave, 'Re-saving pending reply MUST NOT re-invoke LLM')

  // Lost-response after commit -> re-save must deduplicate cleanly without duplicating messages!
  await browser.evaluate(`window.__interceptTurn = 'drop-after'`)
  await browser.evaluate(`(() => {
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '响应丢失幂等测试B')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".pending-save-box") && !document.querySelector(".room[aria-busy=true]")')
  const reqsBeforeDedupeResave = mockRequests.length
  await browser.evaluate(`document.querySelector('.pending-save-box .primary').click()`)
  await browser.waitFor('!document.querySelector(".pending-save-box") && document.querySelectorAll(".message").length === 9')
  assert.equal(mockRequests.length, reqsBeforeDedupeResave, 'Idempotent re-save MUST NOT call LLM')
  const afterDedupe = await browser.evaluate(`window.__origFetch('/api/worlds/' + ${JSON.stringify(ensembleWorld.id)}).then(r => r.json())`)
  assert.equal(afterDedupe.messagesByScene[afterDedupe.activeSceneId].length, 9, 'Idempotent re-save MUST NOT duplicate committed bubbles')
  await browser.evaluate(`if (window.__origFetch) { window.fetch = window.__origFetch; delete window.__origFetch }`)

  // 11. Issue 7 E2E: 3-person group targeted @姐姐 -> LLM 502 -> Retry calls ONLY 姐姐 -> Undo removes BOTH user + reply!
  //     Also verify departed targeted speaker refuses retry cleanly without widening!
  const trioWorld = await browser.evaluate(`(async () => {
    const res = await fetch('/api/worlds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '三人重试测试',
        characters: [
          { name: '姐姐', persona: '嘴硬心软的大姐' },
          { name: '堂姐', persona: '大学生堂姐' },
          { name: '妈妈', persona: '温和的妈妈' },
        ],
        scenes: [{
          title: '客厅',
          kind: 'fixed',
          present: ['姐姐', '堂姐', '妈妈'],
          settings: { speechMode: 'all', maxSpeakers: 3, autoAdvance: false },
        }],
      }),
    })
    const w = await res.json()
    location.hash = 'world/' + w.id
    return w
  })()`)
  await browser.waitFor('document.querySelector(".chat-title-stack b")?.textContent === "三人重试测试" && !!document.querySelector("button[aria-label=\'@姐姐\']")')

  // Click @姐姐 target chip, fail next LLM once, send message
  failNextLlm = 1
  await browser.evaluate(`(() => {
    document.querySelector('button[aria-label="@姐姐"]').click()
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '姐，帮我拿一下书')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".error-box") && !document.querySelector(".room[aria-busy=true]")')

  const dbAfterFail = await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(trioWorld.id)}).then(r => r.json())`)
  assert.equal(dbAfterFail.messagesByScene[dbAfterFail.activeSceneId].length, 0, 'Failed turn with 0 replies must NOT persist orphan user message')

  // Click "重新发送" -> MUST call ONLY 姐姐 (1 request, NOT 3!)
  const reqsBeforeRetry = mockRequests.length
  await browser.evaluate(`Array.from(document.querySelectorAll('.error-box button')).find(b => b.textContent.includes('重新发送')).click()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 2 && !!document.querySelector("button[aria-label=\'撤回上一轮\']") && !document.querySelector(".room[aria-busy=true]")')
  assert.equal(mockRequests.length - reqsBeforeRetry, 1, 'Targeted retry in 3-person group MUST call ONLY the 1 targeted speaker, not all 3')
  assert.ok(mockRequests.at(-1).messages[0].content.includes('你就是「姐姐」'), 'Retry MUST call 姐姐 specifically')

  // Click "撤回上一轮" -> MUST remove BOTH the user message AND 姐姐's reply together and restore draft!
  await browser.evaluate(`document.querySelector('button[aria-label="撤回上一轮"]').click()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 0')
  const restoredAfterUndo = await browser.evaluate(`document.querySelector('.composer textarea').value`)
  assert.equal(restoredAfterUndo, '姐，帮我拿一下书')
  const dbAfterUndo = await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(trioWorld.id)}).then(r => r.json())`)
  assert.equal(dbAfterUndo.messagesByScene[dbAfterUndo.activeSceneId].length, 0, 'Undo after retry must withdraw BOTH user message and reply')

  // Issue 7B: Departed targeted speaker MUST be refused cleanly on retry (never widen to remaining cast)
  failNextLlm = 1
  await browser.evaluate(`(() => {
    const sisBtn = document.querySelector('button[aria-label="@姐姐"]')
    if (sisBtn.getAttribute('aria-pressed') !== 'true') sisBtn.click()
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '姐，你还在客厅吗？')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".error-box") && !document.querySelector(".room[aria-busy=true]")')

  // Move 姐姐 out of scene via the world panel's presence button
  await browser.evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.bio-char')).find(el => el.textContent.includes('姐姐'))
    row.querySelector('.presence-btn').click()
  })()`)
  await browser.waitFor('!document.querySelector("button[aria-label=\'@姐姐\']")')

  const reqsBeforeDepartedRetry = mockRequests.length
  await browser.evaluate(`Array.from(document.querySelectorAll('.error-box button')).find(b => b.textContent.includes('重新发送')).click()`)
  await browser.waitFor('document.querySelector(".error-box")?.textContent.includes("已离场")')
  assert.equal(mockRequests.length, reqsBeforeDepartedRetry, 'Retry with departed targeted speaker MUST NOT call remaining characters')
  const restoredDepartedDraft = await browser.evaluate(`document.querySelector('.composer textarea').value`)
  assert.equal(restoredDepartedDraft, '姐，你还在客厅吗？')

  // 12. Review f96eaa0 E2E:
  //   - P1-2: Bedroom pending save -> switch to Living Room -> return to Bedroom -> re-save succeeds (200) with 0 extra LLM calls!
  //   - P2-2: Undo -> edit restored draft -> switch scene and return -> edited draft is NOT overwritten by old restored text!
  //   - P1-3: Group turn where 姐姐 advances +60m and 堂姐 replies normally -> regenerate ONLY 堂姐 -> clock stays 20:30!
  const multiSceneWorld = await browser.evaluate(`(async () => {
    const res = await fetch('/api/worlds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '双场景复审测试',
        characters: [
          { name: '姐姐', persona: '温和的大姐' },
          { name: '堂姐', persona: '爽快的堂姐' },
        ],
        scenes: [
          { title: '卧室', kind: 'fixed', present: ['姐姐', '堂姐'], settings: { speechMode: 'all', maxSpeakers: 2, autoAdvance: true } },
          { title: '客厅', kind: 'fixed', present: ['姐姐'], settings: { speechMode: 'all', autoAdvance: true } },
        ],
      }),
    })
    const w = await res.json()
    location.hash = 'world/' + w.id
    return w
  })()`)
  await browser.waitFor('document.querySelector(".chat-title-stack b")?.textContent === "双场景复审测试"')

  // P1-2: Fail commit in 卧室 -> switch to 客厅 -> return to 卧室 -> re-save succeeds with 0 extra LLM calls!
  customResponder = payload => {
    const sys = payload.messages?.[0]?.content || ''
    return sys.includes('你就是「姐姐」')
      ? '先歇一小时再走。\n<<<ECHO_STATE>>>\n{"timeDeltaMin":60}'
      : '好的，我也去收拾。'
  }
  await browser.evaluate(`(() => {
    window.__origFetch2 = window.fetch.bind(window)
    window.__failBedroomTurnOnce = true
    window.fetch = async (url, init) => {
      if (typeof url === 'string' && url.includes('/turn') && window.__failBedroomTurnOnce) {
        window.__failBedroomTurnOnce = false
        throw new TypeError('Simulated offline before save')
      }
      return window.__origFetch2(url, init)
    }
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '我们什么时候出发？')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer .send').click()
  })()`)
  await browser.waitFor('!!document.querySelector(".pending-save-box") && !document.querySelector(".room[aria-busy=true]")')
  await browser.evaluate(`if (window.__origFetch2) { window.fetch = window.__origFetch2; delete window.__origFetch2 }`)

  // Switch 卧室 -> 客厅 -> 卧室
  await browser.evaluate(`Array.from(document.querySelectorAll('.bio-scene-btn')).find(b => b.textContent.includes('客厅')).click()`)
  await browser.waitFor('document.querySelector(".bio-scene-btn.active")?.textContent.includes("客厅")')
  await browser.evaluate(`Array.from(document.querySelectorAll('.bio-scene-btn')).find(b => b.textContent.includes('卧室')).click()`)
  await browser.waitFor('document.querySelector(".bio-scene-btn.active")?.textContent.includes("卧室") && !!document.querySelector(".pending-save-box")')

  const reqsBeforeNavResave = mockRequests.length
  await browser.evaluate(`document.querySelector('.pending-save-box .primary').click()`)
  await browser.waitFor('!document.querySelector(".pending-save-box") && document.querySelectorAll(".message").length === 3 && !!document.querySelector("button[aria-label=\'撤回上一轮\']") && !document.querySelector(".room[aria-busy=true]")')
  assert.equal(mockRequests.length, reqsBeforeNavResave, 'P1-2: re-save after switching scenes MUST NOT re-invoke LLM or hit 409')

  const afterBedroomCommit = await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(multiSceneWorld.id)}).then(r => r.json())`)
  assert.equal(afterBedroomCommit.clock.hour, 20)
  assert.equal(afterBedroomCommit.clock.minute, 30)

  // P1-3: Regenerate ONLY 堂姐 (last message) -> 姐姐's +60m MUST stay 20:30 (NOT revert to 19:31!)
  customResponder = () => '没问题，我换双鞋就行。'
  await browser.evaluate(`(() => {
    const msgs = document.querySelectorAll('.message')
    msgs[msgs.length - 1].querySelector('.read-actions').click()
  })()`)
  await browser.waitFor('!!document.querySelector("[aria-label=\'重新生成\']")')
  await browser.evaluate(`document.querySelector('[aria-label="重新生成"]').click()`)
  await browser.waitFor('document.querySelectorAll(".message")[2]?.textContent.includes("换双鞋") && !document.querySelector(".room[aria-busy=true]")')
  const afterCousinRegen = await browser.evaluate(`fetch('/api/worlds/' + ${JSON.stringify(multiSceneWorld.id)}).then(r => r.json())`)
  assert.equal(afterCousinRegen.clock.hour, 20, 'P1-3: regenerating 堂姐 MUST preserve 姐姐 +60m clock advance')
  assert.equal(afterCousinRegen.clock.minute, 30)

  // P2-2: Undo -> edit restored draft -> switch to 客厅 -> return to 卧室 -> edited draft MUST NOT be overwritten!
  await browser.evaluate(`document.querySelector('button[aria-label="撤回上一轮"]').click()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 0 && document.querySelector(".composer textarea").value === "我们什么时候出发？"')
  await browser.evaluate(`(() => {
    const ta = document.querySelector('.composer textarea')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '改主意了，在家点外卖吧')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await browser.evaluate(`Array.from(document.querySelectorAll('.bio-scene-btn')).find(b => b.textContent.includes('客厅')).click()`)
  await browser.waitFor('document.querySelector(".bio-scene-btn.active")?.textContent.includes("客厅")')
  await browser.evaluate(`Array.from(document.querySelectorAll('.bio-scene-btn')).find(b => b.textContent.includes('卧室')).click()`)
  await browser.waitFor('document.querySelector(".bio-scene-btn.active")?.textContent.includes("卧室")')
  const draftAfterSwitch = await browser.evaluate(`document.querySelector('.composer textarea').value`)
  assert.equal(draftAfterSwitch, '改主意了，在家点外卖吧', 'P2-2: consumed restoredDraft MUST NOT overwrite user new draft after scene switch')

  // Send the new message -> switch scene & return -> composer MUST stay empty (old undone text NEVER resurrects!)
  customResponder = () => '点外卖也行！'
  await browser.evaluate(`document.querySelector('.composer .send').click()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 3 && !document.querySelector(".room[aria-busy=true]")')
  await browser.evaluate(`Array.from(document.querySelectorAll('.bio-scene-btn')).find(b => b.textContent.includes('客厅')).click()`)
  await browser.waitFor('document.querySelector(".bio-scene-btn.active")?.textContent.includes("客厅")')
  await browser.evaluate(`Array.from(document.querySelectorAll('.bio-scene-btn')).find(b => b.textContent.includes('卧室')).click()`)
  await browser.waitFor('document.querySelector(".bio-scene-btn.active")?.textContent.includes("卧室")')
  const draftAfterSendAndSwitch = await browser.evaluate(`document.querySelector('.composer textarea').value`)
  assert.equal(draftAfterSendAndSwitch, '', 'P2-2: old undone text MUST NOT reappear after sending new message and switching scenes')
  customResponder = null

  assert.deepEqual(browser.pageErrors, [], `Unexpected browser runtime errors: ${browser.pageErrors.join('; ')}`)
})
