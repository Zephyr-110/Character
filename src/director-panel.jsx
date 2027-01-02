import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, FileText, Paperclip, RefreshCw, SendHorizontal, ShieldAlert, Sparkles, Trash2, X } from 'lucide-react'
import { applyServerWorldOps, callWorldAgent, clearServerDirector } from './world-api'
import { AGENT_FILE_ACCEPT, prepareAgentFiles } from './agent-files.js'

const QUICK_PROMPTS = [
  '分析一下她刚才为什么会这样反应？',
  '把世界时间推进到第二天早上。',
  '给当前世界加一个合理的新人物，完善背景和关系。',
  '把上传的图片设成角色立绘或当前场景背景。',
]

function renderDirectorText(text = '') {
  const str = String(text || '')
  const parts = str.split(/(\*\*[^*\n]+?\*\*)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    return <React.Fragment key={i}>{part}</React.Fragment>
  })
}

function DirAttachments({ items, onRemove }) {
  if (!items?.length) return null
  return <div className="dir-att-list">
    {items.map((att, idx) => (
      <div key={`${att.ref || att.artId || att.name}-${idx}`} className={`dir-att-chip ${att.kind}`}>
        {att.kind === 'image' ? (
          <>
            <img src={att.url} alt={att.name || att.ref} loading="lazy" decoding="async"/>
            <span className="dir-att-ref">{att.ref || '图'}</span>
          </>
        ) : (
          <>
            <FileText size={13}/>
            <span className="dir-att-ref">{att.ref || '文档'}</span>
            <span className="dir-att-name">{att.name}</span>
          </>
        )}
        {onRemove && (
          <button type="button" className="dir-att-del" aria-label="移除附件" onClick={() => onRemove(idx)}>
            <X size={12}/>
          </button>
        )}
      </div>
    ))}
  </div>
}

