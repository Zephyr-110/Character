import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { selectService, probeService, localUrl } from './startup.mjs'

if (existsSync('.env')) process.loadEnvFile('.env')
if (process.env.PUBLIC_ORIGIN) throw Error('已配置公网域名，请在 HTTPS 反向代理后用 npm start 运行。')
const requested = Number(process.env.PORT || 4317)
const { port, running } = await selectService(requested)
const url = localUrl(port)
if (port !== requested) console.log(`${requested} 端口不是新版 Echo，改用 ${port}。不同端口的对话记录独立。`)

if (!running) {
  process.env.PORT = String(port)
  const { startServer } = await import('./server.mjs')
  const server = await startServer()
  if (!server.listening) await once(server,'listening')
  if (await probeService(port) !== 'ready') {
    server.close()
    throw Error('无法连接本地 Echo 服务。')
  }
  console.log('关闭此窗口或按 Ctrl+C 可结束本次服务。')
}
console.log(`Echo 已就绪，请在本机浏览器打开：${url}`)
if (!process.argv.includes('--no-browser')) {
  const browser = spawn('explorer.exe', [url], { stdio:'ignore', windowsHide:true })
  browser.on('error',()=>{
    console.error(`未能自动打开浏览器，请复制地址：${url}`)
    process.exitCode = 1
  })
  browser.unref()
}
