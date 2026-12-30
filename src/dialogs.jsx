import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Heart, MessageCircle, ImagePlus, Trash2, X, Pencil, Plus, ShieldCheck, Network, Search } from 'lucide-react'
import { categories, roster } from './characters'
import { IconBtn, Portrait } from './discover'
import { avatarFrom, blankCharacter, albumCount, chatProfile, preview } from './storage'
import { normalizeRelay } from '../relay.mjs'

export function allowDiscard(scope=document) {
  const dirty = scope === document ? document.querySelector('dialog[open][data-dirty]') : scope.matches('[data-dirty]')
  return !dirty || window.confirm('还有内容没有保存。确定放弃这些修改吗？')
}

export function CancelButton({close, children='取消', ...props}) {
  return <button type="button" className="secondary" {...props} onClick={e=>{
    if (allowDiscard(e.currentTarget.closest('dialog'))) close()
  }}>{children}</button>
}

export function Dialog({ title, close, children, dirty=false }) {
  const ref = useRef(null)
  const dismiss = () => { if (allowDiscard(ref.current)) close() }
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} data-dirty={dirty || undefined} onCancel={e=>{ e.preventDefault(); dismiss() }}
    onClick={e => e.target === e.currentTarget && dismiss()}>
    <div className="dialog-panel">
      <div className="dialog-head"><h2>{title}</h2><IconBtn label="关闭" onClick={dismiss}><X size={20}/></IconBtn></div>
      {children}
    </div>
  </dialog>
}

export function RolePreview({ c, returning, favorite, favorites, openChat, close }) {
  const liked = favorites.includes(c.id)
  return <Dialog title="角色预览" close={close}>
    <div className="role-preview">
      <div className="preview-poster" style={{ '--tint':c.tint || '#202b32' }}>
        <Portrait c={c}/>
        <div><h2>{c.name}</h2><p>{c.subtitle}</p></div>
      </div>
      <div className="preview-tags">{c.tags.map(t => <span className="tag" key={t}>{t}</span>)}</div>
      <h3>开场白</h3>
      <p className="preview-line">{c.greeting.split(/(\*[^*\n]+\*)/g).map((part, i) =>
        i%2 ? <em key={i}>{part.slice(1,-1)}</em> : part)}</p>
      <div className="actions">
        <button className="secondary" aria-pressed={liked} onClick={() => favorite(c.id)}>
          <Heart size={17} fill={liked ? 'currentColor' : 'none'}/>{liked ? '已收藏' : '收藏'}
        </button>
        <button className="primary" onClick={() => openChat(c)}><MessageCircle size={17}/>{returning ? '继续聊天' : '开始聊天'}</button>
      </div>
    </div>
  </Dialog>
}

export function Editor({ existing, submit, close, remove }) {
  const [start] = useState(existing || blankCharacter)
  const [c, set] = useState(start)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function upload(e) {
    const file = e.target.files[0]
    if (!file) return
    setLoading(true)
    try {
      const image = await avatarFrom(file)
      set(old => ({ ...old, image, position: 'center' }))
      setError('')
    } catch (err) { setError(err.name === 'Error' ? err.message : '图片读取失败，请重新选择。') }
    finally { setLoading(false); e.target.value = '' }
  }
  const field = (name, title, max, placeholder, rows) => {
    const Tag = rows ? 'textarea' : 'input'
    return <label>{title}<Tag rows={rows} placeholder={placeholder} required maxLength={max} value={c[name]}
      onChange={e => { const value = e.target.value; set(old => ({ ...old, [name]:value })) }}/></label>
  }
  function save(e) {
    e.preventDefault()
    const edited = { ...c, id: c.id || crypto.randomUUID() }
    for (const key of ['name','subtitle','persona','greeting']) {
      edited[key] = c[key].trim()
      if (!edited[key]) return setError('内容不能只有空格。')
    }
    if (!submit(edited)) setError('浏览器空间不足，请先清理不需要的历史记录。')
  }
  const dirty = loading || Object.keys(c).some(k=>k==='tags' ? c.tags[0]!==start.tags[0] : c[k]!==start[k])
  return <Dialog dirty={dirty} title={existing ? '编辑角色' : '创建角色'} close={close}>
    <form onSubmit={save}>
      <div className="pick-image">
        <Portrait c={c}/>
        <div><div className="preset-avatars">{roster.slice(0, 5).map(r => <button key={r.id} type="button" aria-label={`头像：${r.name}`}
          disabled={loading} aria-pressed={c.image === r.image} onClick={() => set(old => ({ ...old, image:r.image, position:r.position }))}><Portrait c={r}/></button>)}</div>
          <label className="upload"><ImagePlus size={16}/>上传图片<input type="file" accept="image/jpeg,image/png,image/webp" onChange={upload} disabled={loading}/></label>
        </div>
      </div>
      <div className="form-row">{field('name','角色名字',30,'例如：夏夜')}
        <label>角色分类<select value={c.tags[0]} onChange={e => { const value = e.target.value; set(old => ({ ...old, tags: [value] })) }}>
          {categories.map(tag => <option key={tag}>{tag}</option>)}
        </select></label>
      </div>
      {field('subtitle','一句话介绍',48,'例如：凌晨两点还在营业的花店老板')}
      <label>外观特征（绘图用，可选）<input maxLength={180} value={c.appearance || ''} placeholder="银色短发、深蓝风衣、圆框眼镜" onChange={e => { const appearance=e.target.value; set(old=>({...old,appearance})) }}/></label>
      {field('persona','角色设定',2400,'TA 是谁？性格如何？和你是什么关系？描述一下说话的方式…',4)}
      {field('greeting','开场白',1000,'新对话开始时，TA 会说的第一句话。用 *星号* 描写动作。',3)}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">{existing && <button type="button" className="text-btn danger" onClick={()=>{if(allowDiscard()) remove()}}><Trash2 size={16}/>删除角色</button>}
        <CancelButton close={close}/>
        <button className="primary" disabled={loading}>{existing ? '保存修改' : '创建并开聊'}</button>
      </div>
    </form>
  </Dialog>
}

