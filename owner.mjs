import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { setOwnerPassword } from './auth.mjs'

async function main() {
  const action=process.argv[2]
  if (!['init','reset'].includes(action) || process.argv.length!==3 || !process.stdin.isTTY) {
    throw Error('请在服务器的交互终端运行 npm run owner:init 或 npm run owner:reset，不要把密码放在命令行里。')
  }
  console.log(`Echo · ${action==='init'?'初始化站主':'重置站主密码，所有旧会话将失效'}\n账号：admin。请使用 15–256 个字符，输入时不会显示。`)
  const silent=new Writable({write(_chunk,_encoding,done){done()}})
  const rl=createInterface({input:process.stdin,output:silent,terminal:true,historySize:0})
  const cancel=new AbortController()
  rl.on('SIGINT',()=>cancel.abort())
  rl.on('close',()=>cancel.abort())
  let password
  try {
    process.stdout.write('新密码：')
    password=await rl.question('',{signal:cancel.signal})
    process.stdout.write('\n再次输入：')
    if (password!==await rl.question('',{signal:cancel.signal})) throw Error('两次输入不一致，未更改密码。')
  } finally { rl.close(); process.stdout.write('\n') }
  await setOwnerPassword(fileURLToPath(new URL('./.echo-local/',import.meta.url)),password,action==='reset')
  console.log('站主密码已保存。请刷新 Echo，使用 admin 和新密码登录。')
}
main().catch(e=>{
  console.error(e.code==='EEXIST'?'已有站主，忘记密码请运行 npm run owner:reset。':e.name==='AbortError'?'已取消。':e.message)
  process.exitCode=1
})
