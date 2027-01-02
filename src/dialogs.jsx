import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Heart, MessageCircle, ImagePlus, Trash2, X, Pencil, Plus, ShieldCheck, Network, Search, Copy, KeyRound, Users, Download, Upload, Lock, Monitor, UserPlus, Eye, EyeOff, ClipboardPaste, RefreshCw, Zap, Smartphone } from 'lucide-react'
import { categories, roster } from './characters'
import { IconBtn, Portrait } from './discover'
import { avatarFrom, blankCharacter, albumCount, chatProfile, preview } from './storage'
import { exportServerBackup, importServerBackup, formatBytes } from './world-api'
import { api, signOut, reauthenticate } from './session'
import { parseMessage } from './message-format.js'
import { normalizeRelay, relayEndpoint, sanitizeApiKey } from '../relay.mjs'
import { useBackOverlay } from './back-stack.js'
import { fetchAndroidLatest, getAndroidVersion, installUpdate, isAndroidApp, saveFile, textToBase64 } from './native-bridge.js'
import { LivePortraitMedia } from './live-portraits.jsx'

export function allowDiscard(scope=document) {
  const dirty = scope === document ? document.querySelector('dialog[open][data-dirty]') : scope.matches('[data-dirty]')
  return !dirty || window.confirm('还有内容没有保存。确定放弃这些修改吗？')
}

export function CancelButton({close, children='取消', ...props}) {
  return <button type="button" className="secondary" {...props} onClick={e=>{
    if (allowDiscard(e.currentTarget.closest('dialog'))) close()
  }}>{children}</button>
}

export function Dialog({ title, close, children, dirty=false, origin, className='', closable=true }) {
  const ref = useRef(null)
  async function dismiss() {
    if (!closable) return
    const dialog = ref.current
    if (!dialog || dialog.dataset.leaving || !allowDiscard(dialog)) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!reduced) {
      dialog.dataset.leaving = 'true'
      const exit = dialog.getAnimations().find(a =>
        a.animationName === 'preview-out' || a.animationName === 'panel-out' || a.animationName === 'sheet-down',
      )
      if (exit) {
        await Promise.race([
          exit.finished.catch(() => {}),
          new Promise(resolve => setTimeout(resolve, 180)),
        ])
      }
      if (!dialog.open || !dialog.isConnected) return
    }
    close()
  }
  useBackOverlay(true, () => { if (closable) dismiss() })
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className={[origin ? 'preview-dialog' : '', className].filter(Boolean).join(' ') || undefined}
    style={origin && { transformOrigin:`calc(50% + ${origin.x}px - 50vw) calc(50% + ${origin.y}px - 50dvh)` }}
    aria-label={title} data-dirty={dirty || undefined} onCancel={e=>{ e.preventDefault(); dismiss() }}
    onClick={e => e.target === e.currentTarget && dismiss()}>
    <div className="dialog-panel">
      <div className="dialog-head"><h2>{title}</h2>{closable && <IconBtn label="关闭" onClick={dismiss}><X size={20}/></IconBtn>}</div>
      {children}
    </div>
  </dialog>
}

export function AndroidUpdateDialog({ update, localVersion, close }) {
  const [started, setStarted] = useState(false)
  const forced = Boolean(update?.force)

  function handleUpdate() {
    setStarted(true)
    installUpdate(update.downloadUrl || '/api/app/android/apk')
    if (!forced) close()
  }

  function handleLater() {
    if (forced) return
    try { localStorage.setItem('echo.android.update.dismissed', String(update.versionCode)) } catch { /* ignore */ }
    close()
  }

  return <Dialog title={forced ? '需要更新客户端' : '发现新版本'} close={close} closable={!forced}>
    <div className="world-form">
      <p className="tip">
        <strong>Echo Android v{update.versionName}</strong>
        {localVersion?.versionName ? `（当前 v${localVersion.versionName}）` : ''}
        {update.size ? ` · ${formatBytes(update.size)}` : ''}
      </p>
      {update.notes ? <div className="update-notes">{update.notes}</div> : <p className="tip">包含最新功能优化与问题修复，建议更新。</p>}
      {started && <p className="ok-note" role="status">已启动后台下载，完成后将自动拉起系统安装界面。</p>}
      <div className="actions">
        {!forced && <button type="button" className="secondary" onClick={handleLater}>稍后提醒</button>}
        <button type="button" className="primary" onClick={handleUpdate}><Download size={15}/>立即更新</button>
      </div>
    </div>
  </Dialog>
}

