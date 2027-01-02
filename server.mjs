import { createServer } from 'node:http'
import { readdir, readFile, stat } from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOwnerAuth, siteOrigin, checkOrigin } from './auth.mjs'
import { reply } from './chat.mjs'
import { draw, vectors } from './media.mjs'
import { ChatError, assertPublicRelay, discoverModels, publicModels, openUserConnections, testConnection } from './connections.mjs'
import { openWorldStore } from './world-store.mjs'
import { runGodTurn } from './god-agent.mjs'
import { runCreatorTurn, executeCreatorProposal } from './creator-agent.mjs'
import { roster } from './src/characters.js'

const root = fileURLToPath(new URL('.', import.meta.url))
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' }
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

async function body(req, max = 256 * 1024) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > max) throw new ChatError('请求过大，请减少历史消息或参考图。', 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()) || {} }
  catch { throw new ChatError('无效的 JSON。') }
}

let busy = 0
const userBusy = new Map()
async function chat(req, res, path, connections, user) {
  const activeForUser = userBusy.get(user.userId) || 0
  if (busy >= 8 || activeForUser >= 4) throw new ChatError('正在生成的回复太多，请稍后重试。', 429)
  busy++
  userBusy.set(user.userId, activeForUser + 1)
  const ctl = new AbortController()
  res.once('close', () => ctl.abort())
  const image = path === '/api/image'
  const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(image ? 300000 : 90000)])
  try {
    const input = await body(req, image ? 12*1024*1024 : 2*1024*1024)
    const provider = connections.all().find(p => p.id === input.provider)
    if (provider && user.role !== 'owner' && provider.kind === 'relay') {
      await assertPublicRelay(provider.base)
    }
    if (image) return json(res, await draw(input, provider, signal))
    if (path === '/api/vectors') return json(res, await vectors(input, provider, signal))
    for await (const text of reply(input, provider, signal)) {
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
      res.write(JSON.stringify({ text }) + '\n')
    }
    res.end('{"done":true}\n')
  } catch (err) {
    if (res.destroyed) return
    const error = err instanceof ChatError ? err.message : signal.aborted ? '响应超时，请重试。' : '连接模型失败，请检查网络或切换模型。'
    if (res.headersSent) res.end(JSON.stringify({ error }) + '\n')
    else json(res, { error }, err.status || 502)
  } finally {
    busy--
    const next = (userBusy.get(user.userId) || 1) - 1
    if (next <= 0) userBusy.delete(user.userId)
    else userBusy.set(user.userId, next)
  }
}

