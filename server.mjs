import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOwnerAuth, siteOrigin, checkOrigin } from './auth.mjs'
import { reply } from './chat.mjs'
import { draw, vectors } from './media.mjs'
import { ChatError, assertPublicRelay, discoverModels, publicModels, openUserConnections, testConnection } from './connections.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webp': 'image/webp' }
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
    const input = await body(req, image ? 12*1024*1024 : 1024*1024)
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

export async function createEchoServer({directory=join(root,'.echo-local'), publicOrigin, dev=false, now, assets=join(root,dev?'public':'dist')}={}) {
  const site=siteOrigin(publicOrigin)
  if (dev && site) throw Error('公网不能使用开发服务器，请构建后运行 npm start。')
  const auth=createOwnerAuth(directory,site,now)
  const connections=await openUserConnections(directory)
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
      let path
      try { path=new URL(req.url,'http://localhost').pathname }
      catch { throw new ChatError('无效的请求地址。',400) }
      const get=req.method==='GET', post=req.method==='POST', head=req.method==='HEAD'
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
      if (!get && !head) return json(res,{},405)
      if (vite && signedIn) return vite.middlewares(req,res)
      res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")
      const file=home ? (signedIn?'/index.html':'/owner.html') : path
      const type=types[extname(file)]
      if (!type || !(home || loginAsset || /^\/(?:assets|portraits)\/[\w.-]+$/.test(file))) return json(res,{},404)
      const absolute=join(assets,file)
      if (!(await stat(absolute)).isFile()) return json(res,{},404)
      const bytes=await readFile(absolute)
      res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length})
      res.end(head ? undefined : bytes)
    } catch (e) {
      if (e instanceof ChatError) return json(res,{error:e.message},e.status)
      json(res,{error:'未找到资源。'},e.code==='ENOENT'?404:500)
    }
  })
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