export function GroupEditor({ existing, characters, custom, close, submit }) {
  const [name,setName] = useState(existing?.name || '')
  const [scene,setScene] = useState(existing?.scene || '')
  const [ids,setIds] = useState(existing?.ids || [])
  const [query,setQuery] = useState('')
  const [active,setActive] = useState(null)
  const [error,setError] = useState('')
  const selected = ids.map(id => characters.find(c => c.id === id)).filter(Boolean)
  const duplicate = new Set(selected.map(c => c.name)).size !== selected.length
  const toggle = id => setIds(ids.includes(id) ? ids.filter(v => v !== id) : [...ids,id])
  const choices = characters.filter(c => (c.name+' '+c.subtitle).toLowerCase().includes(query.trim().toLowerCase()))
  const available = choices.filter(c=>!ids.includes(c.id))
  const match = ids.length<6 && query.trim() && (available.find(c=>c.id===active) || available.find(c=>c.name===query.trim()) || available[0])
  const highlighted = useRef(null)
  useEffect(()=>{ highlighted.current?.scrollIntoView({block:'nearest'}) },[match])
  const dirty = name!==(existing?.name || '') || scene!==(existing?.scene || '') || ids.join()!==(existing?.ids || []).join()
  function searchKey(e) {
    if (!['Enter','ArrowDown','ArrowUp'].includes(e.key) || e.nativeEvent.isComposing || e.keyCode===229) return
    e.preventDefault()
    if (!match) return
    if (e.key==='Enter') { toggle(match.id); setQuery(''); setActive(null); return }
    const next = available.indexOf(match) + (e.key==='ArrowDown' ? 1 : -1)
    setActive(available[(next+available.length)%available.length].id)
  }
  return <Dialog dirty={dirty} title={existing ? '管理群聊' : '创建群聊'} close={close}><form onSubmit={e => {
    e.preventDefault()
    if (!submit({ name:name.trim() || selected.map(c => c.name).join('、').slice(0,40), scene:scene.trim(), ids })) setError('保存失败，请检查浏览器可用空间。')
  }}>
    <label>群聊名称<input placeholder="例如：周五深夜茶话会" value={name} maxLength={40} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)e.preventDefault()}} onChange={e => setName(e.target.value)}/></label>
    <label>群聊场景（可选）<textarea value={scene} rows={2} maxLength={600} onChange={e => setScene(e.target.value)} placeholder="你们在哪里、是什么关系，今天想聊什么？"/></label>
    <div className="member-picker">
      <h3>选择 2–6 个角色 <small>已选 {ids.length} · 按选择顺序发言</small></h3>
      {selected.length > 0 && <div className="selected-cast">{selected.map(c => <button type="button" key={c.id} onClick={() => toggle(c.id)}>{c.name}<X size={13}/></button>)}</div>}
      <label className="member-query"><Search size={16}/><input type="search" onKeyDown={searchKey} placeholder="搜索我的角色、内置角色" value={query} onChange={e => {setQuery(e.target.value); setActive(null)}}/></label>
      <div className="member-options">{!choices.length && <p className="tip">没有匹配的角色</p>}{choices.map(c => {
        const index = ids.indexOf(c.id)
        return <button key={c.id} ref={c===match ? highlighted : null} data-highlighted={c===match || undefined} type="button" aria-label={`成员 ${c.name}`} aria-pressed={index >= 0} disabled={ids.length >= 6 && index < 0} onClick={() => toggle(c.id)}>
          <Portrait c={c}/><span>{c.name}<small>{custom.includes(c) ? '我的角色' : '内置角色'}</small></span><b>{index >= 0 ? index + 1 : <Plus size={14}/>}</b>
        </button>
      })}</div>
    </div>
    <p className="tip">默认每人回复一次，可在聊天时用 @ 点名。每个发言角色单独调用一次模型。自定义成员可先在「创建角色」中添加。</p>
    {(duplicate || error) && <p className="error">{duplicate ? '请避免选择重名角色，方便群友区分彼此。' : error}</p>}
    <div className="actions"><CancelButton close={close}/><button className="primary" disabled={selected.length < 2 || duplicate}>{existing ? '保存群聊' : '创建并进入'}</button></div>
  </form></Dialog>
}

