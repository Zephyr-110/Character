import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ChevronDown, CircleHelp, CornerDownLeft, Pencil, Plus, SendHorizontal, Settings, Sparkles, Square } from 'lucide-react'
import { IconBtn, Portrait } from '../discover'
import { recipients, retarget } from '../interactions'
import { insertMention, mentionAt } from '../mentions'
import { triggerHaptic } from '../native-bridge.js'

// Keep scroll feedback local: reading earlier messages never re-renders the history.
// While streaming (`busy`), content growth alone never disengages auto-follow;
// scrolling upward immediately hands control back to the reader.
function useFollow(scroller, follow, threshold, busy) {
  const [away, setAway] = useState(false)
  const busyRef = useRef(busy)
  busyRef.current = busy

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    let lastTop = el.scrollTop
    const atEnd = () => el.scrollHeight - el.scrollTop - el.clientHeight < threshold
    const pinBottom = () => {
      el.scrollTop = el.scrollHeight
      lastTop = el.scrollTop
    }
    const sync = () => {
      const top = el.scrollTop
      if (atEnd()) {
        follow.current = true
        setAway(false)
        lastTop = top
        return
      }
      if (busyRef.current && follow.current && top >= lastTop - 2) {
        pinBottom()
        setAway(false)
        return
      }
      follow.current = false
      setAway(true)
      lastTop = top
    }
    const observer = new ResizeObserver(() => {
      // The keyboard, streaming line wraps, and multiline drafts can all shift heights.
      if (follow.current) {
        pinBottom()
        setAway(false)
      } else {
        setAway(!atEnd())
      }
    })
    observer.observe(el)
    observer.observe(el.firstElementChild)
    el.addEventListener('scroll', sync, { passive: true })
    return () => { observer.disconnect(); el.removeEventListener('scroll', sync) }
  }, [scroller, follow, threshold])
  return away
}

