import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reply } from './chat.mjs'
import { draw, vectors } from './media.mjs'
import { ChatError, publicModels, openConnections } from './connections.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'))
const port = Number(process.env.PORT || 4317)
const connections = await openConnections(join(root,'.echo-local'))
const dev = process.argv.includes('--dev')
const vite = dev ? await (await import('vite')).createServer({
  root, server: { middlewareMode: true, hmr: { host: '127.0.0.1' },
    fs:{ deny:['.env','.env.*','*.{crt,pem}','**/.git/**','**/.echo-local/**'] } }, appType: 'spa',
}) : null
if (!dev && !existsSync(join(root, 'dist/index.html'))) throw Error('请先执行 npm run build')
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webp': 'image/webp' }
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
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
async function chat(req, res, path) {
  if (busy >= 4) throw new ChatError('正在生成的回复太多，请稍后重试。', 429)
  busy++
  const ctl = new AbortController()
  res.once('close', () => ctl.abort())
  const image = path === '/api/image'
  const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(image ? 300000 : 90000)])
  try {
    const input = await body(req,image ? 12*1024*1024 : 1024*1024)
    const provider = connections.all().find(p => p.id === input.provider)
    if (image) return json(res,await draw(input,provider,signal))
    if (path === '/api/vectors') return json(res,await vectors(input,provider,signal))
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
  } finally { busy-- }
}

export const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  if (!hosts.has(req.headers.host)) return json(res, {}, 403)
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    if (req.method === 'POST' && (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type']?.split(';')[0] !== 'application/json')) {
      throw new ChatError('仅支持本机网页请求。', 403)
    }
    if (path === '/api/models' && req.method === 'GET') {
      res.setHeader('X-Echo-API','2')
      return json(res, publicModels(connections.all()))
    }
    if (path === '/api/models' && req.method === 'POST') return json(res, await connections.change(await body(req)))
    if (['/api/chat','/api/image','/api/vectors'].includes(path) && req.method === 'POST') return await chat(req,res,path)
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, {}, 405)
    if (vite) return vite.middlewares(req, res)
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
    const file = path === '/' ? '/index.html' : path
    const type = types[extname(file)]
    if (!type || !/^\/(?:index\.html|echo\.svg|(?:assets|portraits)\/[\w.-]+)$/.test(file)) return json(res, {}, 404)
    const absolute = join(root, 'dist', file)
    if (!(await stat(absolute)).isFile()) return json(res, {}, 404)
    const bytes = await readFile(absolute)
    res.writeHead(200, { 'Content-Type': type })
    res.end(bytes)
  } catch (e) {
    if (e instanceof ChatError) return json(res, { error: e.message }, e.status)
    json(res, { error: '未找到资源。' }, e.code === 'ENOENT' ? 404 : 500)
  }
}).listen(port, '127.0.0.1', () => console.log(`Echo  http://127.0.0.1:${port}`))