const defaults = { qwen:'qwen-plus', deepseek:'deepseek-flash', openai:'gpt-5.4-mini', relay:'' }

function ConnectionForm({ initial, cancel, saved, models, activate }) {
  const [kind, setKind] = useState(initial.kind)
  const [purpose,setPurpose] = useState(initial.purpose || 'text')
  const [reuse,setReuse] = useState('')
  const [model, setModel] = useState(initial.model || defaults[kind])
  const [base, setBase] = useState(initial.base || '')
  const [name, setName] = useState(initial.name || '')
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [removing, setRemoving] = useState(false)
  const relay = kind === 'relay'
  const editing = !!initial.id
  const normalized = relay && normalizeRelay(base)
  const sameService = models.filter(m => m.kind === kind && (!relay || m.base === normalized))
  async function save(remove) {
    if (pending) return
    setPending(true)
    try {
      const res = await fetch('/api/models', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:initial.id, kind, purpose, reuse, model, base, name:name.trim(), key:key.trim(), remove})})
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '配置保存失败。')
      saved(result)
    } catch (err) { setError(err instanceof TypeError ? '无法连接 Echo 服务。' : err.message); setPending(false) }
  }
  const dirty = !!(pending || key || reuse || kind!==initial.kind || purpose!==(initial.purpose || 'text') || model!==(initial.model || defaults[initial.kind]) || base!==(initial.base || '') || name!==(initial.name || ''))
  return <Dialog title={editing ? '编辑接口' : '添加接口'} dirty={dirty} close={cancel}>
    <form onSubmit={e => { e.preventDefault(); save(false) }}>
    <div className="connection-title">{relay ? <Network size={19}/> : <ShieldCheck size={19}/>}{relay ? '自定义中转' : '官方直连'}</div>
    <label>接口用途<select disabled={editing} value={purpose} onChange={e=>{
      const next=e.target.value
      setPurpose(next); setReuse(''); setKey('')
      if (!relay && next !== 'text') setKind('openai')
      setModel(relay ? '' : next === 'image' ? 'gpt-image-2' : next === 'vector' ? 'text-embedding-3-small' : defaults[kind])
    }}><option value="text">文本 · 聊天、记忆、提示词</option><option value="image">绘图 · 场景与参考图</option><option value="vector">向量 · 记忆检索</option></select></label>
    {relay ? <label>中转地址（Base URL）<input type="url" placeholder="https://api.example.com/v1" required readOnly={editing} value={base} onChange={e => {setBase(e.target.value);setReuse('');setKey('')}}/></label> : purpose === 'text' ?
      <label>服务商<select disabled={editing} value={kind} onChange={e => { setKind(e.target.value); setModel(defaults[e.target.value]); setKey('');setReuse('') }}>
        <option value="qwen">通义千问 · 中国内地</option><option value="deepseek">DeepSeek</option><option value="openai">OpenAI</option>
      </select></label> : <p className="tip">OpenAI 官方接口</p>}
    <label>模型 ID<input required maxLength={160} value={model} placeholder="填写服务商提供的模型名称" onChange={e => setModel(e.target.value)}/></label>
    {!editing && sameService.length > 0 && <label>密钥来源<select value={reuse} onChange={e=>{setReuse(e.target.value);setKey('')}}><option value="">手动填写</option>{sameService.map(m=><option key={m.id} value={m.id}>复用 {m.name} · {m.model}</option>)}</select></label>}
    {!reuse && <label>API Key<input type="password" autoComplete="new-password" required={!editing} value={key} maxLength={4096}
      placeholder={editing ? '已保存，留空则沿用原密钥' : relay ? '使用该中转独立发放的密钥' : '填写所选服务的官方密钥'} onChange={e => setKey(e.target.value)}/></label>}
    <label>配置名称（可选）<input value={name} maxLength={32} placeholder="便于区分不同账号或模型" onChange={e => setName(e.target.value)}/></label>
    <p className="tip">{relay ? `请使用兼容 ${purpose==='image'?'Images（返回 b64_json）':purpose==='vector'?'Embeddings':'Chat Completions'} 的可信中转。` : '密钥只用于对应的官方接口。'}密钥由 Windows 当前账户加密保存。复用会复制密钥，各配置独立更新。保存不会调用模型。</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      {editing && <button type="button" disabled={pending} className="text-btn danger" onClick={() => removing ? save(true) : setRemoving(true)}>{removing ? '确认移除' : '移除配置'}</button>}
      <CancelButton disabled={pending} close={cancel}>返回</CancelButton>
      <button className="primary" disabled={pending || removing}>{pending ? '处理中…' : activate && purpose==='text' ? '保存并用于聊天' : '保存配置'}</button>
    </div>
  </form></Dialog>
}