export function Composer({
  input, send, stream, replySlot, openTools, openFormatHelp, suggestions, c, selected, smart, live,
  busy, invalidGroup, settings, currentModel, drafts, threadId, clearTarget, hasModel, scroller,
  follow, immersive, savingPaused, restoredDraft, onRestoredDraftConsumed,
}) {
  const [draft, setDraft] = useState(() => drafts.get(threadId)?.text || '')
  const lastRestoredId = useRef(0)
  useLayoutEffect(() => {
    if (restoredDraft?.id && restoredDraft.id !== lastRestoredId.current) {
      lastRestoredId.current = restoredDraft.id
      setDraft(restoredDraft.text || '')
      onRestoredDraftConsumed?.(restoredDraft.id)
      input.current?.focus({ preventScroll: true })
    }
  }, [restoredDraft, input, onRestoredDraftConsumed])
  const [menu, setMenu] = useState(null)
  const caret = useRef(null)
  const activeOption = useRef(null)
  const members = c.members
  const plan = members && recipients(members, draft, selected, smart)
  const blocked = savingPaused || plan?.blocked
  const corrected = plan?.conflict && retarget(members, draft, selected)
  const showSuggestions = !immersive && !busy && !draft && !!suggestions?.length
  const away = useFollow(scroller, follow, showSuggestions ? 14 : 56, busy)
  const status = savingPaused ? '保存已暂停'
    : !members ? (!currentModel && draft ? '草稿已保留，连接后再发送' : 'AI 角色生成的内容为虚构')
    : live ? `${live.character.name} 正在回复 · ${live.index + 1}/${live.count}`
    : blocked ? '请确认发言人' : '发送：' + plan.label

  function jump() {
    triggerHaptic('tick')
    const el = scroller.current
    follow.current = true
    const smooth = !busy && !matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'instant' })
  }

  const setup = hasModel ? '选择聊天模型' : '连接聊天模型'
  useLayoutEffect(() => {
    if (draft || selected || smart) drafts.set(threadId, { text: draft, target: selected, smart })
    else drafts.delete(threadId)
  }, [draft, selected, smart, threadId, drafts])
  useLayoutEffect(() => {
    if (caret.current !== null) {
      input.current.setSelectionRange(caret.current, caret.current)
      caret.current = null
    }
    input.current.style.height = 'auto'
    input.current.style.height = `${input.current.scrollHeight}px`
  }, [draft, input])
  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block: 'nearest' })
  }, [menu])

  function write(text) {
    setDraft(text)
  }

  function submit(text) {
    if (blocked || !send(text)) return
    triggerHaptic('send')
    if (text === draft) write('')
    if (matchMedia('(pointer: fine)').matches) input.current.focus({ preventScroll: true })
  }

  function suggest(text) {
    // Suggestions never incur a request, even after connecting the first model.
    triggerHaptic('tick')
    write(text)
    input.current.focus({ preventScroll: true })
  }

  function pick(member) {
    const result = insertMention(draft, menu, member.name)
    caret.current = result.caret
    setMenu(null)
    write(result.text)
    input.current.focus({ preventScroll: true })
  }

  function onKey(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.shiftKey) return
    if (menu && ['ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Escape'].includes(e.key)) {
      e.preventDefault()
      if (e.key === 'Escape') return setMenu(null)
      if (e.key === 'Enter' || e.key === 'Tab') return pick(menu.matches[menu.index])
      const count = menu.matches.length
      setMenu({ ...menu, index: (menu.index + count + (e.key === 'ArrowUp' ? -1 : 1)) % count })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      submit(draft)
    }
  }

  return <>
    {/* Keep the choices after the dialogue without lifting keystrokes out of Composer. */}
    {away && !showSuggestions && <IconBtn className={busy ? 'jump-latest receiving' : 'jump-latest'} label="回到最新消息" onClick={jump}><ArrowDown size={18}/></IconBtn>}
    {replySlot && showSuggestions && createPortal(
      <div className="suggestions" role="group" aria-label={members ? '开局接话，点选填入输入框' : '快捷回复'}>
        <small><Sparkles size={14}/> 接话灵感 · 点选后可编辑</small>
        {suggestions.map(text => <button key={text} type="button" title={members ? '填入输入框，确认后再发送' : undefined}
          onClick={() => suggest(text)}><Pencil size={13}/>{text}</button>)}
      </div>, replySlot)}
    {plan?.blocked && !menu && <div className="recipient-alert" role="alert">
      {plan.missing ? '指定角色已离群，请重新选人。' : plan.unknown ? `群里没有「@${plan.unknown.slice(0, 30)}」，请修改或删除点名。` : <>
        <span>头像和文字点名不同，想让谁回复？</span>
        <button type="button" onClick={clearTarget}>保留 @{plan.mentions.map(m => m.name).join('、')}</button>
        {corrected && <button type="button" onClick={() => suggest(corrected)}>改为 @{plan.picked.name}</button>}
      </>}
    </div>}
    <form className="composer" onSubmit={e => { e.preventDefault(); if (!menu) submit(draft) }}>
      {menu && <div className="mention-list" id="mention-list" role="listbox" aria-label="本轮点名">
        {menu.matches.map((m, i) => <button key={m.id} type="button" role="option" tabIndex={-1} id={`mention-${i}`}
          ref={menu.index === i ? activeOption : null} aria-selected={menu.index === i}
          onMouseDown={e => e.preventDefault()} onClick={() => pick(m)}>
          <Portrait c={m}/><b>{m.name}</b><small>{m.subtitle}</small>{menu.index === i && <CornerDownLeft size={15}/>}
        </button>)}
      </div>}
      {openTools && <IconBtn label="聊天工具" className="open-tools" onClick={openTools} disabled={busy} aria-haspopup="dialog"><Plus size={21}/></IconBtn>}
      <textarea rows={1} aria-label="消息" maxLength={3000} ref={input} value={draft}
        aria-autocomplete={members ? 'list' : undefined} aria-controls={menu ? 'mention-list' : undefined}
        aria-activedescendant={menu ? `mention-${menu.index}` : undefined}
        onChange={e => {
          const { value, selectionStart, maxLength } = e.target
          write(value)
          setMenu(e.nativeEvent.isComposing ? null : mentionAt(members, value, selectionStart, maxLength))
        }}
        onCompositionEnd={e => {
          const { value, selectionStart, maxLength } = e.target
          setMenu(mentionAt(members, value, selectionStart, maxLength))
        }}
        onBlur={() => setMenu(null)} onSelect={e => {
          if (menu && (menu.end !== e.target.selectionStart || menu.end !== e.target.selectionEnd)) setMenu(null)
        }}
        disabled={!!invalidGroup} placeholder={away && showSuggestions ? '说点什么…' : members ? '发消息，@ 点名…' : `给${c.name}发消息…`} onKeyDown={onKey}/>
      {away && showSuggestions && <button type="button" className="inspire" aria-label="查看接话建议" onClick={jump}><Sparkles size={14}/>接话 {suggestions.length}</button>}
      {busy ? <IconBtn label="停止生成" className="send stop" onClick={() => { triggerHaptic('warning'); stream.current?.abort() }}><Square fill="currentColor" size={15}/></IconBtn> :
        menu ? <IconBtn className="send" label="插入角色名" onMouseDown={e => e.preventDefault()} onClick={() => pick(menu.matches[menu.index])}><CornerDownLeft size={19}/></IconBtn> :
        <button className="send" aria-label="发送" disabled={!draft.trim() || blocked} onMouseDown={e => e.preventDefault()}><SendHorizontal size={20}/></button>}
    </form>
    <div className="chat-foot">
      <div className="chat-foot-left">
        <button type="button" className={!currentModel ? 'connect' : ''} onClick={settings} title={currentModel?.name || setup + ' · 设置 API Key'}>
          {currentModel ? <Sparkles size={13}/> : <Settings size={14}/>}
          <span>{currentModel?.kind === 'relay' ? '中转 · ' : ''}{currentModel?.name || setup}</span><ChevronDown size={13}/>
        </button>
        {openFormatHelp && <button type="button" className="format-help-btn" aria-label="格式说明" title="动作与心声格式说明" aria-haspopup="dialog" onClick={openFormatHelp}>
          <CircleHelp size={14}/>
        </button>}
      </div>
      <span aria-live="polite">{status}</span>
    </div>
  </>
}
