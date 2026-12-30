import { ChatError } from './connections.mjs'

async function send(provider, path, content, signal, request) {
  const headers = { Authorization:`Bearer ${provider.key}` }
  const form = content instanceof FormData
  if (!form) headers['Content-Type'] = 'application/json'
  const response = await request(`${provider.base}/${path}`, {
    method:'POST', redirect:'error', headers, signal, body:form ? content : JSON.stringify(content),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new ChatError(`${provider.name} 返回 ${response.status}，请检查模型、密钥、余额与接口兼容性。`,502)
  }
  return response.json()
}

function asImage(raw) {
  if (typeof raw !== 'string' || raw.length > 24000000) throw new ChatError('图片无效或超过 18 MB。',502)
  const bytes = Buffer.from(raw,'base64')
  const magic = bytes.subarray(0,12).toString('hex')
  const mime = magic.startsWith('89504e470d0a1a0a') ? 'png' : magic.startsWith('ffd8ff') ? 'jpeg' :
    /^52494646.{8}57454250/.test(magic) ? 'webp' : null
  if (!mime) throw new ChatError('图片格式不支持，请使用 PNG、JPG 或 WebP。',502)
  return { bytes, mime }
}

export async function draw({ prompt, size, refs=[] }, provider, signal, request=fetch) {
  if (provider?.purpose !== 'image') throw new ChatError('请先在个人设置中选择绘图接口。')
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 6000 || !Array.isArray(refs) || refs.length > 6 ||
      !['1536x1024','1024x1024','1024x1536'].includes(size)) throw new ChatError('绘图描述、尺寸或参考图无效。')
  const payload = { model:provider.model, prompt, size, n:1 }
  let body = payload
  if (refs.length) {
    body = new FormData()
    for (const [k,v] of Object.entries(payload)) body.set(k,String(v))
    for (const [i,src] of refs.entries()) {
      const {bytes,mime} = asImage(src)
      body.append('image[]',new Blob([bytes],{type:`image/${mime}`}),`role-${i+1}.${mime}`)
    }
  }
  const result = await send(provider, refs.length ? 'images/edits' : 'images/generations',body,signal,request)
  const raw = result?.data?.[0]?.b64_json
  if (!raw) throw new ChatError('接口未返回图片数据，请使用支持 b64_json 的 Images 兼容服务。',502)
  const {bytes,mime} = asImage(raw)
  return { image:`data:image/${mime};base64,${bytes.toString('base64')}` }
}

export async function vectors({ inputs },provider,signal,request=fetch) {
  if (provider?.purpose !== 'vector') throw new ChatError('请选择向量检索模型。')
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 65 || inputs.some(t => typeof t !== 'string' || !t.trim() || t.length > 1000)) throw new ChatError('无效的检索内容。')
  const {data} = await send(provider,'embeddings',{model:provider.model,input:inputs,encoding_format:'float'},signal,request)
  const invalid = new ChatError('检索模型没有返回有效向量。',502)
  if (!Array.isArray(data) || data.length!==inputs.length || !data.every(x=>Number.isInteger(x?.index))) throw invalid
  data.sort((a,b)=>a.index-b.index)
  if (data.some((x,i)=>x.index!==i)) throw invalid
  const rows = data.map(x=>x.embedding)
  if (!rows[0]?.length || !rows.every(row => Array.isArray(row) && row.length === rows[0].length && row.every(Number.isFinite))) throw invalid
  const dot = (a,b) => a.reduce((sum,v,i) => sum+v*b[i],0)
  const q = rows[0]
  return { scores:rows.slice(1).map(v => dot(q,v)/(Math.sqrt(dot(q,q)*dot(v,v)) || 1)) }
}
