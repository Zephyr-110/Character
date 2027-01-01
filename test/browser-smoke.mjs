import test from 'node:test'
import assert from 'node:assert/strict'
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
  timeout: 45000,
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

  // 4. Seed formatted messages, a long conversation, & world chat in IndexedDB, then reload
  const sessionState = await browser.evaluate(`fetch('/api/session', { cache: 'no-store' }).then(r => r.json())`)
  assert.equal(sessionState.authenticated, true)
  assert.equal(sessionState.user.username, 'smoke_user')
  const dbName = `echo.studio.u.${sessionState.user.id}`

  await browser.evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(${JSON.stringify(dbName)}, 1)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const current = await new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readonly')
      const req = tx.objectStore('state').get('current')
      req.onsuccess = () => resolve(req.result || {})
      req.onerror = () => reject(req.error)
    })
    const longMessages = Array.from({ length: 75 }, (_, i) => ({
      role: i % 2 ? 'user' : 'assistant',
      content: i === 0 ? '最早的开场白' : ('第 ' + (i + 1) + ' 条消息'),
    }))
    const next = {
      ...current,
      revision: (current.revision || 0) + 1,
      threads: [
        {
          id: 'smoke-thread-1',
          owner: 'mio',
          time: Date.now(),
          messages: [
            { role: 'assistant', content: '*她轻轻合上笔记本。*\\n今晚的风很舒服。\\n〔其实我一直都在等你开口。〕' },
            { role: 'user', content: '我也是。' },
            { role: 'assistant', content: '〔如果能一直这样聊下去就好了。〕' },
          ],
        },
        {
          id: 'smoke-long-1',
          owner: 'lu',
          time: Date.now() - 1000,
          messages: longMessages,
        },
      ],
      worlds: {
        huideng: {
          run: 'smoke-run',
          events: [],
          chats: {
            isleXia: [{ role: 'assistant', content: '*她抬头看了一眼灯塔。*\\n船快靠岸了。\\n〔希望这封信来得及。〕' }],
          },
        },
      },
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite')
      tx.objectStore('state').put(next, 'current')
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    db.close()
    location.hash = 'chat/smoke-thread-1'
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
  await browser.evaluate(`location.hash = 'chat/smoke-long-1'`)
  await browser.waitFor('!!document.querySelector(".load-earlier")')
  const initialCount = await browser.evaluate(`document.querySelectorAll('.message').length`)
  assert.equal(initialCount, 60)
  await browser.evaluate(`document.querySelector('.load-earlier').click()`)
  await browser.waitFor('document.querySelectorAll(".message").length === 75')

  // 6. Verify Worlds overview preview uses unified formatting and respects hidden thoughts
  await browser.evaluate(`location.hash = 'worlds'`)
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

  assert.deepEqual(browser.pageErrors, [], `Unexpected browser runtime errors: ${browser.pageErrors.join('; ')}`)
})
