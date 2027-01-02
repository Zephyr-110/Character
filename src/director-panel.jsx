import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, RefreshCw, SendHorizontal, ShieldAlert, Sparkles, Trash2 } from 'lucide-react'
import { applyServerWorldOps, callServerGod, clearServerDirector } from './world-api'

const QUICK_PROMPTS = [
  '分析一下她刚才为什么会这样反应？',
  '把世界时间推进到第二天早上。',
  '给当前世界加一个合理的新人物，完善背景和关系。',
  '调整角色说话风格，更日常松弛一点。',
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lastFeedback, setLastFeedback] = useState(null) // { applied, opError, pendingConfirmOps, suggestRegenerate }
  const scroller = useRef(null)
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

  async function send(text = input) {
    const trimmed = text.trim()
    if (!trimmed || busy || disabled) return
    if (!currentModel) { openSettings?.(); return }
    if (world.previewOnly) {
      setError('请先在主聊中发出第一条消息以创建世界存档，再使用上帝旁聊。')
      return
    }
    const ctl = new AbortController()
    ctlRef.current = ctl
    setBusy(true); setError('')
    setInput('')
    try {
      const res = await callServerGod(world.id, {
        message: trimmed,
        sceneId: scene?.id,
        provider: currentModel.id,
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
        setError(err.message || '上帝助手连接失败，请重试。')
        setInput(trimmed)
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
    if (!window.confirm('清空本世界的上帝旁聊记录？不会影响主剧情与已修改的世界设定。')) return
    setBusy(true); setError('')
    try {
      const updated = await clearServerDirector(world.id)
      onWorldUpdated(updated)
      setLastFeedback(null)
    } catch (err) {
      setError(err.message || '清空失败。')
    } finally { setBusy(false) }
  }

  return <div className="director-panel" hidden={hidden}>
    <div className="director-head">
      <div className="director-badge"><Sparkles size={14}/>仅管理当前世界 · 对普通角色不可见</div>
      {history.length > 0 && <button type="button" className="text-btn" disabled={busy} onClick={clearHistory} title="清空旁聊"><Trash2 size={14}/>清空</button>}
    </div>

    <div className="director-messages" ref={scroller}>
      {!history.length && <div className="director-empty">
        <p>你可以随时跳出剧情，和我讨论角色动机、调整人物性格/关系、推进时间，或安排下一幕事件。</p>
        <p className="tip">单纯讨论和假设不会修改世界；明确要求调整会直接生效，破坏性操作会先向你确认。</p>
        <div className="director-chips">
          {QUICK_PROMPTS.map(q => <button key={q} type="button" onClick={() => setInput(q)}>{q}</button>)}
        </div>
      </div>}
      {history.map(m => <div key={m.id} className={`dir-msg ${m.role}`}>
        <span className="dir-role">{m.role === 'user' ? '你' : '上帝助手'}</span>
        <div className="dir-bubble">{renderDirectorText(m.content)}</div>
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
      {busy && <p className="running" role="status">上帝助手正在分析世界数据…</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>

    <div className="director-foot">
      <label className="dir-discuss-toggle">
        <input type="checkbox" checked={discussOnly} onChange={e => setDiscussOnly(e.target.checked)}/>
        仅讨论不改数据
      </label>
      <form className="dir-compose" onSubmit={e => { e.preventDefault(); send() }}>
        <textarea rows={2} maxLength={2000} value={input} disabled={busy || disabled}
          placeholder="问原因、调人设、加人物、改时间或安排剧情…"
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}/>
        <button type="submit" className="primary" disabled={busy || disabled || !input.trim()} aria-label="发送给上帝助手">
          <SendHorizontal size={16}/>
        </button>
      </form>
    </div>
  </div>
}
