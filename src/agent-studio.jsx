import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, Check, ChevronDown, ChevronUp, Earth, FileText, Image as ImageIcon,
  MessagesSquare, Paperclip, SendHorizontal, Settings, Sparkles, Trash2, Upload, UserPlus, X,
} from 'lucide-react'
import { MenuBtn } from './discover'
import { SceneryLayer } from './scenery.jsx'
import { readingSettings } from './reading.js'
import { AGENT_FILE_ACCEPT, prepareAgentFiles } from './agent-files.js'
import {
  applyAgentProposal,
  callCreatorAgent,
  clearAgentHistory,
  dismissAgentProposal,
  fetchAgentHistory,
} from './world-api'

const STARTER_PROMPTS = [
  '我想做一个很有反差感的原创角色，先一起聊聊点子。',
  '帮我构思一个 3 人现代都市群聊世界，先给 2 个方向挑一挑。',
  '把刚传的图片分析一下，帮我设计成完整的角色卡。',
  '把我现有的角色和内置角色拉进一个新世界开局。',
]

const ACTION_META = {
  create_character: { label: '新建角色', icon: UserPlus, tone: 'mint' },
  update_character: { label: '更新角色', icon: UserPlus, tone: 'mint' },
  create_world: { label: '新建世界', icon: Earth, tone: 'lavender' },
  create_group: { label: '新建群聊', icon: MessagesSquare, tone: 'lavender' },
}

function renderProse(text = '') {
  const str = String(text || '')
  const parts = str.split(/(\*\*[^*\n]+?\*\*)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    return <React.Fragment key={i}>{part}</React.Fragment>
  })
}

function AttachmentStrip({ items, onRemove }) {
  if (!items?.length) return null
  return <div className="agent-att-strip">
    {items.map((att, idx) => (
      <div key={`${att.ref || att.artId || att.name}-${idx}`} className={`agent-att-chip ${att.kind}`}>
        {att.kind === 'image' ? (
          <>
            <img src={att.url} alt={att.name || att.ref} loading="lazy" decoding="async"/>
            <span className="agent-att-badge">{att.ref || '图'}</span>
            <span className="agent-att-name" title={att.name}>{att.name || '图片'}</span>
          </>
        ) : (
          <>
            <FileText size={15}/>
            <span className="agent-att-badge">{att.ref || '文档'}</span>
            <span className="agent-att-name" title={att.name}>{att.name}</span>
            {att.chars > 0 && <small>{att.chars}字</small>}
          </>
        )}
        {onRemove && (
          <button type="button" className="agent-att-del" aria-label={`移除${att.name || att.ref}`} onClick={() => onRemove(idx)}>
            <X size={13}/>
          </button>
        )}
      </div>
    ))}
  </div>
}

