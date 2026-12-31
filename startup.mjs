export const localUrl = port => `http://127.0.0.1:${port}/`

// The legacy server can serve the new index.html from disk. Only its API
// distinguishes it from a running instance that can handle the new settings.
export async function probeService(port, request=fetch) {
  const url=localUrl(port)
  const options={ signal:AbortSignal.timeout(2000), redirect:'error' }
  let page
  try {
    page=await request(url,options)
  } catch (err) {
    return err.cause?.code==='ECONNREFUSED' ? 'free' : 'occupied'
  }
  try {
    if(!page.ok || !(await page.text()).includes('Echo · 角色聊天')) return 'occupied'
    const session=await request(url+'api/session',options)
    await session.body?.cancel()
    return session.ok && session.headers.get('X-Echo-API')==='3' ? 'ready' : 'legacy'
  } catch { return 'occupied' }
}

export async function selectService(requested, probe=probeService) {
  if(!Number.isInteger(requested) || requested<1 || requested>65535) throw Error('PORT 端口配置无效。')
  const ports=requested===4317 ? [4317,4318] : [requested]
  for(const port of ports) {
    const status=await probe(port)
    if(status==='ready' || status==='free') return {port,running:status==='ready'}
  }
  throw Error(`端口 ${ports.join('、')} 已被占用。请关闭旧服务，或在 .env 中指定其他 PORT。`)
}