export function SettingsDialog({ data, models, currentModel, close, submit, setModels }) {
  const [nickname, setName] = useState(data.nickname)
  const [provider, setProvider] = useState(currentModel?.id || '')
  const [memory, setMemory] = useState(data.memory)
  const [config, configure] = useState(null)
  const [prefs, setPrefs] = useState(()=>({memoryProvider:data.memoryProvider || '', promptProvider:data.promptProvider || '',
    imageProvider:data.imageProvider || '', vectorProvider:data.vectorProvider || '', autoMemory:!!data.autoMemory,
    autoArt:!!data.autoArt, artStyle:data.artStyle || '日系动画，细腻光影，电影感构图',threshold:data.threshold || 24}))
  const pref = (field,value) => setPrefs(p=>({...p,[field]:value}))
  const thresholds = [...new Set([12,24,48,prefs.threshold].map(n=>Math.max(n,memory+4)))].sort((a,b)=>a-b)
  const selector = (field,label,purpose,empty) => <label>{label}<select value={prefs[field]} onChange={e=>pref(field,e.target.value)}>
    <option value="">{empty}</option>{models.filter(m=>m.purpose===purpose).map(m=><option value={m.id} key={m.id}>{m.name} · {m.model}</option>)}
  </select></label>
  const activate = !provider && !config?.id
  const preferences = { nickname:nickname.trim() || data.nickname, memory, ...prefs, autoArt:!!prefs.imageProvider && prefs.autoArt }
  const [original] = useState({prefs,provider})
  const dirty = nickname!==data.nickname || memory!==data.memory || provider!==original.provider || JSON.stringify(prefs)!==JSON.stringify(original.prefs)
  if (config) return <ConnectionForm activate={activate} initial={config} models={models} cancel={() => configure(null)} saved={result => {
      setModels(result.models)
      const added=result.models.find(m=>m.id===result.id)
      if (!added) {
        if (provider === config.id) setProvider('')
        for (const k of Object.keys(prefs)) if (prefs[k]===config.id) pref(k,'')
      } else if (!config.id && added.purpose==='image') pref('imageProvider',added.id)
      else if (activate && added.purpose==='text') return submit({...preferences,provider:added.id})
      configure(null)
    }}/>
  return <Dialog title="个人设置" dirty={dirty} close={close}><form onSubmit={e => {
    e.preventDefault()
    if (nickname.trim()) submit({ nickname:nickname.trim(), provider, memory, ...prefs, autoArt:!!prefs.imageProvider && prefs.autoArt })
  }}>
    <label>我的昵称<input value={nickname} maxLength={24} required onChange={e => setName(e.target.value)}/></label>
    <div><h3>接口管理 · 点击文本模型设为聊天默认</h3>
      <div className="add-models">{[['qwen','官方直连'],['relay','自定义中转']].map(([kind,label]) =>
        <button type="button" className="secondary" key={kind} onClick={() => configure({kind})}><Plus size={15}/>{label}</button>)}</div>
      <div className="model-list">{models.map(model => <div key={model.id} className="model-line">
        <button className="model" type="button" aria-pressed={model.id === provider || model.id===prefs.imageProvider || model.id===prefs.vectorProvider} onClick={() => model.purpose==='text'?setProvider(model.id):pref(model.purpose+'Provider',model.id)}>
          <span>{model.name}<small>{model.model}</small><small>{{text:'文本',image:'绘图',vector:'向量'}[model.purpose]} · {model.kind === 'relay' ? `中转 · ${new URL(model.base).host}` : '官方直连'}</small></span>
          {[provider,prefs.imageProvider,prefs.vectorProvider].includes(model.id) && <Check size={18}/>}
        </button>
        {model.managed && <IconBtn label={`编辑接口 ${model.name}`} onClick={() => configure(model)}><Pencil size={16}/></IconBtn>}
      </div>)}</div>
      {!provider && <p className="tip">{models.some(m=>m.purpose==='text') ? '点选上方的文本模型，然后保存设置。' : '先添加一个文本模型，即可和角色聊天。填写配置不会产生调用。'}</p>}
    </div>
    <details className="pref-section">
      <summary><span>记忆与上下文</span><small>保留 {memory} 条{prefs.autoMemory && ' · 自动压缩'}{prefs.vectorProvider && ' · 向量检索'}</small><ChevronDown size={16}/></summary>
    {selector('memoryProvider','记忆摘要模型','text','跟随聊天模型')}
    {selector('vectorProvider','向量检索模型','vector','关闭 · 使用本地关键词检索')}
    <label>保留的最近原文<select value={memory} onChange={e => setMemory(Number(e.target.value))}>
      {[8, 16, 30].map(n => <option key={n} value={n}>{n} 条消息</option>)}
    </select></label>
    <label className="toggle"><input type="checkbox" checked={prefs.autoMemory} onChange={e=>pref('autoMemory',e.target.checked)}/>自动压缩较早消息，保留全部原文</label>
    {prefs.autoMemory && <label>未归档消息达到<select value={Math.max(prefs.threshold,memory+4)} onChange={e=>pref('threshold',Number(e.target.value))}>
      {thresholds.map(n=><option key={n} value={n}>{n} 条（保留最近 {memory} 条）</option>)}
    </select></label>}
    </details>
    <details className="pref-section">
      <summary><span>场景绘图</span><small>{!prefs.imageProvider ? '未选择接口' : prefs.autoArt ? '自动绘图已开启' : '手动绘图'}</small><ChevronDown size={16}/></summary>
      {selector('imageProvider','绘图接口','image','未选择 · 请添加绘图用途的接口')}
      {selector('promptProvider','分镜提示词模型','text','跟随聊天模型')}
      <label>默认画风<input maxLength={160} value={prefs.artStyle} onChange={e=>pref('artStyle',e.target.value)}/></label>
      <label className="toggle"><input type="checkbox" disabled={!prefs.imageProvider} checked={!!prefs.imageProvider && prefs.autoArt} onChange={e=>pref('autoArt',e.target.checked)}/>检测到转场时自动绘图（每轮至多一张）</label>
    </details>
    <p className="tip">所选服务将收到相应用途的剧情、资料或绘图描述。自动压缩、向量检索和绘图会额外调用接口，可能产生费用。未填写密钥时仅使用本地功能。</p>
    <div className="actions"><CancelButton close={close}/><button className="primary" disabled={!nickname.trim()}>保存设置</button></div>
  </form></Dialog>
}