function ProposalCard({
  messageId,
  proposal,
  busy,
  applyingId,
  onApply,
  onDismiss,
  onOpenCharacter,
  onOpenWorld,
}) {
  const [expanded, setExpanded] = useState(false)
  const [saveChars, setSaveChars] = useState(() => proposal.data?.saveCharacters !== false)
  const meta = ACTION_META[proposal.action] || ACTION_META.create_world
  const Icon = meta.icon
  const d = proposal.data || {}
  const isChar = proposal.action === 'create_character' || proposal.action === 'update_character'
  const isWorld = proposal.action === 'create_world' || proposal.action === 'create_group'
  const isApplying = applyingId === proposal.id
  const pending = proposal.status === 'pending'
  const applied = proposal.status === 'applied'
  const dismissed = proposal.status === 'dismissed'

  const previewImg = isChar
    ? d.image
    : (d.scenes?.[0]?.wallpaperId ? `/api/art/${d.scenes[0].wallpaperId}/image` : d.wallpaperId ? `/api/art/${d.wallpaperId}/image` : '')
  const castList = isWorld && Array.isArray(d.characters) ? d.characters : []
  const hasNewInlineChars = isWorld && castList.some(c => c && typeof c === 'object' && !c.useExisting && c.persona)

  return <div className={`proposal-card tone-${meta.tone} status-${proposal.status}`}>
    <div className="proposal-head">
      <span className="proposal-kind"><Icon size={14}/>{meta.label}</span>
      <strong className="proposal-title">{d.name || proposal.summary}</strong>
      {applied && <span className="proposal-state ok"><Check size={13}/>已创建</span>}
      {dismissed && <span className="proposal-state muted">已忽略</span>}
    </div>

    <div className="proposal-body">
      {previewImg && (
        <div className={`proposal-thumb ${isWorld ? 'wide' : 'portrait'}`}>
          <img src={previewImg} alt={d.name || ''} loading="lazy" decoding="async"/>
          {isWorld && <span className="proposal-thumb-tag"><ImageIcon size={11}/>场景壁纸</span>}
        </div>
      )}
      <div className="proposal-meta">
        {isChar && d.subtitle && <p className="proposal-sub">{d.subtitle}</p>}
        {isWorld && d.genre && <p className="proposal-sub">{d.genre}{castList.length ? ` · ${castList.length} 位角色` : ''}</p>}
        {isChar && Array.isArray(d.tags) && d.tags.length > 0 && (
          <div className="proposal-tags">{d.tags.slice(0, 4).map(t => <span key={t}>{t}</span>)}</div>
        )}
        {isChar && d.persona && (
          <p className="proposal-excerpt">{expanded ? d.persona : `${d.persona.slice(0, 120)}${d.persona.length > 120 ? '…' : ''}`}</p>
        )}
        {isWorld && d.premise && (
          <p className="proposal-excerpt">{expanded ? d.premise : `${d.premise.slice(0, 140)}${d.premise.length > 140 ? '…' : ''}`}</p>
        )}
        {isWorld && castList.length > 0 && (
          <div className="proposal-cast">
            {castList.map((ch, i) => {
              const name = typeof ch === 'string' ? ch : ch?.name || ch?.useExisting || `角色${i + 1}`
              const img = typeof ch === 'object' ? ch?.image : ''
              return <span key={i} className="proposal-cast-chip">
                {img && <img src={img} alt="" loading="lazy" decoding="async"/>}
                {name}
              </span>
            })}
          </div>
        )}
        {expanded && isChar && d.greeting && (
          <div className="proposal-extra"><strong>开场白：</strong>{d.greeting}</div>
        )}
        {expanded && isWorld && d.scenes?.[0]?.description && (
          <div className="proposal-extra"><strong>首场设定（{d.scenes[0].title || '初始场景'}）：</strong>{d.scenes[0].description}</div>
        )}
        {expanded && isWorld && Array.isArray(d.relations) && d.relations.length > 0 && (
          <div className="proposal-extra">
            <strong>初始关系：</strong>
            {d.relations.map((r, i) => `${r.from}→${r.to}(${r.label || r.attitude || ''})`).join('；')}
          </div>
        )}
      </div>
    </div>

    <div className="proposal-foot">
      <button type="button" className="text-btn proposal-expand" onClick={() => setExpanded(v => !v)}>
        {expanded ? <><ChevronUp size={14}/>收起详情</> : <><ChevronDown size={14}/>展开详情</>}
      </button>

      {pending && hasNewInlineChars && (
        <label className="proposal-save-toggle">
          <input type="checkbox" checked={saveChars} onChange={e => setSaveChars(e.target.checked)}/>
          同时保存新角色到「我的角色」
        </label>
      )}

      <div className="proposal-actions">
        {pending && <>
          <button type="button" className="secondary" disabled={busy || Boolean(applyingId)} onClick={() => onDismiss(messageId, proposal.id)}>
            忽略
          </button>
          <button type="button" className="primary" disabled={busy || Boolean(applyingId)} onClick={() => onApply(messageId, proposal.id, saveChars)}>
            {isApplying ? '创建中…' : '确认创建'}
          </button>
        </>}
        {applied && proposal.result?.kind === 'character' && (
          <button type="button" className="primary" onClick={() => onOpenCharacter(proposal.result.id)}>
            立即聊天 <ArrowUpRight size={15}/>
          </button>
        )}
        {applied && proposal.result?.kind === 'world' && (
          <button type="button" className="primary" onClick={() => onOpenWorld(proposal.result.id)}>
            进入世界 <ArrowUpRight size={15}/>
          </button>
        )}
      </div>
    </div>
  </div>
}