export function DirectorPanel({
  world,
  scene,
  currentModel,
  openSettings,
  onWorldUpdated,
  onRegenerateLast,
  canRegenerate,
  disabled,
  hidden = false,
  onBusyChange,
}) {
  const [input, setInput] = useState('')
  const [discussOnly, setDiscussOnly] = useState(false)
  const [pendingAtts, setPendingAtts] = useState([])
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lastFeedback, setLastFeedback] = useState(null)
  const scroller = useRef(null)
  const fileRef = useRef(null)
  const ctlRef = useRef(null)

  const history = world?.directorMessages || []

  useEffect(() => () => ctlRef.current?.abort(), [])
  useEffect(() => {
    onBusyChange?.(busy)
    return () => { if (busy) onBusyChange?.(false) }
  }, [busy, onBusyChange])
  useEffect(() => {
    if (!hidden && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [history.length, lastFeedback, busy, hidden])

  async function addFiles(fileList) {
    if (!fileList?.length || uploading) return
    setUploading(true)
    setError('')
    try {
      const { added, errors } = await prepareAgentFiles(fileList, { history, pending: pendingAtts, maxPending: 4 })
      if (added.length) setPendingAtts(prev => [...prev, ...added])
      if (errors.length) setError(errors.join(' '))
    } finally {
      setUploading(false)
    }
  }

  async function send(text = input) {
    const trimmed = text.trim()
    if ((!trimmed && !pendingAtts.length) || busy || disabled || uploading) return
    if (!currentModel) { openSettings?.(); return }
    if (world.previewOnly) {
      setError('请先在主聊中发出第一条消息以创建世界存档，再使用世界 Agent。')
      return
    }
    const ctl = new AbortController()
    ctlRef.current = ctl
    const sendingAtts = pendingAtts
    setBusy(true); setError('')
    setInput('')
    setPendingAtts([])
    try {
      const res = await callWorldAgent(world.id, {
        message: trimmed,
        sceneId: scene?.id,
        provider: currentModel.id,
        attachments: sendingAtts,
        discussOnly,
      }, ctl.signal)
      onWorldUpdated(res.world)
      setLastFeedback({
        applied: res.applied || [],
        opError: res.opError || '',
        pendingConfirmOps: res.pendingConfirmOps || [],
        suggestRegenerate: Boolean(res.suggestRegenerate),
      })
    } catch (err) {
      if (!ctl.signal.aborted) {
        setError(err.message || '世界 Agent 连接失败，请重试。')
        setInput(trimmed)
        setPendingAtts(sendingAtts)
      }
    } finally {
      if (ctlRef.current === ctl) ctlRef.current = null
      setBusy(false)
    }
  }

  async function confirmPendingOp(index) {
    const op = lastFeedback?.pendingConfirmOps?.[index]
    if (!op || busy) return
    setBusy(true); setError('')
    try {
      const res = await applyServerWorldOps(world.id, [op], world.revision)
      onWorldUpdated(res.world)
      setLastFeedback(prev => prev ? {
        ...prev,
        applied: [...(prev.applied || []), ...(res.applied || [])],
        pendingConfirmOps: prev.pendingConfirmOps.filter((_, i) => i !== index),
      } : null)
    } catch (err) {
      setError(err.message || '确认执行失败。')
    } finally { setBusy(false) }
  }

  function dismissPendingOp(index) {
    setLastFeedback(prev => prev ? {
      ...prev,
      pendingConfirmOps: prev.pendingConfirmOps.filter((_, i) => i !== index),
    } : null)
  }

  async function clearHistory() {
    if (busy || !history.length || world.previewOnly) return
    if (!window.confirm('清空本世界的 Agent 旁聊记录？不会影响主剧情与已修改的世界设定。')) return
    setBusy(true); setError('')
    try {
      const updated = await clearServerDirector(world.id)
      onWorldUpdated(updated)
      setLastFeedback(null)
    } catch (err) {
      setError(err.message || '清空失败。')
    } finally { setBusy(false) }
  }

  return <div
    className="director-panel"
    hidden={hidden}
    onDragOver={e => e.preventDefault()}
    onDrop={e => {
      e.preventDefault()
      if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
    }}
  >
    <div className="director-head">
      <div className="director-badge"><Sparkles size={14}/>世界 Agent · 仅管理当前世界</div>
      {history.length > 0 && <button type="button" className="text-btn" disabled={busy} onClick={clearHistory} title="清空旁聊"><Trash2 size={14}/>清空</button>}
    </div>

    <div className="director-messages" ref={scroller}>
      {!history.length && <div className="director-empty">
        <p>你可以随时跳出剧情，和世界 Agent 讨论角色动机、调人设与关系、推进时间，或直接发图片给它更换角色立绘与场景背景。</p>
        <p className="tip">单纯讨论不会改动世界；明确要求调整会直接生效，破坏性操作会先向你确认。</p>
        <div className="director-chips">
          {QUICK_PROMPTS.map(q => <button key={q} type="button" onClick={() => setInput(q)}>{q}</button>)}
        </div>
      </div>}
      {history.map(m => <div key={m.id} className={`dir-msg ${m.role}`}>
        <span className="dir-role">{m.role === 'user' ? '你' : 'Agent'}</span>
        <div className="dir-bubble">
          {m.attachments?.length > 0 && <DirAttachments items={m.attachments}/>}
          {m.content && renderDirectorText(m.content)}
        </div>
      </div>)}

      {lastFeedback?.applied?.length > 0 && <div className="dir-applied" role="status">
        <strong><Check size={14}/>已生效调整</strong>
        <ul>{lastFeedback.applied.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </div>}

      {lastFeedback?.opError && <p className="error" role="alert"><AlertTriangle size={14}/> {lastFeedback.opError}</p>}

      {lastFeedback?.pendingConfirmOps?.length > 0 && <div className="dir-confirm-list">
        {lastFeedback.pendingConfirmOps.map((op, i) => <div key={i} className="dir-confirm-card">
          <strong><ShieldAlert size={14}/>需确认操作</strong>
          <p>{op.summary || op.op}</p>
          <div className="inline-actions">
            <button type="button" className="delete" disabled={busy} onClick={() => confirmPendingOp(i)}>确认执行</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => dismissPendingOp(i)}>放弃</button>
          </div>
        </div>)}
      </div>}

      {canRegenerate && (lastFeedback?.suggestRegenerate || lastFeedback?.applied?.length > 0) && (
        <button type="button" className="secondary dir-regen-btn" disabled={busy || disabled} onClick={onRegenerateLast}>
          <RefreshCw size={14}/>按新设定重生成上一条回复
        </button>
      )}
      {busy && <p className="running" role="status">世界 Agent 正在分析世界数据…</p>}
      {uploading && <p className="running" role="status">正在上传附件…</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>

    <div className="director-foot">
      <label className="dir-discuss-toggle">
        <input type="checkbox" checked={discussOnly} onChange={e => setDiscussOnly(e.target.checked)}/>
        仅讨论不改数据
      </label>
      <DirAttachments items={pendingAtts} onRemove={idx => setPendingAtts(prev => prev.filter((_, i) => i !== idx))}/>
      <form className="dir-compose" onSubmit={e => { e.preventDefault(); send() }}>
        <input
          ref={fileRef}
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
          className="secondary dir-attach-btn"
          disabled={busy || disabled || uploading}
          title="上传图片或文档"
          aria-label="上传图片或文档"
          onClick={() => fileRef.current?.click()}
        >
          <Paperclip size={15}/>
        </button>
        <textarea rows={2} maxLength={2000} value={input} disabled={busy || disabled}
          placeholder="问原因、调人设、发图换立绘/背景或推进时间…"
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
          }}/>
        <button type="submit" className="primary" disabled={busy || disabled || uploading || (!input.trim() && !pendingAtts.length)} aria-label="发送给 Agent">
          <SendHorizontal size={16}/>
        </button>
      </form>
    </div>
  </div>
}