export function RolePreview({ c, origin, liveSrc, layer, returning, favorite, favorites, openChat, onImportToWorld, hasWorlds, close }) {
  const liked = favorites.includes(c.id)
  return <Dialog title="角色预览" close={close} origin={origin}>
    <div className="role-preview">
      <div className="preview-poster" style={{ '--tint':c.tint || '#202b32' }}>
        <LivePortraitMedia c={c} liveSrc={liveSrc} layer={layer} slotId={`preview-${c.id}`} kind="preview" activeOverride={true} className="preview-media"/>
        <div><h2>{c.name}</h2><p>{c.subtitle}</p></div>
      </div>
      <div className="preview-tags">{c.tags.map(t => <span className="tag" key={t}>{t}</span>)}</div>
      <h3>开场白</h3>
      <p className="preview-line">{parseMessage(c.greeting).map((part, i) =>
        <span key={`${part.type}-${i}`} className={`message-segment message-${part.type}`}>{part.text}</span>)}</p>
      <div className="actions">
        <button className="secondary" aria-pressed={liked} onClick={() => favorite(c.id)}>
          <Heart size={17} fill={liked ? 'currentColor' : 'none'}/>{liked ? '已收藏' : '收藏'}
        </button>
        {hasWorlds && onImportToWorld && <button className="secondary" onClick={() => onImportToWorld(c)}>
          <UserPlus size={16}/>导入到已有世界
        </button>}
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
  const [saving, setSaving] = useState(false)
  const personaRef = useRef(null)
  const greetingRef = useRef(null)
  useLayoutEffect(() => {
    for (const el of [personaRef.current, greetingRef.current]) {
      if (!el) continue
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.42))}px`
    }
  }, [c.persona, c.greeting])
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
  async function save(e) {
    e.preventDefault()
    if (saving || loading) return
    const edited = { ...c, id: c.id || crypto.randomUUID() }
    for (const key of ['name','subtitle','persona','greeting']) {
      edited[key] = c[key].trim()
      if (!edited[key]) return setError('内容不能只有空格。')
    }
    setSaving(true); setError('')
    try {
      const ok = await submit(edited)
      if (ok === false) setError('保存角色模板失败，请重试。')
    } catch (err) {
      setError(err?.message || '保存角色模板失败，请重试。')
    } finally {
      setSaving(false)
    }
  }
  const dirty = loading || saving || Object.keys(c).some(k=>k==='tags' ? c.tags[0]!==start.tags[0] : c[k]!==start[k])
  return <Dialog dirty={dirty} className="editor-dialog" title={existing ? '编辑角色' : '创建角色'} close={close}>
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
      <div className="field-group">
        <div className="field-meta"><label htmlFor="role-persona">角色设定</label><small>{c.persona.length} / 2400</small></div>
        <textarea ref={personaRef} id="role-persona" className="persona-input" rows={7} required maxLength={2400} value={c.persona}
          placeholder="TA 是谁？性格如何？和你是什么关系？说话风格、口头禅或相处细节都可以写在这里…"
          onChange={e => { const persona = e.target.value; set(old => ({ ...old, persona })) }}/>
      </div>
      <div className="field-group">
        <div className="field-meta"><label htmlFor="role-greeting">开场白</label><small>{c.greeting.length} / 1000</small></div>
        <textarea ref={greetingRef} id="role-greeting" className="greeting-input" rows={4} required maxLength={1000} value={c.greeting}
          placeholder="新对话开始时，TA 会说的第一句话。可用 *动作* 和 〔心声〕。"
          onChange={e => { const greeting = e.target.value; set(old => ({ ...old, greeting })) }}/>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions sticky-actions">{existing && <button type="button" className="text-btn danger" disabled={saving} onClick={e=>{if(allowDiscard(e.currentTarget.closest('dialog'))) remove()}}><Trash2 size={16}/>删除角色</button>}
        <CancelButton disabled={saving} close={close}/>
        <button className="primary" disabled={loading || saving}>{saving ? '保存中…' : existing ? '保存修改' : '创建并开聊'}</button>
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
  const [saving,setSaving] = useState(false)
  const selected = ids.map(id => characters.find(c => c.id === id)).filter(Boolean)
  const duplicate = new Set(selected.map(c => c.name)).size !== selected.length
  const toggle = id => setIds(ids.includes(id) ? ids.filter(v => v !== id) : [...ids,id])
  const choices = characters.filter(c => (c.name+' '+c.subtitle).toLowerCase().includes(query.trim().toLowerCase()))
  const available = choices.filter(c=>!ids.includes(c.id))
  const match = ids.length<6 && query.trim() && (available.find(c=>c.id===active) || available.find(c=>c.name===query.trim()) || available[0])
  const highlighted = useRef(null)
  useEffect(()=>{ highlighted.current?.scrollIntoView({block:'nearest'}) },[match])
  const dirty = saving || name!==(existing?.name || '') || scene!==(existing?.scene || '') || ids.join()!==(existing?.ids || []).join()
  function searchKey(e) {
    if (!['Enter','ArrowDown','ArrowUp'].includes(e.key) || e.nativeEvent.isComposing || e.keyCode===229) return
    e.preventDefault()
    if (!match) return
    if (e.key==='Enter') { toggle(match.id); setQuery(''); setActive(null); return }
    const next = available.indexOf(match) + (e.key==='ArrowDown' ? 1 : -1)
    setActive(available[(next+available.length)%available.length].id)
  }
  async function handleSubmit(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true); setError('')
    try {
      const ok = await submit({ name:name.trim() || selected.map(c => c.name).join('、').slice(0,40), scene:scene.trim(), ids })
      if (ok === false) setError('创建群聊失败，请重试。')
    } catch (err) {
      setError(err?.message || '创建群聊失败，请重试。')
    } finally {
      setSaving(false)
    }
  }
  return <Dialog dirty={dirty} title={existing ? '管理群聊' : '创建群聊'} close={close}><form onSubmit={handleSubmit}>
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
    {(duplicate || error) && <p className="error" role="alert">{duplicate ? '请避免选择重名角色，方便群友区分彼此。' : error}</p>}
    <div className="actions"><CancelButton disabled={saving} close={close}/><button className="primary" disabled={saving || selected.length < 2 || duplicate}>{saving ? '保存中…' : existing ? '保存群聊' : '创建并进入'}</button></div>
  </form></Dialog>
}

const defaults = { qwen:'qwen-plus', deepseek:'deepseek-chat', openai:'gpt-5.4-mini', relay:'' }
const modelPresets = {
  qwen: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  openai: ['gpt-5.4-mini', 'gpt-5.4', 'gpt-4o-mini'],
}
const relayPresets = [
  { label:'硅基流动', name:'硅基流动', base:'https://api.siliconflow.cn/v1', model:'deepseek-ai/DeepSeek-V3' },
  { label:'OpenRouter', name:'OpenRouter', base:'https://openrouter.ai/api/v1', model:'openai/gpt-4o-mini' },
  { label:'火山方舟', name:'火山方舟', base:'https://ark.cn-beijing.volces.com/api/v3', model:'' },
  { label:'Gemini', name:'Gemini', base:'https://generativelanguage.googleapis.com/v1beta/openai', model:'gemini-2.5-flash' },
  { label:'Kimi', name:'Kimi', base:'https://api.moonshot.cn/v1', model:'moonshot-v1-8k' },
  { label:'智谱', name:'智谱 GLM', base:'https://open.bigmodel.cn/api/paas/v4', model:'glm-4-flash' },
  { label:'Ollama', name:'本地 Ollama', base:'http://127.0.0.1:11434/v1', model:'', local:true },
]
const supportsTextSecurity = typeof CSS !== 'undefined' && !!CSS.supports?.('-webkit-text-security', 'disc')

function ConnectionForm({ initial, cancel, saved, models, activate, user }) {
  const [kind, setKind] = useState(initial.kind)
  const [purpose, setPurpose] = useState(initial.purpose || 'text')
  const [reuse, setReuse] = useState('')
  const [model, setModel] = useState(initial.model || defaults[kind])
  const [base, setBase] = useState(initial.base || '')
  const [name, setName] = useState(initial.name || '')
  const [key, setKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [keyNote, setKeyNote] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [testing, setTesting] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const [probe, setProbe] = useState({ type:'', text:'' })
  const [discovered, setDiscovered] = useState([])
  const [removing, setRemoving] = useState(false)
  const keyInputRef = useRef(null)
  const relay = kind === 'relay'
  const editing = !!initial.id
  const allowLocal = !user || user.role === 'owner'
  const normalized = relay && normalizeRelay(base, { allowLocal })
  const sameService = models.filter(m => m.kind === kind && (!relay || m.base === normalized))
  const visibleRelayPresets = relayPresets.filter(p => allowLocal || !p.local)
  const quickModels = !relay && purpose === 'text' ? (modelPresets[kind] || []) : []
  const cleanedKey = sanitizeApiKey(key).value
  const hasCredential = editing || !!reuse || !!cleanedKey
  const canProbeBase = !relay || !!normalized

  function resetProbe() {
    setError('')
    setProbe({ type:'', text:'' })
  }

  function applyPreset(preset) {
    setBase(preset.base)
    setReuse('')
    setDiscovered([])
    if (!name.trim() || relayPresets.some(p => p.name === name.trim())) setName(preset.name)
    if (purpose === 'text' && preset.model && (!model.trim() || relayPresets.some(p => p.model === model.trim()))) {
      setModel(preset.model)
    }
    resetProbe()
  }

  function updateKey(raw) {
    setKey(raw)
    setKeyNote('')
    resetProbe()
  }

  async function pasteKey() {
    setKeyNote('')
    resetProbe()
    try {
      const raw = await navigator.clipboard.readText()
      const cleaned = sanitizeApiKey(raw)
      if (!cleaned.value) {
        setKeyNote('剪贴板里没有可粘贴的文字。')
        return
      }
      setKey(cleaned.value)
      setKeyNote(cleaned.changed ? '已粘贴，并自动清理了 Bearer 前缀或空白。' : '已从剪贴板粘贴。')
    } catch {
      setShowKey(true)
      keyInputRef.current?.focus()
      setKeyNote('当前浏览器未授权一键粘贴，已切为明文框，请长按输入框选择「粘贴」。')
    }
  }

  async function runTest() {
    if (testing || pending) return
    setTesting(true)
    resetProbe()
    try {
      const res = await api('/api/models/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: initial.id,
          kind,
          purpose,
          reuse,
          model: model.trim(),
          base: base.trim(),
          name: name.trim(),
          key: cleanedKey,
        }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '连接测试失败。')
      setProbe({ type:'ok', text:`${result.message || '连接正常'} · ${result.latencyMs} ms` })
    } catch (err) {
      setProbe({ type:'error', text: err instanceof TypeError ? '无法连接 Echo 服务。' : err.message })
    } finally {
      setTesting(false)
    }
  }

  async function fetchModels() {
    if (discovering || pending) return
    setDiscovering(true)
    resetProbe()
    try {
      const res = await api('/api/models/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: initial.id,
          kind,
          purpose,
          reuse,
          base: base.trim(),
          key: cleanedKey,
        }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '拉取模型列表失败。')
      setDiscovered(result.models || [])
      if (!model.trim() && result.models?.[0]) setModel(result.models[0])
      setProbe({ type:'ok', text:`已拉取 ${result.models.length} 个模型，可在下方选择或手填。` })
    } catch (err) {
      setProbe({ type:'error', text: err instanceof TypeError ? '无法连接 Echo 服务。' : err.message })
    } finally {
      setDiscovering(false)
    }
  }

  async function save(remove) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const res = await api('/api/models', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:initial.id, kind, purpose, reuse, model:model.trim(), base:base.trim(), name:name.trim(), key:cleanedKey, remove})})
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '配置保存失败。')
      saved(result)
    } catch (err) { setError(err instanceof TypeError ? '无法连接 Echo 服务。' : err.message); setPending(false) }
  }

  const dirty = !!(pending || key || reuse || kind!==initial.kind || purpose!==(initial.purpose || 'text') || model!==(initial.model || defaults[initial.kind]) || base!==(initial.base || '') || name!==(initial.name || ''))
  return <Dialog title={editing ? '编辑接口' : '添加接口'} dirty={dirty} close={cancel}>
    <form onSubmit={e => { e.preventDefault(); save(false) }}>
      <div className="connection-title">{relay ? <Network size={19}/> : <ShieldCheck size={19}/>}{relay ? '自定义中转' : '官方直连'}</div>
      <label>接口用途<select disabled={editing} value={purpose} onChange={e => {
        const next = e.target.value
        setPurpose(next); setReuse(''); setKey(''); setDiscovered([]); resetProbe()
        if (!relay && next !== 'text') setKind('openai')
        setModel(relay ? '' : next === 'image' ? 'gpt-image-2' : next === 'vector' ? 'text-embedding-3-small' : defaults[kind])
      }}><option value="text">文本 · 聊天、记忆、提示词</option><option value="image">绘图 · 场景与参考图</option><option value="vector">向量 · 记忆检索</option></select></label>

      {relay ? <div className="field-group">
        <label htmlFor="conn-base">中转地址（Base URL）</label>
        {!editing && <div className="preset-chips" role="group" aria-label="常见中转预设">
          {visibleRelayPresets.map(p => <button key={p.label} type="button" className={normalized === normalizeRelay(p.base, { allowLocal }) ? 'active' : ''}
            onClick={() => applyPreset(p)}>{p.label}</button>)}
        </div>}
        <input id="conn-base" type="url" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
          placeholder="https://api.example.com/v1" required readOnly={editing} value={base}
          onChange={e => { setBase(e.target.value); setReuse(''); setDiscovered([]); resetProbe() }}/>
        {base.trim() && (normalized
          ? <small className="field-note ok">实际请求：{relayEndpoint(normalized, purpose)}</small>
          : <small className="field-note bad">{allowLocal ? '请填 https:// 开头地址（本机可用 http://），无需附带查询参数。' : '普通成员请使用公网 https:// 地址，不支持本机或内网。'}</small>)}
      </div> : purpose === 'text' ?
        <label>服务商<select disabled={editing} value={kind} onChange={e => { setKind(e.target.value); setModel(defaults[e.target.value]); setKey(''); setReuse(''); setDiscovered([]); resetProbe() }}>
          <option value="qwen">通义千问 · 中国内地</option><option value="deepseek">DeepSeek</option><option value="openai">OpenAI</option>
        </select></label> : <p className="tip">OpenAI 官方接口</p>}

      {!editing && sameService.length > 0 && <label>密钥来源<select value={reuse} onChange={e => { setReuse(e.target.value); setKey(''); resetProbe() }}><option value="">手动填写</option>{sameService.map(m => <option key={m.id} value={m.id}>复用 {m.name} · {m.model}</option>)}</select></label>}

      {!reuse && <div className="field-group">
        <label htmlFor="conn-key">API Key</label>
        <div className="key-input-wrap">
          <input ref={keyInputRef} id="conn-key"
            type={showKey || supportsTextSecurity ? 'text' : 'password'}
            className={!showKey && supportsTextSecurity ? 'key-masked' : ''}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} inputMode="text" enterKeyHint="done"
            required={!editing} value={key} maxLength={4096}
            placeholder={editing ? '已安全保存，留空则沿用原密钥' : relay ? '粘贴该中转的密钥' : '粘贴官方 API Key'}
            onChange={e => updateKey(e.target.value)}
            onBlur={e => {
              const cleaned = sanitizeApiKey(e.target.value)
              if (cleaned.changed) { setKey(cleaned.value); setKeyNote('已自动去除 Bearer 前缀或多余空白。') }
            }}
            onPaste={e => {
              const pasted = e.clipboardData?.getData('text')
              if (!pasted) return
              const cleaned = sanitizeApiKey(pasted)
              if (cleaned.changed && (!key || (e.target.selectionStart === 0 && e.target.selectionEnd === key.length))) {
                e.preventDefault()
                setKey(cleaned.value)
                setKeyNote('已自动去除 Bearer 前缀或多余空白。')
                resetProbe()
              }
            }}/>
          <button type="button" className="key-tool" onClick={pasteKey} title="从剪贴板粘贴" aria-label="粘贴 API Key"><ClipboardPaste size={15}/><span>粘贴</span></button>
          <button type="button" className="key-tool icon-only" onClick={() => setShowKey(v => !v)} aria-label={showKey ? '隐藏 API Key' : '显示 API Key'} aria-pressed={showKey}>
            {showKey ? <EyeOff size={16}/> : <Eye size={16}/>}
          </button>
        </div>
        {keyNote && <small className="field-note ok" role="status">{keyNote}</small>}
      </div>}

      <div className="field-group">
        <label htmlFor="conn-model">模型 ID</label>
        <div className="model-input-row">
          <input id="conn-model" list="conn-model-options" required maxLength={160}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            value={model} placeholder="填写或点右侧拉取模型"
            onChange={e => { setModel(e.target.value); resetProbe() }}/>
          <button type="button" className="secondary compact-btn"
            disabled={discovering || pending || testing || !hasCredential || !canProbeBase}
            title={!hasCredential ? '先填写 API Key 再拉取' : '从服务商拉取可用模型列表'}
            onClick={fetchModels}><RefreshCw size={14} className={discovering ? 'spin' : ''}/>{discovering ? '拉取中' : '拉取'}</button>
        </div>
        <datalist id="conn-model-options">
          {(discovered.length ? discovered : quickModels).map(id => <option key={id} value={id}/>)}
        </datalist>
        {discovered.length > 0 ? <select aria-label="选择拉取到的模型" value={discovered.includes(model) ? model : ''} onChange={e => { if (e.target.value) { setModel(e.target.value); resetProbe() } }}>
          <option value="">已拉取 {discovered.length} 个模型，点击填入…</option>
          {discovered.map(id => <option key={id} value={id}>{id}</option>)}
        </select> : quickModels.length > 0 && <div className="preset-chips" role="group" aria-label="常用模型">
          {quickModels.map(id => <button key={id} type="button" className={model === id ? 'active' : ''} onClick={() => { setModel(id); resetProbe() }}>{id}</button>)}
        </div>}
      </div>

      <label>配置名称（可选）<input value={name} maxLength={32} placeholder="便于区分不同账号或模型" onChange={e => setName(e.target.value)}/></label>

      {probe.text && <p className={probe.type === 'error' ? 'error' : 'ok-note'} role={probe.type === 'error' ? 'alert' : 'status'}>{probe.text}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <p className="tip">密钥仅归当前账号在服务器加密保存，换设备登录同一账号会自动同步。直接保存不会调用模型；点「测试」会发送一次极短校验请求。</p>
      <div className="actions">
        {editing && <button type="button" disabled={pending || testing} className="text-btn danger" onClick={() => removing ? save(true) : setRemoving(true)}>{removing ? '确认移除' : '移除'}</button>}
        <button type="button" className="secondary" disabled={testing || pending || discovering || !hasCredential || !canProbeBase || !model.trim()} onClick={runTest}>
          <Zap size={14}/>{testing ? '测试中…' : '测试'}
        </button>
        <CancelButton disabled={pending} close={cancel}>返回</CancelButton>
        <button className="primary" disabled={pending || removing}>{pending ? '保存中…' : activate && purpose==='text' ? '保存并聊天' : '保存'}</button>
      </div>
    </form>
  </Dialog>
}

function formatTime(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function AccountSecurityDialog({ user, close }) {
  const isOwner = user.role === 'owner'
  const minLen = isOwner ? 15 : 8
  const maxLen = isOwner ? 256 : 128
  const [currentPassword, setCurrent] = useState('')
  const [newPassword, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [pwdStatus, setPwdStatus] = useState({ type: '', text: '' })
  const [savingPwd, setSavingPwd] = useState(false)
  const [sessions, setSessions] = useState(null)
  const [sessionError, setSessionError] = useState('')
  const [busySession, setBusySession] = useState('')

  async function loadSessions() {
    setSessionError('')
    try {
      const res = await api('/api/account/sessions', { cache: 'no-store' })
      const list = await res.json()
      if (!res.ok) throw Error(list.error || '无法读取登录设备列表。')
      setSessions(list)
    } catch (e) { setSessionError(e.message || '读取失败。') }
  }
  useEffect(() => { loadSessions() }, [])

  async function submitPassword(e) {
    e.preventDefault()
    if (savingPwd) return
    if (newPassword !== confirm) return setPwdStatus({ type: 'error', text: '两次输入的新密码不一致。' })
    setSavingPwd(true)
    setPwdStatus({ type: '', text: '' })
    try {
      const res = await api('/api/account/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '修改密码失败。')
      setCurrent(''); setNext(''); setConfirm('')
      setPwdStatus({ type: 'ok', text: result.revokedOthers ? `密码已修改，同时已下线其他 ${result.revokedOthers} 台设备。` : '密码已修改。' })
      loadSessions()
    } catch (err) {
      setPwdStatus({ type: 'error', text: err.message || '修改失败。' })
    } finally { setSavingPwd(false) }
  }

  async function revoke(payload, label) {
    setBusySession(label)
    setSessionError('')
    try {
      const res = await api('/api/account/sessions/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '操作失败。')
      if (result.revokedCurrent) { location.replace('/'); return }
      await loadSessions()
    } catch (err) {
      setSessionError(err.message || '操作失败。')
    } finally { setBusySession('') }
  }

  const dirty = !!(currentPassword || newPassword || confirm)
  const otherCount = (sessions || []).filter(s => !s.current).length
  return <Dialog title="账号安全与设备" dirty={dirty} close={close}>
    <form onSubmit={submitPassword}>
      <h3><KeyRound size={15}/> 修改密码</h3>
      <label>当前密码<input type="password" required autoComplete="current-password" value={currentPassword} onChange={e => setCurrent(e.target.value)}/></label>
      <label>新密码（{minLen}–{maxLen} 位）<input type="password" required minLength={minLen} maxLength={maxLen} autoComplete="new-password" value={newPassword} onChange={e => setNext(e.target.value)}/></label>
      <label>确认新密码<input type="password" required minLength={minLen} maxLength={maxLen} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)}/></label>
      {pwdStatus.text && <p className={pwdStatus.type === 'error' ? 'error' : 'ok-note'} role={pwdStatus.type === 'error' ? 'alert' : 'status'}>{pwdStatus.text}</p>}
      <div className="inline-actions"><button className="primary" disabled={savingPwd}>{savingPwd ? '保存中…' : '更新密码'}</button></div>
    </form>

    <div className="admin-block">
      <div className="admin-head">
        <h3><Monitor size={15}/> 登录设备</h3>
        {otherCount > 0 && <button type="button" className="text-btn danger" disabled={!!busySession} onClick={() => revoke({ allOthers: true }, 'all')}>下线其他全部设备</button>}
      </div>
      {sessionError && <p className="error" role="alert">{sessionError}</p>}
      {!sessions && !sessionError && <p className="tip">正在读取设备列表…</p>}
      {sessions && <div className="admin-list">{sessions.map(s => <div key={s.id} className="admin-item">
        <div>
          <strong>{s.device}{s.current && <span className="pill ok">当前设备</span>}{s.remember && <span className="pill">记住设备</span>}</strong>
          <small>最近活跃 {formatTime(s.lastSeenAt)} · 有效期至 {formatTime(s.expiresAt)}</small>
        </div>
        {!s.current && <button type="button" className="text-btn danger" disabled={busySession === s.id} onClick={() => revoke({ sessionId: s.id }, s.id)}>下线</button>}
      </div>)}</div>}
    </div>
    <div className="actions"><button type="button" className="secondary" onClick={close}>返回设置</button></div>
  </Dialog>
}

function AdminDialog({ close }) {
  const [tab, setTab] = useState('invites')
  const [invites, setInvites] = useState(null)
  const [users, setUsers] = useState(null)
  const [note, setNote] = useState('')
  const [expiresInHours, setExpires] = useState('168')
  const [maxUses, setMaxUses] = useState('1')
  const [created, setCreated] = useState(null)
  const [resetResult, setResetResult] = useState(null)
  const [copied, setCopied] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function refreshAll() {
    setError('')
    try {
      const [invRes, usrRes] = await Promise.all([
        api('/api/admin/invites', { cache: 'no-store' }),
        api('/api/admin/users', { cache: 'no-store' }),
      ])
      const [invData, usrData] = await Promise.all([invRes.json(), usrRes.json()])
      if (!invRes.ok) throw Error(invData.error || '无法读取邀请码。')
      if (!usrRes.ok) throw Error(usrData.error || '无法读取成员列表。')
      setInvites(invData)
      setUsers(usrData)
    } catch (e) { setError(e.message || '加载失败。') }
  }
  useEffect(() => { refreshAll() }, [])

  async function createInvite(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      const res = await api('/api/admin/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          note: note.trim(),
          expiresInHours: expiresInHours === '0' ? null : Number(expiresInHours),
          maxUses: Number(maxUses),
        }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '生成失败。')
      setCreated(result)
      setNote('')
      setCopied('')
      await refreshAll()
    } catch (err) { setError(err.message || '生成失败。') }
    finally { setBusy(false) }
  }

  async function revokeInvite(id) {
    setBusy(true); setError('')
    try {
      const res = await api('/api/admin/invites/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '撤销失败。')
      await refreshAll()
    } catch (err) { setError(err.message || '撤销失败。') }
    finally { setBusy(false) }
  }

  async function toggleUser(u) {
    const next = u.status === 'active' ? 'disabled' : 'active'
    if (next === 'disabled' && !window.confirm(`停用成员「${u.username}」？对方所有在线设备将立即被踢下线，无法继续登录。`)) return
    setBusy(true); setError('')
    try {
      const res = await api('/api/admin/users/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: u.id, status: next }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '操作失败。')
      await refreshAll()
    } catch (err) { setError(err.message || '操作失败。') }
    finally { setBusy(false) }
  }

  async function resetUser(u) {
    if (!window.confirm(`为成员「${u.username}」生成新的临时密码？对方旧密码和所有在线会话将立即失效。`)) return
    setBusy(true); setError('')
    try {
      const res = await api('/api/admin/users/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: u.id }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error || '重置失败。')
      setResetResult({ username: u.username, password: result.temporaryPassword })
      setCopied('')
      await refreshAll()
    } catch (err) { setError(err.message || '重置失败。') }
    finally { setBusy(false) }
  }

  async function handleCopy(label, value) {
    const ok = await copyText(value)
    setCopied(ok ? label : '复制失败，请手动选中复制')
  }

  const inviteLink = created ? `${location.origin}/?invite=${encodeURIComponent(created.code)}` : ''
  const statusLabel = { active: ['可用', 'ok'], used: ['已用完', ''], expired: ['已过期', ''], revoked: ['已撤销', 'danger'] }
  const uncopiedSecret = Boolean((created || resetResult) && !copied)

  return <Dialog title="邀请与成员管理" dirty={uncopiedSecret} close={close}>
    <div className="admin-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'invites'} onClick={() => setTab('invites')}><UserPlus size={15}/>邀请码{invites ? ` (${invites.filter(i => i.status === 'active').length})` : ''}</button>
      <button type="button" role="tab" aria-selected={tab === 'users'} onClick={() => setTab('users')}><Users size={15}/>成员{users ? ` (${users.length})` : ''}</button>
    </div>

    {error && <p className="error" role="alert">{error}</p>}

    {tab === 'invites' ? <>
      <form className="invite-form" onSubmit={createInvite}>
        <label>备注（可选，便于记住发给谁）<input maxLength={60} value={note} placeholder="例如：发给小王" onChange={e => setNote(e.target.value)}/></label>
        <div className="form-row">
          <label>有效期<select value={expiresInHours} onChange={e => setExpires(e.target.value)}>
            <option value="24">24 小时</option>
            <option value="168">7 天（默认）</option>
            <option value="720">30 天</option>
            <option value="0">永不过期</option>
          </select></label>
          <label>可用次数<select value={maxUses} onChange={e => setMaxUses(e.target.value)}>
            <option value="1">1 次（单人专用）</option>
            <option value="3">3 次</option>
            <option value="5">5 次</option>
            <option value="10">10 次</option>
          </select></label>
        </div>
        <button className="primary" disabled={busy}>{busy ? '生成中…' : '生成邀请码'}</button>
      </form>

      {created && <div className="secret-box" role="status">
        <div className="secret-head"><strong>新邀请码已生成（仅展示这一次）</strong><button type="button" className="text-btn" onClick={() => setCreated(null)}>关闭</button></div>
        <code className="secret-code">{created.code}</code>
        <div className="secret-actions">
          <button type="button" className="secondary" onClick={() => handleCopy('已复制邀请码', created.code)}><Copy size={14}/>复制邀请码</button>
          <button type="button" className="secondary" onClick={() => handleCopy('已复制邀请链接', inviteLink)}><Copy size={14}/>复制邀请链接</button>
        </div>
        {copied && <small className="ok-note">{copied}</small>}
      </div>}

      <p className="tip">仅站主可生成邀请码，受邀成员无法二次邀请他人。服务器仅保存邀请码哈希。</p>

      <div className="admin-list">
        {!invites && <p className="tip">正在读取邀请记录…</p>}
        {invites?.length === 0 && <p className="tip">还没有生成过邀请码。</p>}
        {invites?.map(inv => {
          const [label, cls] = statusLabel[inv.status] || ['未知', '']
          return <div key={inv.id} className="admin-item">
            <div>
              <strong><code>{inv.prefix}…</code>{inv.note && <span> · {inv.note}</span>}<span className={`pill ${cls}`}>{label}</span></strong>
              <small>已用 {inv.usedCount}/{inv.maxUses} · 创建于 {formatTime(inv.createdAt)}{inv.expiresAt ? ` · 截止 ${formatTime(inv.expiresAt)}` : ' · 永不过期'}</small>
              {inv.usedBy?.length > 0 && <small>注册成员：{inv.usedBy.map(u => u.username).join('、')}</small>}
            </div>
            {inv.status === 'active' && <button type="button" className="text-btn danger" disabled={busy} onClick={() => revokeInvite(inv.id)}>撤销</button>}
          </div>
        })}
      </div>
    </> : <>
      {resetResult && <div className="secret-box" role="status">
        <div className="secret-head"><strong>已为「{resetResult.username}」重置临时密码</strong><button type="button" className="text-btn" onClick={() => setResetResult(null)}>关闭</button></div>
        <code className="secret-code">{resetResult.password}</code>
        <div className="secret-actions">
          <button type="button" className="secondary" onClick={() => handleCopy('已复制临时密码', resetResult.password)}><Copy size={14}/>复制临时密码</button>
        </div>
        {copied && <small className="ok-note">{copied}</small>}
      </div>}

      <p className="tip">每位成员在自己的浏览器本地保存对话，并在个人设置中配置各自的 API Key，彼此完全隔离。</p>

      <div className="admin-list">
        {!users && <p className="tip">正在读取成员列表…</p>}
        {users?.length === 0 && <p className="tip">暂时还没有受邀注册的成员。</p>}
        {users?.map(u => <div key={u.id} className="admin-item">
          <div>
            <strong>{u.username}<span className={`pill ${u.status === 'active' ? 'ok' : 'danger'}`}>{u.status === 'active' ? '正常' : '已停用'}</span></strong>
            <small>注册于 {formatTime(u.createdAt)} · 在线设备 {u.activeSessions}{u.inviteNote ? ` · 备注：${u.inviteNote}` : ''}</small>
          </div>
          <div className="item-actions">
            <button type="button" className="text-btn" disabled={busy} onClick={() => resetUser(u)}>重置密码</button>
            <button type="button" className={`text-btn ${u.status === 'active' ? 'danger' : ''}`} disabled={busy} onClick={() => toggleUser(u)}>
              {u.status === 'active' ? '停用' : '启用'}
            </button>
          </div>
        </div>)}
      </div>
    </>}

    <div className="actions"><button type="button" className="secondary" onClick={close}>返回设置</button></div>
  </Dialog>
}

export function ReauthDialog({ user, onUnlocked, onSwitchAccount }) {
  const ref = useRef(null)
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)

  useBackOverlay(true, () => {})
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog.open) dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [])

  async function submit(e) {
    e.preventDefault()
    if (working) return
    setWorking(true); setError('')
    try {
      await reauthenticate({ username: user.username, password, remember })
      setPassword('')
      onUnlocked()
    } catch (err) {
      setError(err instanceof TypeError ? '无法连接 Echo，请检查网络后重试。' : err.message)
      setWorking(false)
    }
  }

  return <dialog ref={ref} aria-label="重新验证登录" onCancel={e => e.preventDefault()}>
    <div className="dialog-panel">
      <div className="dialog-head"><h2><Lock size={18}/> 登录已过期</h2></div>
      <p className="tip">当前页面的草稿和未保存内容仍保留在浏览器中。重新输入密码即可继续使用。</p>
      <form onSubmit={submit}>
        <label>当前账号<input readOnly value={user.username}/></label>
        <label>登录密码<input type="password" required autoFocus autoComplete="current-password" value={password} maxLength={256} placeholder="输入密码继续" onChange={e => setPassword(e.target.value)}/></label>
        <label className="toggle"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>记住此设备（14 天免登录）</label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="text-btn danger" disabled={working} onClick={onSwitchAccount}>退出并切换账号</button>
          <button className="primary" disabled={working}>{working ? '验证中…' : '继续使用'}</button>
        </div>
      </form>
    </div>
  </dialog>
}

function AccountCard({ user, openSecurity, openAdmin }) {
  const [working,setWorking]=useState(false)
  const [error,setError]=useState('')
  const isOwner = user.role === 'owner'
  async function logout() {
    if (!window.confirm('退出当前浏览器的账号？所有标签页都将退出，未保存的修改和草稿会丢失。本机聊天记录会保留。')) return
    setWorking(true)
    try { await signOut() }
    catch { setError('退出失败，请检查网络后重试。'); setWorking(false) }
  }
  return <div className="account-card">
    <div className="owner-account">
      <span className="account-id"><ShieldCheck size={17}/>{isOwner ? `站主 · ${user.username}` : `成员 · ${user.username}`}</span>
      <div className="account-actions">
        {isOwner && <button className="text-btn accent" type="button" onClick={openAdmin}><UserPlus size={14}/>邀请管理</button>}
        <button className="text-btn" type="button" onClick={openSecurity}><KeyRound size={14}/>安全</button>
        <button className="text-btn" type="button" disabled={working} onClick={logout}>{working?'退出中…':'退出'}</button>
      </div>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </div>
}

export function SettingsDialog({ data, models, currentModel, close, submit, setModels, user, onImportBackup, storageInfo, legacyInfo, onMigrateLegacy }) {
  const validModel = (id, purpose) => models.some(m => m.id === id && m.purpose === purpose) ? id : ''
  const [nickname, setName] = useState(data.nickname)
  const [provider, setProvider] = useState(currentModel?.id || '')
  const [memory, setMemory] = useState(data.memory)
  const [config, configure] = useState(null)
  const [subview, setSubview] = useState(null)
  const [backupMsg, setBackupMsg] = useState({ type: '', text: '' })
  const [backupBusy, setBackupBusy] = useState(false)
  const importInputRef = useRef(null)
  const inAndroidApp = isAndroidApp()
  const [localAppVer] = useState(() => getAndroidVersion())
  const [androidLatest, setAndroidLatest] = useState(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateMsg, setUpdateMsg] = useState('')

  useEffect(() => {
    let active = true
    fetchAndroidLatest().then(info => {
      if (active) setAndroidLatest(info)
    })
    return () => { active = false }
  }, [])

  async function handleCheckAndroidUpdate() {
    if (checkingUpdate) return
    setCheckingUpdate(true)
    setUpdateMsg('')
    try {
      const info = await fetchAndroidLatest()
      setAndroidLatest(info)
      if (!info?.available) {
        setUpdateMsg('暂未发布新的 Android 客户端安装包。')
      } else if (localAppVer && info.versionCode > localAppVer.versionCode) {
        setUpdateMsg(`发现新版本 v${info.versionName}，可点击下方按钮立即更新。`)
      } else {
        setUpdateMsg('当前已是最新版本。')
      }
    } finally {
      setCheckingUpdate(false)
    }
  }
  const [prefs, setPrefs] = useState(() => {
    const imageProvider = validModel(data.imageProvider, 'image')
    return {
      memoryProvider: validModel(data.memoryProvider, 'text'),
      promptProvider: validModel(data.promptProvider, 'text'),
      imageProvider,
      vectorProvider: validModel(data.vectorProvider, 'vector'),
      autoMemory: !!data.autoMemory,
      autoArt: !!imageProvider && !!data.autoArt,
      artStyle: data.artStyle || '日系动画，细腻光影，电影感构图',
      threshold: data.threshold || 24,
    }
  })
  const pref = (field,value) => setPrefs(p=>({...p,[field]:value}))
  const effectiveThreshold = Math.max(prefs.threshold || 24, memory + 2)
  const memoryOptions = [...new Set([8, 12, 16, 24, 32, memory])].sort((a,b)=>a-b)
  const thresholds = [...new Set([memory + 4, memory + 8, memory + 16, 24, 36, 48, effectiveThreshold].filter(n => n >= memory + 2 && n <= 120))].sort((a,b)=>a-b)
  const selector = (field,label,purpose,empty) => <label>{label}<select value={prefs[field]} onChange={e=>pref(field,e.target.value)}>
    <option value="">{empty}</option>{models.filter(m=>m.purpose===purpose).map(m=><option value={m.id} key={m.id}>{m.name} · {m.model}</option>)}
  </select></label>
  const activate = !provider && !config?.id
  const preferences = { nickname:nickname.trim() || data.nickname, memory, ...prefs, autoArt:!!prefs.imageProvider && prefs.autoArt }
  const [original, setOriginal] = useState({prefs,provider})
  const dirty = nickname!==data.nickname || memory!==data.memory || provider!==original.provider || JSON.stringify(prefs)!==JSON.stringify(original.prefs)

  async function handleExport() {
    setBackupBusy(true); setBackupMsg({ type: '', text: '' })
    try {
      const bundle = await exportServerBackup()
      const stamp = new Date().toISOString().slice(0, 10)
      const filename = `Echo-世界备份-${user.username}-${stamp}.json`
      saveFile(filename, 'application/json', textToBase64(JSON.stringify(bundle)))
      setBackupMsg({ type: 'ok', text: `已导出 ${bundle.worlds?.length || 0} 个世界、${bundle.templates?.length || 0} 个自建角色和 ${bundle.art?.length || 0} 张相册图片。` })
    } catch (err) {
      setBackupMsg({ type: 'error', text: err.message || '导出失败，请重试。' })
    } finally { setBackupBusy(false) }
  }

  async function handleImport(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!window.confirm('从备份恢复将导入或覆盖当前账号的服务端世界、自建角色和相册（支持新版世界备份及旧版 v1 备份），确定继续吗？')) return
    setBackupBusy(true); setBackupMsg({ type: '', text: '' })
    try {
      const text = await file.text()
      const res = await importServerBackup(JSON.parse(text))
      const snap = res.snapshot
      onImportBackup?.(snap)
      const p = snap?.prefs || {}
      const nextPrefs = {
        memoryProvider: validModel(p.memoryProvider, 'text'),
        promptProvider: validModel(p.promptProvider, 'text'),
        imageProvider: validModel(p.imageProvider, 'image'),
        vectorProvider: validModel(p.vectorProvider, 'vector'),
        autoMemory: !!p.autoMemory,
        autoArt: !!validModel(p.imageProvider, 'image') && !!p.autoArt,
        artStyle: p.artStyle || '日系动画，细腻光影，电影感构图',
        threshold: p.threshold || 24,
      }
      const nextProvider = validModel(p.provider, 'text')
      setName(p.nickname || data.nickname)
      setProvider(nextProvider)
      setMemory(p.memory || 16)
      setPrefs(nextPrefs)
      setOriginal({ prefs: nextPrefs, provider: nextProvider })
      setBackupMsg({ type: 'ok', text: `恢复完成：当前账号已载入 ${snap?.worlds?.length || 0} 个世界与 ${snap?.templates?.length || 0} 个自建角色。` })
    } catch (err) {
      setBackupMsg({ type: 'error', text: err.message || '导入失败，请确认备份文件有效。' })
    } finally { setBackupBusy(false) }
  }

  if (subview === 'security') return <AccountSecurityDialog user={user} close={() => setSubview(null)}/>
  if (subview === 'admin' && user.role === 'owner') return <AdminDialog close={() => setSubview(null)}/>
  if (config) return <ConnectionForm activate={activate} initial={config} models={models} user={user} cancel={() => configure(null)} saved={result => {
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
    <AccountCard user={user} openSecurity={() => setSubview('security')} openAdmin={() => setSubview('admin')}/>
    <label>我的昵称<input value={nickname} maxLength={24} required onChange={e => setName(e.target.value)}/></label>
    <div><h3>接口管理 · 点击文本模型设为聊天默认</h3>
      <div className="add-models">{[['qwen','官方直连'],['relay','自定义中转']].map(([kind,label]) =>
        <button type="button" className="secondary" key={kind} onClick={() => configure({kind})}><Plus size={15}/>{label}</button>)}</div>
      <div className="model-list">{models.map(model => {
        const roles = [
          model.id === provider && '聊天',
          model.id === prefs.memoryProvider && '摘要',
          model.id === prefs.promptProvider && '分镜',
          model.id === prefs.imageProvider && '绘图',
          model.id === prefs.vectorProvider && '向量',
        ].filter(Boolean)
        return <div key={model.id} className="model-line">
          <button className="model" type="button" aria-pressed={model.id === provider || model.id===prefs.imageProvider || model.id===prefs.vectorProvider} onClick={() => model.purpose==='text'?setProvider(model.id):pref(model.purpose+'Provider',model.id)}>
            <span>
              <strong className="model-title">{model.name}{roles.map(r => <em key={r} className="role-badge">{r}</em>)}</strong>
              <small>{model.model}</small>
              <small>{{text:'文本',image:'绘图',vector:'向量'}[model.purpose]} · {model.kind === 'relay' ? `中转 · ${(() => { try { return new URL(model.base).host } catch { return model.base || '自定义地址' } })()}` : '官方直连'}</small>
            </span>
            {[provider,prefs.imageProvider,prefs.vectorProvider].includes(model.id) && <Check size={18}/>}
          </button>
          {model.managed && <IconBtn label={`编辑接口 ${model.name}`} onClick={() => configure(model)}><Pencil size={16}/></IconBtn>}
        </div>
      })}</div>
      {!provider && <p className="tip">{models.some(m=>m.purpose==='text') ? '点选上方的文本模型，然后保存设置。' : '先添加一个你自己的文本模型，即可和角色聊天。填写配置不会产生调用。'}</p>}
    </div>
    <details className="pref-section">
      <summary><span>记忆与上下文</span><small>保留 {memory} 轮{prefs.autoMemory && ` · ${effectiveThreshold} 轮压缩`}{prefs.vectorProvider && ' · 向量检索'}</small><ChevronDown size={16}/></summary>
    {selector('memoryProvider','记忆摘要模型','text','跟随聊天模型')}
    {selector('vectorProvider','向量检索模型','vector','关闭 · 使用本地关键词检索')}
    <div className="form-row">
      <label>保留最近原文（轮数）<input type="number" min={4} max={60} value={memory} onChange={e => {
        const n = Math.max(4, Math.min(60, Math.floor(Number(e.target.value) || 16)))
        setMemory(n)
        if (prefs.threshold < n + 2) pref('threshold', Math.min(120, n + 8))
      }}/></label>
      <label>快捷选择<select value={memoryOptions.includes(memory) ? memory : ''} onChange={e => {
        const n = Number(e.target.value)
        if (!n) return
        setMemory(n)
        if (prefs.threshold < n + 2) pref('threshold', Math.min(120, n + 8))
      }}>
        {memoryOptions.map(n => <option key={n} value={n}>{n} 轮对话</option>)}
      </select></label>
    </div>
    <label className="toggle"><input type="checkbox" checked={prefs.autoMemory} onChange={e=>pref('autoMemory',e.target.checked)}/>自动压缩较早轮次（在未达阈值前自然携带全部未归档原文，无记忆空窗）</label>
    {prefs.autoMemory && <div className="form-row">
      <label>触发压缩阈值（未归档轮数）<input type="number" min={memory + 2} max={120} value={effectiveThreshold} onChange={e => {
        const n = Math.max(memory + 2, Math.min(120, Math.floor(Number(e.target.value) || 24)))
        pref('threshold', n)
      }}/></label>
      <label>快捷周期<select value={thresholds.includes(effectiveThreshold) ? effectiveThreshold : ''} onChange={e => { if (e.target.value) pref('threshold', Number(e.target.value)) }}>
        {thresholds.map(n => <option key={n} value={n}>满 {n} 轮压缩最早 {n - memory} 轮</option>)}
      </select></label>
    </div>}
    <p className="tip">用户发 1 次消息及其触发的全部角色回复、旁白与多气泡计为 1 轮。默认满 24 轮时压缩最早 8 轮、保留最近 16 轮原文。</p>
    </details>
    <details className="pref-section">
      <summary><span>场景绘图</span><small>{!prefs.imageProvider ? '未选择接口' : prefs.autoArt ? '自动绘图已开启' : '手动绘图'}</small><ChevronDown size={16}/></summary>
      {selector('imageProvider','绘图接口','image','未选择 · 请添加绘图用途的接口')}
      {selector('promptProvider','分镜提示词模型','text','跟随聊天模型')}
      <label>默认画风<input maxLength={160} value={prefs.artStyle} onChange={e=>pref('artStyle',e.target.value)}/></label>
      <label className="toggle"><input type="checkbox" disabled={!prefs.imageProvider} checked={!!prefs.imageProvider && prefs.autoArt} onChange={e=>pref('autoArt',e.target.checked)}/>检测到转场时自动绘图（每轮至多一张）</label>
    </details>
    <details className="pref-section">
      <summary><span>服务端同步与数据备份</span><small>{storageInfo ? `已用 ${formatBytes(storageInfo.usage?.textBytes)} · ${storageInfo.usage?.artCount || 0} 图` : '跨设备自动同步'}</small><ChevronDown size={16}/></summary>
      <p className="tip">世界、对话、记忆、关系、回灯岛与相册已统一保存在服务器 SQLite（按账号严格隔离），手机与电脑登录同一账号自动同步。</p>
      {storageInfo && <p className="tip">
        文本存储：{formatBytes(storageInfo.usage?.textBytes)}{storageInfo.quotas?.textBytes ? ` / ${formatBytes(storageInfo.quotas.textBytes)}` : '（不限）'}
        {' · '}相册图片：{storageInfo.usage?.artCount || 0} 张{storageInfo.quotas?.artLimit ? ` / ${storageInfo.quotas.artLimit} 张` : '（不限）'}
      </p>}
      <div className="backup-actions">
        <button type="button" className="secondary" disabled={backupBusy} onClick={handleExport}><Download size={15}/>导出完整备份</button>
        <button type="button" className="secondary" disabled={backupBusy} onClick={() => importInputRef.current?.click()}><Upload size={15}/>导入备份恢复</button>
        {legacyInfo && onMigrateLegacy && <button type="button" className="secondary" disabled={backupBusy} onClick={async () => {
          setBackupBusy(true); setBackupMsg({ type: '', text: '' })
          try {
            const msg = await onMigrateLegacy()
            setBackupMsg({ type: 'ok', text: msg || '本机旧版记录已同步到服务器。' })
          } catch (err) {
            setBackupMsg({ type: 'error', text: err.message || '迁移失败。' })
          } finally { setBackupBusy(false) }
        }}><RefreshCw size={15}/>同步本机旧记录</button>}
        <input ref={importInputRef} type="file" hidden accept="application/json,.json" disabled={backupBusy} onChange={handleImport}/>
      </div>
      {backupMsg.text && <p className={backupMsg.type === 'error' ? 'error' : 'ok-note'} role={backupMsg.type === 'error' ? 'alert' : 'status'}>{backupMsg.text}</p>}
    </details>
    {(inAndroidApp || androidLatest?.available) && <details className="pref-section">
      <summary>
        <span>Android 客户端</span>
        <small>
          {inAndroidApp
            ? `v${localAppVer?.versionName || '未知'}${androidLatest?.available && localAppVer && androidLatest.versionCode > localAppVer.versionCode ? ` · 有新版 v${androidLatest.versionName}` : ''}`
            : `v${androidLatest.versionName}${androidLatest.size ? ` · ${formatBytes(androidLatest.size)}` : ''}`}
        </small>
        <ChevronDown size={16}/>
      </summary>
      {inAndroidApp ? <>
        <p className="tip">当前运行在 Echo Android 客户端（v{localAppVer?.versionName || '未知'}）。</p>
        {androidLatest?.available && localAppVer && androidLatest.versionCode > localAppVer.versionCode && <>
          <p className="ok-note">最新版本：v{androidLatest.versionName}{androidLatest.size ? ` · ${formatBytes(androidLatest.size)}` : ''}</p>
          {androidLatest.notes && <div className="update-notes">{androidLatest.notes}</div>}
        </>}
        {updateMsg && <p className="tip" role="status">{updateMsg}</p>}
        <div className="backup-actions">
          <button type="button" className="secondary" disabled={checkingUpdate} onClick={handleCheckAndroidUpdate}>
            <RefreshCw size={15} className={checkingUpdate ? 'spin' : ''}/>{checkingUpdate ? '检查中…' : '检查更新'}
          </button>
          {androidLatest?.available && localAppVer && androidLatest.versionCode > localAppVer.versionCode && (
            <button type="button" className="primary" onClick={() => installUpdate(androidLatest.downloadUrl || '/api/app/android/apk')}>
              <Download size={15}/>立即更新
            </button>
          )}
        </div>
      </> : <>
        <p className="tip">
          最新版本：v{androidLatest.versionName}
          {androidLatest.size ? ` · ${formatBytes(androidLatest.size)}` : ''}
          ，安装后可直接免浏览器访问本站并支持原生保存文件与自动更新。
        </p>
        {androidLatest.notes && <div className="update-notes">{androidLatest.notes}</div>}
        <div className="backup-actions">
          <button type="button" className="secondary" onClick={() => installUpdate(androidLatest.downloadUrl || '/api/app/android/apk')}>
            <Smartphone size={15}/>下载 Android 客户端
          </button>
        </div>
      </>}
    </details>}
    <p className="tip">所选服务将收到相应用途的剧情、资料或绘图描述。各账号的模型配置与密钥彼此隔离，自动压缩、向量检索和绘图可能产生额外费用。</p>
    <div className="actions"><CancelButton close={close}/><button className="primary" disabled={!nickname.trim()}>保存设置</button></div>
  </form></Dialog>
}

export function ThreadDialog({thread,characters,close,remove,rename,showThoughts=true}) {
  const [title,setTitle] = useState(thread?.title || '')
  const [count,setCount] = useState(null)
  const [saving,setSaving] = useState(false)
  const [error,setError] = useState('')
  const hasWorldStats = typeof thread?.messageCount === 'number'
  useEffect(()=>{
    if (rename || !thread || hasWorldStats) return
    albumCount(thread.id).then(setCount,()=>setCount('?'))
  },[thread?.id,!!rename,hasWorldStats])
  if (!thread) return null
  const c=chatProfile(thread,characters)

  async function handleRename(e) {
    e.preventDefault()
    if (saving || !title.trim()) return
    setSaving(true); setError('')
    try {
      await rename(title.trim())
    } catch (err) {
      setError(err?.message || '重命名失败，请重试。')
      setSaving(false)
    }
  }

  async function handleRemove() {
    if (saving) return
    setSaving(true); setError('')
    try {
      await remove()
    } catch (err) {
      setError(err?.message || '删除失败，请重试。')
      setSaving(false)
    }
  }

  return <Dialog title={rename?'重命名对话':'删除对话？'} dirty={saving || (Boolean(rename) && title!==(thread.title || ''))} close={close}>
    <div className="thread-summary"><Portrait c={c}/><div><b>{thread.title || c.name}</b>
      <small>{thread.title && c.name+' · '}{new Date(thread.time).toLocaleString('zh-CN')}</small>
      <p>{preview(thread, { includeThoughts: showThoughts })}</p></div></div>
    {error && <p className="error" role="alert">{error}</p>}
    {rename ? <form onSubmit={handleRename}>
      <label>对话标题<input value={title} maxLength={36} placeholder={c.name} disabled={saving} onChange={e=>setTitle(e.target.value)}/></label>
      <div className="actions"><CancelButton disabled={saving} close={close}/><button className="primary" disabled={saving || !title.trim()}>{saving ? '保存中…' : '保存标题'}</button></div>
    </form> : <>
      <p className="tip">{hasWorldStats
        ? `将永久删除该世界的 ${thread.sceneCount || 1} 个场景、${thread.messageCount} 条消息及相关人物、记忆与相册图片，无法撤销。`
        : `将永久删除这段对话的 ${thread.messages.length} 条消息和 ${count ?? '…'} 张图片，无法撤销。`}</p>
      <div className="actions"><button type="button" className="secondary" disabled={saving} onClick={close}>取消</button><button type="button" className="delete" disabled={saving} onClick={handleRemove}>{saving ? '删除中…' : '确认删除'}</button></div>
    </>}
  </Dialog>
}

export function DeleteRoleDialog({ close, remove }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    if (saving) return
    setSaving(true); setError('')
    try {
      await remove()
    } catch (err) {
      setError(err?.message || '删除角色失败，请重试。')
      setSaving(false)
    }
  }
  return <Dialog title="删除角色模板？" dirty={saving} close={close}>
    <p className="tip">将永久删除这个自建角色模板。已创建的世界里已导入的人物和剧情不会受影响。</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      <button type="button" className="secondary" disabled={saving} onClick={close}>取消</button>
      <button type="button" className="delete" disabled={saving} onClick={confirm}>{saving ? '删除中…' : '确认删除'}</button>
    </div>
  </Dialog>
}

