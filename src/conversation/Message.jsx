import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Ellipsis, FileCode2, Film, GitBranch, RotateCw, UserRound, Volume2, VolumeX, WandSparkles } from 'lucide-react'
import { IconBtn, Portrait } from '../discover'
import { narrator } from '../story'
import { copyMessageText, hasSemanticMarkers, speechMessageText, visibleMessageParts } from './message-format.js'
import { highlightSegments } from './conversation-utils.js'
import { splitMultiBubbles, stripControlBlock } from '../../epistemic.mjs'
import { triggerHaptic } from '../native-bridge.js'

export const Message = memo(function Message({
  index, text, user, c, speaker, voices, hit, interrupted, pending, fromStream = false,
  showThoughts = true, speechMode = 'dialogue',
  canRetry = false, onRetry, versionCount = 0, onRestore,
  canBranch = false, onArt, onBranch, busy = false,
}) {
  const [more, setMore] = useState(false)
  const row = useRef(null)
  const pressRef = useRef({ timer: 0, x: 0, y: 0 })

  const clearLongPress = () => {
    if (pressRef.current.timer) {
      clearTimeout(pressRef.current.timer)
      pressRef.current.timer = 0
    }
  }
  useEffect(() => clearLongPress, [])

  function onBubblePointerDown(e) {
    if (pending || e.pointerType === 'mouse' || !e.isPrimary) return
    clearLongPress()
    pressRef.current.x = e.clientX
    pressRef.current.y = e.clientY
    pressRef.current.timer = setTimeout(() => {
      pressRef.current.timer = 0
      if (window.getSelection?.()?.toString()) return
      triggerHaptic('menu')
      setMore(open => !open)
    }, 380)
  }

  function onBubblePointerMove(e) {
    if (!pressRef.current.timer) return
    if (Math.hypot(e.clientX - pressRef.current.x, e.clientY - pressRef.current.y) > 8) {
      clearLongPress()
    }
  }

  useEffect(() => {
    if (!more) return
    const outside = e => {
      if (!row.current?.contains(e.target) && !e.target.closest('dialog')) setMore(false)
    }
    document.addEventListener('click', outside)
    return () => document.removeEventListener('click', outside)
  }, [more])

  const cleanedText = useMemo(() => stripControlBlock(text || '', { streaming: !!pending }), [text, pending])
  const bubbleTexts = useMemo(() => {
    if (!cleanedText) return []
    const rawBubbles = splitMultiBubbles(cleanedText)
    return rawBubbles.length ? rawBubbles : [cleanedText]
  }, [cleanedText])

  const bubbleParts = useMemo(
    () => bubbleTexts.map(item => visibleMessageParts(item, { showThoughts, streaming: !!pending })),
    [bubbleTexts, showThoughts, pending],
  )
  const hasVisibleContent = useMemo(() => bubbleParts.some(p => p.length > 0), [bubbleParts])
  const hasMarkers = useMemo(() => !pending && hasSemanticMarkers(cleanedText), [cleanedText, pending])

  const renderBubbleBody = (parts, isLastBubble) => {
    if (pending) {
      return parts.map((segment, segIndex) => (
        <span key={`${segment.type}-${segIndex}`} className={`message-segment message-${segment.type}`}>
          {segment.text}
          {isLastBubble && segIndex === parts.length - 1 && <span className="stream-caret" aria-hidden="true">{'\u2060'}</span>}
        </span>
      ))
    }
    return highlightSegments(parts, hit).map((segment, segIndex) => (
      <span key={`${segment.type}-${segIndex}`} className={`message-segment message-${segment.type}`}>
        {segment.chunks.map((chunk, chunkIndex) =>
          chunk.mark ? <mark key={chunkIndex}>{chunk.text}</mark> : chunk.text)}
      </span>
    ))
  }

  const [copiedKind, setCopiedKind] = useState('')
  const [speaking, setSpeaking] = useState(false)
  const [notice, setNotice] = useState('')

  function warn(s) {
    setNotice(s)
    setTimeout(() => setNotice(''), 3000)
  }

  async function copy(format) {
    const output = copyMessageText(text, {
      format,
      includeThoughts: format === 'raw' ? true : showThoughts,
    })
    if (!output.trim()) {
      warn('当前没有可复制的文字。')
      return
    }
    try {
      await navigator.clipboard.writeText(output)
      triggerHaptic('success')
      setCopiedKind(format)
      setTimeout(() => setCopiedKind(cur => cur === format ? '' : cur), 1600)
    } catch {
      warn('复制失败，请选中文字复制。')
    }
  }

  function speak() {
    speechSynthesis.cancel()
    if (speaking) { setSpeaking(false); return }
    const spoken = speechMessageText(text, speechMode)
    if (!spoken) {
      warn(speechMode === 'dialogue' ? '这条消息没有可朗读的台词。'
        : speechMode === 'dialogue-action' ? '这条消息没有可朗读的台词或动作。'
        : '这条消息没有可朗读的文字。')
      return
    }
    const speech = new SpeechSynthesisUtterance(spoken)
    speech.lang = 'zh-CN'
    speech.onend = () => setSpeaking(false)
    speech.onerror = e => {
      setSpeaking(false)
      if (!['interrupted', 'canceled'].includes(e.error)) warn('当前设备没有可用的朗读语音。')
    }
    setSpeaking(true)
    speechSynthesis.speak(speech)
  }

  const narration = c?.id === narrator.id
  const className = [
    'message',
    user ? 'from-me' : '',
    pending ? 'pending' : '',
    fromStream ? 'from-stream' : '',
    narration ? 'narration' : '',
    more ? 'expanded' : '',
  ].filter(Boolean).join(' ')

  return <div ref={row} data-hit={hit ? true : undefined} className={className}
    onKeyDown={e => { if (more && e.key === 'Escape') { setMore(false); e.currentTarget.querySelector('.read-actions')?.focus() } }}
    style={voices?.[c?.id] ? { '--voice': voices[c.id] } : undefined}>
    {narration ? <span className="user-icon"><Film size={18}/></span> : user || !c ? <span className="user-icon"><UserRound size={20}/></span> : <Portrait c={c}/>}
    <div className="content">
      <div className={`speaker${speaker ? '' : ' novel-only'}`}>{user ? '我' : speaker || c?.name || '角色'}</div>
      {!pending && <IconBtn label="消息操作" className="read-actions" aria-expanded={more}
        onClick={() => { triggerHaptic('tick'); setMore(open => !open) }}><Ellipsis size={18}/></IconBtn>}
      {!hasVisibleContent ? (
        <div className="bubble" onPointerDown={onBubblePointerDown} onPointerMove={onBubblePointerMove} onPointerUp={clearLongPress} onPointerCancel={clearLongPress} onPointerLeave={clearLongPress}>
          {pending ? <div className="typing" aria-label="正在回复"><i/><i/><i/></div>
            : cleanedText ? <span className="message-thought-hidden">（心声已隐藏）</span> : null}
        </div>
      ) : bubbleParts.filter(p => p.length > 0).length <= 1 ? (
        <div className="bubble" onPointerDown={onBubblePointerDown} onPointerMove={onBubblePointerMove} onPointerUp={clearLongPress} onPointerCancel={clearLongPress} onPointerLeave={clearLongPress}>{renderBubbleBody(bubbleParts.find(p => p.length > 0) || [], true)}</div>
      ) : (
        <div className="bubble-stack" onPointerDown={onBubblePointerDown} onPointerMove={onBubblePointerMove} onPointerUp={clearLongPress} onPointerCancel={clearLongPress} onPointerLeave={clearLongPress}>
          {bubbleParts.filter(p => p.length > 0).map((parts, idx, arr) => (
            <div className="bubble" key={idx}>{renderBubbleBody(parts, idx === arr.length - 1)}</div>
          ))}
        </div>
      )}
      {interrupted && <span className="interrupted">生成已中断 · 已保留片段</span>}
      {more && !pending && <div className="message-buttons">
        <IconBtn label={copiedKind === 'plain' ? '已复制纯文本' : '复制纯文本'} className={copiedKind === 'plain' ? 'copied' : ''} onClick={() => copy('plain')}>
          {copiedKind === 'plain' ? <Check/> : <Copy/>}
        </IconBtn>
        {hasMarkers && <IconBtn label={copiedKind === 'raw' ? '已复制原格式' : '复制原格式'} className={copiedKind === 'raw' ? 'copied' : ''} onClick={() => copy('raw')}>
          {copiedKind === 'raw' ? <Check/> : <FileCode2/>}
        </IconBtn>}
        {!user && 'speechSynthesis' in window && <IconBtn label={speaking ? '停止朗读' : '朗读消息'} onClick={speak}>{speaking ? <VolumeX/> : <Volume2/>}</IconBtn>}
        {canRetry && onRetry && <IconBtn label={user ? '重新发送' : '重新生成'} onClick={onRetry}><RotateCw/></IconBtn>}
        {!busy && versionCount > 0 && onRestore && <button type="button" className="older-version" onClick={onRestore}>切换版本 · {versionCount + 1}</button>}
        {!busy && canBranch && onArt && <IconBtn label="绘制此刻" onClick={() => onArt(index)}><WandSparkles/></IconBtn>}
        {!busy && canBranch && onBranch && <IconBtn label="从此处分支" onClick={() => onBranch(index)}><GitBranch/></IconBtn>}
        {notice}
      </div>}
    </div>
  </div>
})