export function ThreadDialog({thread,characters,close,remove,rename}) {
  const [title,setTitle] = useState(thread?.title || '')
  const [count,setCount] = useState(null)
  useEffect(()=>{
    if (rename || !thread) return
    albumCount(thread.id).then(setCount,()=>setCount('?'))
  },[thread?.id,!!rename])
  if (!thread) return null
  const c=chatProfile(thread,characters)
  return <Dialog title={rename?'重命名对话':'删除对话？'} dirty={title!==(thread.title || '')} close={close}>
    <div className="thread-summary"><Portrait c={c}/><div><b>{thread.title || c.name}</b>
      <small>{thread.title && c.name+' · '}{new Date(thread.time).toLocaleString('zh-CN')}</small>
      <p>{preview(thread)}</p></div></div>
    {rename ? <form onSubmit={e=>{e.preventDefault();rename(title.trim())}}>
      <label>对话标题<input value={title} maxLength={36} placeholder={c.name} onChange={e=>setTitle(e.target.value)}/></label>
      <div className="actions"><CancelButton close={close}/><button className="primary">保存标题</button></div>
    </form> : <><p className="tip">将永久删除这段对话的 {thread.messages.length} 条消息和 {count ?? '…'} 张图片，无法撤销。</p>
      <div className="actions"><button className="secondary" onClick={close}>取消</button><button className="delete" onClick={remove}>确认删除</button></div></>}
  </Dialog>
}