export async function createEchoServer({
  directory = join(root, '.echo-local'),
  publicOrigin,
  dev = false,
  now,
  assets = join(root, dev ? 'public' : 'dist'),
  storeOptions = {},
  godRequest,
} = {}) {
  const site=siteOrigin(publicOrigin)
  if (dev && site) throw Error('公网不能使用开发服务器，请构建后运行 npm start。')
  const auth=createOwnerAuth(directory,site,now)
  const connections=await openUserConnections(directory)
  const worlds=openWorldStore(directory, { now, ...storeOptions })
  const vite = dev ? await (await import('vite')).createServer({
    root, server: { middlewareMode: true, hmr: { host: '127.0.0.1' },
      fs:{ deny:['.env','.env.*','*.{crt,pem}','**/.git/**','**/.echo-local/**'] } }, appType: 'spa',
  }) : null
  const server=createServer(async (req,res)=>{
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Referrer-Policy','no-referrer')
    if (site) res.setHeader('Strict-Transport-Security','max-age=31536000')
    try {
      checkOrigin(req,site)
      let url, path
      try {
        url=new URL(req.url,'http://localhost')
        path=url.pathname
      }
      catch { throw new ChatError('无效的请求地址。',400) }
      const get=req.method==='GET', post=req.method==='POST', put=req.method==='PUT',
        patch=req.method==='PATCH', del=req.method==='DELETE', head=req.method==='HEAD'
      if (path==='/api/session' && get) {
        const current=await auth.session(req,res)
        res.setHeader('X-Echo-API','3')
        return json(res,{
          configured:!!current || await auth.configured(),
          authenticated:!!current,
          origin:site?.origin || `http://${req.headers.host}`,
          expires:current?.expires,
          user:current ? { id:current.userId, username:current.username, role:current.role } : null,
        })
      }
      if (path==='/api/login' && post) {
        const result=await auth.login(req,res,await body(req,4096))
        return json(res,{ok:true,user:result.user,expires:result.expires})
      }
      if (path==='/api/register' && post) {
        const result=await auth.register(req,res,await body(req,4096))
        return json(res,{ok:true,user:result.user,expires:result.expires})
      }
      if (path==='/api/logout' && post) {
        await auth.logout(req,res)
        return json(res,{ok:true})
      }
      // Public read-only Android APK metadata & binary download (GET/HEAD only).
      if (path==='/api/app/android/latest' && (get || head)) {
        const appDir = join(directory, 'app')
        const metaPath = join(appDir, 'latest.json')
        const apkPath = join(appDir, 'echo-latest.apk')
        let payload = { available: false }
        try {
          const [rawMeta, apkInfo] = await Promise.all([readFile(metaPath, 'utf8'), stat(apkPath)])
          if (apkInfo.isFile() && apkInfo.size > 0) {
            const parsed = JSON.parse(rawMeta)
            const versionCode = Number(parsed?.versionCode)
            const versionName = typeof parsed?.versionName === 'string' ? parsed.versionName.trim() : ''
            if (Number.isInteger(versionCode) && versionCode > 0 && versionName) {
              payload = {
                available: true,
                versionCode,
                versionName,
                notes: typeof parsed.notes === 'string' ? parsed.notes : '',
                force: Boolean(parsed.force),
                size: apkInfo.size,
                downloadUrl: '/api/app/android/apk',
              }
            }
          }
        } catch { /* missing or invalid metadata returns { available: false } */ }
        const bodyText = JSON.stringify(payload)
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(bodyText),
        })
        return res.end(head ? undefined : bodyText)
      }
      if (path==='/api/app/android/apk' && (get || head)) {
        const apkPath = join(directory, 'app', 'echo-latest.apk')
        let apkInfo
        try { apkInfo = await stat(apkPath) } catch { apkInfo = null }
        if (!apkInfo?.isFile() || apkInfo.size <= 0) {
          return json(res, { error: '未找到 Android 安装包。' }, 404)
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="echo-android.apk"',
          'Content-Length': String(apkInfo.size),
        })
        if (head) return res.end()
        const stream = createReadStream(apkPath)
        res.once('close', () => { if (!res.writableEnded) stream.destroy() })
        stream.on('error', () => { if (!res.destroyed) res.destroy() })
        return stream.pipe(res)
      }
      // Only the sign-in shell is public. Never forward anonymous requests to
      // the SPA, Vite, provider management or any metered operation.
      // Login art is a small set of low-res public thumbnails; full portraits
      // under /portraits stay behind the session check.
      const loginAsset=['/owner.js','/owner.css','/echo.svg'].includes(path) ||
        /^\/login\/[a-z0-9-]+\.js$/.test(path) ||
        /^\/login-art\/[a-z0-9-]+\.webp$/.test(path)
      const home=path==='/' || path==='/index.html'
      const signedIn=!loginAsset && await auth.session(req,res)
      if (!signedIn && !((get || head) && (loginAsset || home))) {
        return json(res,{error:'请先登录账号。'},401)
      }
      // Account self-service endpoints (owner & members).
      if (path==='/api/account/password' && post) {
        return json(res, await auth.changePassword(req,res,signedIn,await body(req,4096)))
      }
      if (path==='/api/account/sessions' && get) {
        return json(res, auth.listSessions(signedIn))
      }
      if (path==='/api/account/sessions/revoke' && post) {
        return json(res, await auth.revokeSession(req,res,signedIn,await body(req,4096)))
      }
      // Owner-only invite and member administration endpoints.
      if (path.startsWith('/api/admin/')) {
        if (signedIn.role!=='owner') return json(res,{error:'仅站主可执行此操作。'},403)
        if (path==='/api/admin/invites' && get) return json(res, auth.listInvites(signedIn))
        if (path==='/api/admin/invites' && post) return json(res, await auth.createInvite(signedIn, await body(req,4096)))
        if (path==='/api/admin/invites/revoke' && post) return json(res, await auth.revokeInvite(signedIn, await body(req,4096)))
        if (path==='/api/admin/users' && get) return json(res, auth.listUsers(signedIn))
        if (path==='/api/admin/users/status' && post) return json(res, await auth.setUserStatus(signedIn, await body(req,4096)))
        if (path==='/api/admin/users/reset-password' && post) return json(res, await auth.resetUserPassword(signedIn, await body(req,4096)))
        return json(res,{error:'未找到管理接口。'},404)
      }
      if (path==='/api/models' && get) {
        res.setHeader('X-Echo-API','3')
        const store=await connections.forUser(signedIn)
        return json(res, publicModels(store.all()))
      }
      if (path==='/api/models' && post) {
        const store=await connections.forUser(signedIn)
        return json(res, await store.change(await body(req)))
      }
      if ((path==='/api/models/test' || path==='/api/models/discover') && post) {
        const store=await connections.forUser(signedIn)
        const ctl=new AbortController()
        res.once('close',()=>ctl.abort())
        const signal=AbortSignal.any([ctl.signal, AbortSignal.timeout(15000)])
        const input=await body(req, 32*1024)
        const options={ allowLocal:signedIn.role==='owner', signal }
        const result=path==='/api/models/test'
          ? await testConnection(input, store.all(), options)
          : await discoverModels(input, store.all(), options)
        return json(res, result)
      }
      if (['/api/chat','/api/image','/api/vectors'].includes(path) && post) {
        const store=await connections.forUser(signedIn)
        return await chat(req,res,path,store,signedIn)
      }

      // ---- Unified SQLite World, Sync, Art, Backup & God Agent APIs ----
      if (path==='/api/sync' && get) {
        const activeWorldId = url.searchParams.get('worldId') || ''
        return json(res, worlds.getSyncSnapshot(signedIn, { activeWorldId }))
      }
      if (path==='/api/prefs' && (put || post)) {
        const input = await body(req, 1024 * 1024)
        return json(res, worlds.savePrefs(signedIn, input, { expectedRevision: input.expectedRevision }))
      }
      if (path==='/api/templates' && post) {
        return json(res, worlds.upsertTemplate(signedIn, await body(req, 2 * 1024 * 1024)))
      }
      const tplMatch = path.match(/^\/api\/templates\/([^/]+)$/)
      if (tplMatch && del) {
        return json(res, worlds.deleteTemplate(signedIn, decodeURIComponent(tplMatch[1])))
      }
      if (path==='/api/worlds' && get) {
        return json(res, worlds.listWorldSummaries(signedIn))
      }
      if (path==='/api/worlds' && post) {
        return json(res, worlds.createWorld(signedIn, await body(req, 4 * 1024 * 1024)), 201)
      }
      if (path==='/api/worlds/import' && post) {
        const input = await body(req, 4 * 1024 * 1024)
        return json(res, worlds.importWorldPack(signedIn, input.pack ?? input), 201)
      }
      const worldIdMatch = path.match(/^\/api\/worlds\/([^/]+)$/)
      if (worldIdMatch && get) {
        return json(res, worlds.getWorld(signedIn, decodeURIComponent(worldIdMatch[1])))
      }
      if (worldIdMatch && del) {
        return json(res, worlds.deleteWorld(signedIn, decodeURIComponent(worldIdMatch[1])))
      }
      const worldOpsMatch = path.match(/^\/api\/worlds\/([^/]+)\/ops$/)
      if (worldOpsMatch && post) {
        const input = await body(req, 2 * 1024 * 1024)
        return json(res, worlds.applyWorldOps(signedIn, decodeURIComponent(worldOpsMatch[1]), input.ops, { expectedRevision: input.expectedRevision }))
      }
      const dirClearMatch = path.match(/^\/api\/worlds\/([^/]+)\/director\/clear$/)
      if (dirClearMatch && post) {
        return json(res, worlds.clearDirectorHistory(signedIn, decodeURIComponent(dirClearMatch[1])))
      }
      // ---- Global Creator Agent APIs ----
      if (path === '/api/agent/history' && get) {
        return json(res, { messages: worlds.listAgentMessages(signedIn) })
      }
      if (path === '/api/agent/clear' && post) {
        return json(res, worlds.clearAgentHistory(signedIn))
      }
      if (path === '/api/agent/upload' && post) {
        const input = await body(req, 15 * 1024 * 1024)
        const saved = worlds.saveArt(signedIn, {
          worldId: typeof input.worldId === 'string' && input.worldId.trim() ? input.worldId.trim() : '__agent__',
          ownerId: 'agent',
          prompt: typeof input.name === 'string' ? input.name.slice(0, 120) : '上传图片',
          size: typeof input.size === 'string' && input.size.trim() ? input.size.trim().slice(0, 24) : 'auto',
          dataUrl: input.dataUrl,
        })
        return json(res, {
          artId: saved.id,
          url: saved.image,
          name: typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 120) : '图片',
          size: saved.size,
        }, 201)
      }
      if (path === '/api/agent/dismiss' && post) {
        const input = await body(req, 32 * 1024)
        const updated = worlds.updateAgentProposalStatus(signedIn, input.messageId, input.proposalId, 'dismissed')
        return json(res, { ok: true, messages: updated.messages })
      }
      if (path === '/api/agent/apply' && post) {
        const input = await body(req, 64 * 1024)
        const list = worlds.listAgentMessages(signedIn, 200)
        const msg = list.find(m => m.id === input.messageId)
        const proposal = msg?.proposals?.find(p => p.id === input.proposalId)
        if (!proposal) throw new ChatError('未找到该创建方案。', 404)
        if (proposal.status === 'applied') throw new ChatError('该方案已经创建过了。', 409)
        const execRes = executeCreatorProposal({
          store: worlds,
          user: signedIn,
          proposal,
          builtinRoster: roster,
          saveCharactersToLibrary: Boolean(input.saveCharactersToLibrary),
        })
        const updated = worlds.updateAgentProposalStatus(signedIn, msg.id, proposal.id, 'applied', execRes.result)
        return json(res, {
          ok: true,
          result: execRes.result,
          template: execRes.template || null,
          templates: execRes.templates || [],
          world: execRes.world || null,
          messages: updated.messages,
        }, 201)
      }
      if (path === '/api/agent/chat' && post) {
        const activeForUser = userBusy.get(signedIn.userId) || 0
        if (busy >= 8 || activeForUser >= 4) throw new ChatError('正在生成的回复太多，请稍后重试。', 429)
        busy++
        userBusy.set(signedIn.userId, activeForUser + 1)
        const ctl = new AbortController()
        res.once('close', () => ctl.abort())
        const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(120000)])
        try {
          const input = await body(req, 2 * 1024 * 1024)
          const userMessage = typeof input.message === 'string' ? input.message.trim() : ''
          const attachments = Array.isArray(input.attachments) ? input.attachments.slice(0, 8) : []
          if (!userMessage && !attachments.length) throw new ChatError('请输入想对 Agent 说的话或上传附件。', 400)
          const prefs = worlds.getPrefs(signedIn)
          const store = await connections.forUser(signedIn)
          const allProviders = store.all()
          const provider = allProviders.find(p => p.id === (input.provider || prefs.provider))
            || allProviders.find(p => p.purpose === 'text')
          if (provider && signedIn.role !== 'owner' && provider.kind === 'relay') {
            await assertPublicRelay(provider.base)
          }
          const visionImages = []
          for (const att of attachments) {
            if (att?.kind === 'image' && att.artId && visionImages.length < 4) {
              const dataUrl = worlds.readArtDataUrl(signedIn, att.artId)
              if (dataUrl) visionImages.push({ ref: att.ref, name: att.name, dataUrl })
            }
          }
          const history = worlds.listAgentMessages(signedIn, 30)
          const result = await runCreatorTurn({
            nickname: prefs.nickname || signedIn.username || '漫游者',
            customTemplates: worlds.listTemplates(signedIn),
            builtinRoster: roster,
            worlds: worlds.listWorldSummaries(signedIn),
            history,
            userMessage,
            attachments,
            visionImages,
            discussOnly: Boolean(input.discussOnly),
            provider,
            signal,
            request: godRequest || fetch,
          })
          const saved = worlds.appendAgentExchange(signedIn, {
            userContent: userMessage,
            userAttachments: attachments,
            assistantContent: result.reply,
            proposals: result.proposals,
          })
          return json(res, {
            reply: result.reply,
            proposals: result.proposals,
            userMessage: saved.userMessage,
            assistantMessage: saved.assistantMessage,
            messages: saved.messages,
          })
        } finally {
          busy--
          const next = (userBusy.get(signedIn.userId) || 1) - 1
          if (next <= 0) userBusy.delete(signedIn.userId)
          else userBusy.set(signedIn.userId, next)
        }
      }

      const godMatch = path.match(/^\/api\/worlds\/([^/]+)\/(?:god|agent)$/)
      if (godMatch && post) {
        const worldId = decodeURIComponent(godMatch[1])
        const activeForUser = userBusy.get(signedIn.userId) || 0
        if (busy >= 8 || activeForUser >= 4) throw new ChatError('正在生成的回复太多，请稍后重试。', 429)
        busy++
        userBusy.set(signedIn.userId, activeForUser + 1)
        const ctl = new AbortController()
        res.once('close', () => ctl.abort())
        const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(90000)])
        try {
          const input = await body(req, 2 * 1024 * 1024)
          const userMessage = typeof input.message === 'string' ? input.message.trim() : ''
          const attachments = Array.isArray(input.attachments) ? input.attachments.slice(0, 8) : []
          if (!userMessage && !attachments.length) throw new ChatError('请输入想对 Agent 说的话或上传附件。', 400)
          const world = worlds.getWorld(signedIn, worldId)
          const prefs = worlds.getPrefs(signedIn)
          const store = await connections.forUser(signedIn)
          const allProviders = store.all()
          const provider = allProviders.find(p => p.id === (input.provider || prefs.provider))
            || allProviders.find(p => p.purpose === 'text')
          if (provider && signedIn.role !== 'owner' && provider.kind === 'relay') {
            await assertPublicRelay(provider.base)
          }
          const visionImages = []
          for (const att of attachments) {
            if (att?.kind === 'image' && att.artId && visionImages.length < 4) {
              const dataUrl = worlds.readArtDataUrl(signedIn, att.artId)
              if (dataUrl) visionImages.push({ ref: att.ref, name: att.name, dataUrl })
            }
          }
          const result = await runGodTurn({
            world,
            userMessage,
            attachments,
            visionImages,
            nickname: prefs.nickname || signedIn.username || '玩家',
            discussOnly: Boolean(input.discussOnly),
            provider,
            signal,
            request: godRequest || fetch,
          })
          let applied = []
          let opError = ''
          if (result.safeOps.length) {
            try {
              const resOps = worlds.applyWorldOps(signedIn, worldId, result.safeOps)
              applied = resOps.applied
            } catch (err) {
              opError = err instanceof ChatError ? err.message : '部分修改未能自动应用，请手动调整。'
            }
          }
          const latestWorld = worlds.appendDirectorExchange(signedIn, worldId, {
            userContent: userMessage,
            userAttachments: attachments,
            assistantContent: result.reply,
            sceneId: input.sceneId || world.activeSceneId,
          })
          return json(res, {
            reply: result.reply,
            applied,
            opError,
            pendingConfirmOps: result.confirmOps,
            suggestRegenerate: result.suggestRegenerate,
            world: latestWorld,
          })
        } finally {
          busy--
          const next = (userBusy.get(signedIn.userId) || 1) - 1
          if (next <= 0) userBusy.delete(signedIn.userId)
          else userBusy.set(signedIn.userId, next)
        }
      }
      const sceneActionMatch = path.match(/^\/api\/worlds\/([^/]+)\/scenes\/([^/]+)\/(turn|undo|replace-last|restore-version)$/)
      if (sceneActionMatch && post) {
        const worldId = decodeURIComponent(sceneActionMatch[1])
        const sceneId = decodeURIComponent(sceneActionMatch[2])
        const action = sceneActionMatch[3]
        const input = await body(req, 2 * 1024 * 1024)
        if (action === 'turn') return json(res, worlds.commitTurn(signedIn, worldId, sceneId, input))
        if (action === 'undo') return json(res, worlds.undoLastTurn(signedIn, worldId, sceneId, input))
        if (action === 'replace-last') return json(res, worlds.replaceLastAssistant(signedIn, worldId, sceneId, input))
        if (action === 'restore-version') return json(res, worlds.restoreLastVersion(signedIn, worldId, sceneId, input))
      }
      if (path==='/api/art' && get) {
        return json(res, worlds.listArt(signedIn, {
          worldId: url.searchParams.get('worldId') || undefined,
          sceneId: url.searchParams.get('sceneId') || undefined,
          ownerId: url.searchParams.get('ownerId') || undefined,
        }))
      }
      if (path==='/api/art' && post) {
        return json(res, worlds.saveArt(signedIn, await body(req, 15 * 1024 * 1024)), 201)
      }
      const artImgMatch = path.match(/^\/api\/art\/([^/]+)\/image$/)
      if (artImgMatch && (get || head)) {
        const { mime, bytes } = worlds.readArtBinary(signedIn, decodeURIComponent(artImgMatch[1]))
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': bytes.length,
          'Cache-Control': 'private, max-age=31536000, immutable',
        })
        return res.end(head ? undefined : bytes)
      }
      const artIdMatch = path.match(/^\/api\/art\/([^/]+)$/)
      if (artIdMatch && patch) {
        return json(res, worlds.updateArt(signedIn, decodeURIComponent(artIdMatch[1]), await body(req, 4096)))
      }
      if (artIdMatch && del) {
        return json(res, worlds.deleteArt(signedIn, decodeURIComponent(artIdMatch[1])))
      }
      if (path==='/api/backup' && get) {
        return json(res, worlds.exportBackup(signedIn))
      }
      if (path==='/api/backup/import' && post) {
        return json(res, worlds.importBackup(signedIn, await body(req, 48 * 1024 * 1024), roster))
      }
      if (path==='/api/migrate-legacy' && post) {
        return json(res, worlds.migrateLegacyBundle(signedIn, await body(req, 48 * 1024 * 1024), roster))
      }
      if (path==='/api/portraits/live' && (get || head)) {
        const live = {}
        const fgSet = new Set()
        const bgSet = new Set()
        try {
          const entries = await readdir(join(assets, 'portraits'))
          for (const name of entries) {
            const match = name.match(/^([a-z0-9_-]+)\.(mp4|webm)$/i)
            if (match) {
              const id = match[1].toLowerCase()
              const ext = match[2].toLowerCase()
              if (!live[id] || ext === 'mp4') live[id] = `/portraits/${name}`
              continue
            }
            const layerMatch = name.match(/^([a-z0-9_-]+)\.(fg|bg)\.webp$/i)
            if (layerMatch) {
              const id = layerMatch[1].toLowerCase()
              if (layerMatch[2].toLowerCase() === 'fg') fgSet.add(id)
              else bgSet.add(id)
            }
          }
        } catch { /* directory optional */ }
        const layers = {}
        for (const id of fgSet) {
          if (bgSet.has(id)) {
            layers[id] = { fg: `/portraits/${id}.fg.webp`, bg: `/portraits/${id}.bg.webp` }
          }
        }
        const bodyText = JSON.stringify({ live, layers })
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(bodyText),
        })
        return res.end(head ? undefined : bodyText)
      }
      if (path.startsWith('/api/')) return json(res, { error: '未找到接口。' }, 404)

      if (!get && !head) return json(res,{},405)
      if (vite && signedIn) return vite.middlewares(req,res)
      res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")
      const file=home ? (signedIn?'/index.html':'/owner.html') : path
      const type=types[extname(file)]
      if (!type || !(home || loginAsset || /^\/(?:assets|portraits)\/[\w.-]+$/.test(file))) return json(res,{},404)
      const absolute=join(assets,file)
      const info=await stat(absolute)
      if (!info.isFile()) return json(res,{},404)
      if (type.startsWith('video/')) {
        const size = info.size
        const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : ''
        const baseHeaders = {
          'Content-Type': type,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=604800',
        }
        if (rangeHeader) {
          const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/)
          if (!match || (!match[1] && !match[2])) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` })
            return res.end()
          }
          let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
          let end = match[2] && match[1] ? Number(match[2]) : size - 1
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` })
            return res.end()
          }
          end = Math.min(end, size - 1)
          res.writeHead(206, {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Content-Length': String(end - start + 1),
          })
          if (head) return res.end()
          const stream = createReadStream(absolute, { start, end })
          res.once('close', () => { if (!res.writableEnded) stream.destroy() })
          stream.on('error', () => { if (!res.destroyed) res.destroy() })
          return stream.pipe(res)
        }
        res.writeHead(200, { ...baseHeaders, 'Content-Length': String(size) })
        if (head) return res.end()
        const stream = createReadStream(absolute)
        res.once('close', () => { if (!res.writableEnded) stream.destroy() })
        stream.on('error', () => { if (!res.destroyed) res.destroy() })
        return stream.pipe(res)
      }
      const bytes=await readFile(absolute)
      const headers = {'Content-Type':type,'Content-Length':bytes.length}
      if (file.startsWith('/assets/')) headers['Cache-Control'] = 'private, max-age=31536000, immutable'
      else if (file.startsWith('/portraits/')) headers['Cache-Control'] = 'private, max-age=86400'
      res.writeHead(200, headers)
      res.end(head ? undefined : bytes)
    } catch (e) {
      if (e instanceof ChatError) return json(res,{error:e.message},e.status)
      json(res,{error:'未找到资源。'},e.code==='ENOENT'?404:500)
    }
  })
  server.once('close',()=>worlds.close())
  if (vite) server.once('close',()=>vite.close())
  return server
}

export async function startServer() {
  if (existsSync(join(root,'.env'))) process.loadEnvFile(join(root,'.env'))
  const port=Number(process.env.PORT || 4317)
  const dev=process.argv.includes('--dev')
  if (!dev && ['index.html','owner.html','owner.css','owner.js'].some(file=>!existsSync(join(root,'dist',file)))) throw Error('请先执行 npm run build')
  const server=await createEchoServer({publicOrigin:process.env.PUBLIC_ORIGIN,dev})
  return server.listen(port,'127.0.0.1',()=>console.log(`Echo  ${process.env.PUBLIC_ORIGIN || `http://127.0.0.1:${port}`}`))
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await startServer()