export function AgentStudio({
  data,
  currentModel,
  characters,
  openChat,
  openWorld,
  go,
  modal,
  toggle,
  collapsed,
  onTemplateSaved,
  onWorldCreated,
}) {
  const [messages, setMessages] = useState([])
  const [loading, setLoading] = useState(true)
  const [input, setInput] = useState('')
  const [discussOnly, setDiscussOnly] = useState(false)
  const [pendingAtts, setPendingAtts] = useState([])
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [applyingId, setApplyingId] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState('')
  const scrollerRef = useRef(null)
  const fileInputRef = useRef(null)
  const ctlRef = useRef(null)

  const appearance = readingSettings(data.reading)
  const scene = appearance.scenery === 'plain' ? 'harbor' : appearance.scenery

  useEffect(() => {
    let active = true
    fetchAgentHistory()
      .then(res => { if (active) setMessages(res.messages || []) })
      .catch(err => { if (active) setError(err.message || '读取 Agent 记录失败。') })
      .finally(() => { if (active) setLoading(false) })
    return () => {
      active = false
      ctlRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight
    }
  }, [messages.length, busy])

  async function addFiles(fileList) {
    if (!fileList?.length || uploading) return
    setUploading(true)
    setError('')
    try {
      const { added, errors } = await prepareAgentFiles(fileList, { history: messages, pending: pendingAtts })
      if (added.length) setPendingAtts(prev => [...prev, ...added])
      if (errors.length) setError(errors.join(' '))
    } finally {
      setUploading(false)
    }
  }

  async function send(text = input) {
    const trimmed = text.trim()
    if ((!trimmed && !pendingAtts.length) || busy || uploading) return
    if (!currentModel) { modal?.({ kind: 'settings' }); return }

    const ctl = new AbortController()
    ctlRef.current = ctl
    const sendingAtts = pendingAtts
    setBusy(true)
    setError('')
    setInput('')
    setPendingAtts([])

    try {
      const res = await callCreatorAgent({
        message: trimmed,
        provider: currentModel.id,
        attachments: sendingAtts,
        discussOnly,
      }, ctl.signal)
      setMessages(res.messages || [])
    } catch (err) {
      if (!ctl.signal.aborted) {
        setError(err.message || 'Agent 连接失败，请重试。')
        setInput(trimmed)
        setPendingAtts(sendingAtts)
      }
    } finally {
      if (ctlRef.current === ctl) ctlRef.current = null
      setBusy(false)
    }
  }

  async function handleApply(messageId, proposalId, saveCharactersToLibrary) {
    if (busy || applyingId) return
    setApplyingId(proposalId)
    setError('')
    try {
      const res = await applyAgentProposal({ messageId, proposalId, saveCharactersToLibrary })
      if (res.template) onTemplateSaved?.(res.template)
      if (Array.isArray(res.templates)) {
        for (const tpl of res.templates) onTemplateSaved?.(tpl)
      }
      if (res.world) onWorldCreated?.(res.world)
      if (res.messages) setMessages(res.messages)
    } catch (err) {
      setError(err.message || '创建失败，请重试。')
    } finally {
      setApplyingId('')
    }
  }

  async function handleApplyAll(messageId, pendingProposals) {
    if (busy || applyingId || !pendingProposals.length) return
    setError('')
    for (const p of pendingProposals) {
      setApplyingId(p.id)
      try {
        const res = await applyAgentProposal({
          messageId,
          proposalId: p.id,
          saveCharactersToLibrary: p.data?.saveCharacters !== false,
        })
        if (res.template) onTemplateSaved?.(res.template)
        if (Array.isArray(res.templates)) {
          for (const tpl of res.templates) onTemplateSaved?.(tpl)
        }
        if (res.world) onWorldCreated?.(res.world)
        if (res.messages) setMessages(res.messages)
      } catch (err) {
        setError(err.message || `创建「${p.data?.name || p.summary}」失败。`)
        break
      }
    }
    setApplyingId('')
  }

  async function handleDismiss(messageId, proposalId) {
    if (busy || applyingId) return
    setError('')
    try {
      const res = await dismissAgentProposal({ messageId, proposalId })
      if (res.messages) setMessages(res.messages)
    } catch (err) {
      setError(err.message || '操作失败。')
    }
  }

  async function handleClear() {
    if (busy || !messages.length) return
    if (!window.confirm('清空总 Agent 创作对话？已创建的角色、世界和上传过的图片都会保留。')) return
    setError('')
    try {
      await clearAgentHistory()
      setMessages([])
    } catch (err) {
      setError(err.message || '清空失败。')
    }
  }

  function openCreatedCharacter(id) {
    const target = characters.find(c => c.id === id)
    if (target) openChat(target)
    else go('mine')
  }

  return <div
    className={`browse-shell agent-studio ${dragOver ? 'is-dragover' : ''}`}
    onDragOver={e => { e.preventDefault(); if (!dragOver) setDragOver(true) }}
    onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false) }}
    onDrop={e => {
      e.preventDefault()
      setDragOver(false)
      if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
    }}
  >
    <SceneryLayer scene={scene} active={appearance.motion} variant="browse"/>
    {dragOver && <div className="agent-drop-veil" aria-hidden="true">
      <Upload size={28}/><span>松手即可把图片或设定文档发给 Agent</span>
    </div>}

    <header className="chat-head agent-head">
      <MenuBtn {...{ toggle, collapsed }}/>
      <div className="agent-head-title">
        <span className="agent-avatar-badge"><Sparkles size={18}/></span>
        <div>
          <b>Agent 创作台</b>
          <small>构思并一键创建角色、世界与群聊 · 支持传图与设定稿</small>
        </div>
      </div>
      <div className="agent-head-actions">
        <button type="button" className="clock-pill" onClick={() => modal?.({ kind: 'settings' })} title="切换聊天模型">
          <Settings size={14}/><span>{currentModel ? currentModel.name : '未选模型'}</span>
        </button>
        {messages.length > 0 && (
          <button type="button" className="text-btn" disabled={busy} onClick={handleClear} title="清空创作记录">
            <Trash2 size={15}/><span>清空</span>
          </button>
        )}
      </div>
    </header>

    <div className="agent-messages" ref={scrollerRef}>
      <div className="agent-wrap">
        {loading ? (
          <div className="agent-empty"><p className="tip">正在载入创作记录…</p></div>
        ) : !messages.length ? (
          <div className="agent-empty">
            <div className="agent-empty-icon"><Sparkles size={26}/></div>
            <h2>和 Agent 一起设计你的角色与世界</h2>
            <p>先自由聊设定、反差感、人物关系或开场契机，聊满意再拍板生成。没有生图 Key 时，直接把图片拖进来或粘贴发给 Agent，造人/建世界时就能直接绑定成立绘和背景。</p>
            <div className="agent-starters">
              {STARTER_PROMPTS.map(q => (
                <button key={q} type="button" onClick={() => setInput(q)}>{q}</button>
              ))}
            </div>
          </div>
        ) : (
          messages.map(m => {
            const pendingProposals = (m.proposals || []).filter(p => p.status === 'pending')
            return <div key={m.id} className={`agent-msg ${m.role}`}>
              <div className="agent-msg-role">{m.role === 'user' ? (data.nickname || '我') : 'Agent'}</div>
              <div className="agent-msg-card">
                {m.attachments?.length > 0 && <AttachmentStrip items={m.attachments}/>}
                {m.content && <div className="agent-msg-text">{renderProse(m.content)}</div>}
              </div>
              {m.proposals?.length > 0 && (
                <div className="agent-proposals">
                  {pendingProposals.length > 1 && (
                    <div className="agent-batch-bar">
                      <span>共 {pendingProposals.length} 项待确认方案</span>
                      <button type="button" className="primary" disabled={busy || Boolean(applyingId)}
                        onClick={() => handleApplyAll(m.id, pendingProposals)}>
                        全部确认创建
                      </button>
                    </div>
                  )}
                  {m.proposals.map(p => (
                    <ProposalCard
                      key={p.id}
                      messageId={m.id}
                      proposal={p}
                      busy={busy}
                      applyingId={applyingId}
                      onApply={handleApply}
                      onDismiss={handleDismiss}
                      onOpenCharacter={openCreatedCharacter}
                      onOpenWorld={openWorld}
                    />
                  ))}
                </div>
              )}
            </div>
          })
        )}

        {busy && <p className="running" role="status">Agent 正在整理构思与方案…</p>}
        {uploading && <p className="running" role="status">正在处理并上传文件…</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
      </div>
    </div>

    <div className="compose-wrap agent-compose-wrap">
      <div className="agent-compose-bar">
        <label className="dir-discuss-toggle">
          <input type="checkbox" checked={discussOnly} onChange={e => setDiscussOnly(e.target.checked)}/>
          仅讨论不出创建卡
        </label>
        <span className="agent-file-hint">支持 PNG/JPG/WebP 立绘背景图（可粘贴/拖拽）与 TXT/MD/JSON 设定稿</span>
      </div>
      <AttachmentStrip items={pendingAtts} onRemove={idx => setPendingAtts(prev => prev.filter((_, i) => i !== idx))}/>
      <form className="composer agent-composer" onSubmit={e => { e.preventDefault(); send() }}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={AGENT_FILE_ACCEPT}
          style={{ display: 'none' }}
          onChange={e => {
            const files = e.target.files
            if (files?.length) addFiles(files)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          className="icon-btn agent-attach-btn"
          disabled={busy || uploading}
          title="上传图片或设定文档"
          aria-label="上传图片或设定文档"
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={19}/>
        </button>
        <textarea
          rows={2}
          maxLength={4000}
          value={input}
          disabled={busy}
          placeholder="先聊设定点子，或拖入立绘/背景图直接说「用图1帮我造个角色」…"
          onChange={e => setInput(e.target.value)}
          onPaste={e => {
            const files = [...(e.clipboardData?.files || [])]
            if (files.length) {
              e.preventDefault()
              addFiles(files)
            }
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button
          type="submit"
          className="send"
          disabled={busy || uploading || (!input.trim() && !pendingAtts.length)}
          aria-label="发送给 Agent"
        >
          <SendHorizontal size={18}/>
        </button>
      </form>
    </div>
  </div>
}
