import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from './dialogs'
import { useDrawer } from './drawer'
import { recipients, retarget, withAnswer, previousAnswer, messageHits } from './interactions'
import { Appearance } from './appearance'
import { readingSettings, readingStyle, samplePortrait, visibleScenery } from './reading.js'
import { SceneryLayer } from './scenery.jsx'
import { ArrowDown, ArrowUp, ArrowLeft, Ellipsis, Palette, Plus, ChevronDown, CornerDownLeft, Copy, Check, MessageCirclePlus, PanelRight, Pencil, RotateCw, Brain, Images, WandSparkles, GitBranch, BookOpen, Play, Scan, Film, Settings,
  SendHorizontal, Square, Trash2, UserRound, Volume2, VolumeX, X, Sparkles } from 'lucide-react'
import { Portrait, HeartBtn, IconBtn, ScenarioCard } from './discover'
import { openingReplies, scenarioForRole } from './scenarios'
import { requestChat, pictures, updateAlbum } from './storage'
import { mentionAt, insertMention } from './mentions'
import { ArtStudio, Journal } from './studio'
import { narrator, storyOf, direct, recall, narrate, compress, compressionRange, generate, changeOfScene, scenePrompt } from './story'
import { parseMessage, plainMessageText, speechMessageText } from './message-format.js'

function highlight(text, query, prefix='hit') {
  if (!query) return text
  const parts = [], lower = text.toLowerCase()
  let start = 0, count = 0
  for (let i=lower.indexOf(query);i!==-1;i=lower.indexOf(query,start)) {
    parts.push(text.slice(start,i), <mark key={`${prefix}-${count++}`}>{text.slice(i,i+query.length)}</mark>)
    start = i+query.length
  }
  return [...parts,text.slice(start)]
}

function renderMessage(text, hit) {
  return parseMessage(text).map((part, index) => {
    const content = highlight(part.text, hit, `part-${index}`)
    return <span key={`${part.type}-${index}`} className={`message-segment message-${part.type}`}>{content}</span>
  })
}

function Message({ text, user, c, onRetry, pending, speaker, actions, voices, hit, interrupted }) {
  const [more, setMore] = useState(false)
  const row = useRef(null)
  useEffect(()=>{
    if (!more) return
    const outside = e => {
      if (!row.current?.contains(e.target) && !e.target.closest('dialog')) setMore(false)
    }
    document.addEventListener('click',outside)
    return ()=>document.removeEventListener('click',outside)
  },[more])
  const content = useMemo(() => text ? renderMessage(text, hit) : null, [text,hit])
  const readable = useMemo(() => plainMessageText(text), [text])
  const [copied, setCopied] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [notice, setNotice] = useState('')
  async function copy() {
    try { await navigator.clipboard.writeText(readable); setCopied(true); setTimeout(() => setCopied(false), 1600) }
    catch { warn('复制失败，请选中文字复制。') }
  }
  function warn(s) { setNotice(s); setTimeout(() => setNotice(''), 3000) }
  function speak() {
    speechSynthesis.cancel()
    if (speaking) { setSpeaking(false); return }
    const spoken = speechMessageText(text)
    if (!spoken) { warn('这条消息没有可朗读的台词。'); return }
    const speech = new SpeechSynthesisUtterance(spoken)
    speech.lang = 'zh-CN'
    speech.onend = () => setSpeaking(false)
    speech.onerror = e => {
      setSpeaking(false)
      if (!['interrupted','canceled'].includes(e.error)) warn('当前设备没有可用的朗读语音。')
    }
    setSpeaking(true)
    speechSynthesis.speak(speech)
  }
  const narration = c?.id === narrator.id
  return <div ref={row} data-hit={hit ? true : undefined} className={`message ${user ? 'from-me' : ''}${pending ? ' pending' : ''}${narration ? ' narration' : ''}${more ? ' expanded' : ''}`}
    onKeyDown={e=>{if (more && e.key==='Escape') {setMore(false); e.currentTarget.querySelector('.read-actions')?.focus()}}}
    style={voices?.[c?.id] ? { '--voice':voices[c.id] } : undefined}>
    {narration ? <span className="user-icon"><Film size={18}/></span> : user || !c ? <span className="user-icon"><UserRound size={20}/></span> : <Portrait c={c}/>}
    <div className="content">
      <div className={`speaker${speaker ? '' : ' novel-only'}`}>{user ? '我' : speaker || c?.name || '角色'}</div>
      {!pending && <IconBtn label="消息操作" className="read-actions" aria-expanded={more}
        onClick={() => setMore(open => !open)}><Ellipsis size={18}/></IconBtn>}
      <div className="bubble">{content ||
        <div className="typing" aria-label="正在回复"><i/><i/><i/></div>}</div>
      {interrupted && <span className="interrupted">生成已中断 · 已保留片段</span>}
      {more && !pending && <div className="message-buttons">
        <IconBtn label={copied ? '已复制' : '复制消息'} className={copied ? 'copied' : ''} onClick={copy}>{copied ? <Check/> : <Copy/>}</IconBtn>
        {!user && 'speechSynthesis' in window && <IconBtn label={speaking ? '停止朗读' : '朗读消息'} onClick={speak}>{speaking ? <VolumeX/> : <Volume2/>}</IconBtn>}
        {onRetry && <IconBtn label={user ? '重新发送' : '重新生成'} onClick={onRetry}><RotateCw/></IconBtn>}
        {actions}
        {notice}
      </div>}
    </div>
  </div>
}

function speakerFor(c, id) {
  return id === narrator.id ? narrator : c.members?.find(m => m.id === id)
}

// Stream updates change the pending bubble, not the saved conversation.
const MessageHistory = memo(function MessageHistory({ messages, c, art, busy, show, branch, onRetry, scrollToEnd, replacing, voices, hitIndex, searchQuery, restore }) {
  const illustrations = useMemo(() => {
    const byMessage = new Map()
    for (const pic of art) {
      if (!byMessage.has(pic.at)) byMessage.set(pic.at, [])
      byMessage.get(pic.at).push(pic)
    }
    return byMessage
  }, [art])
  const displayed = replacing ? messages.slice(0, -1) : messages
  return displayed.map((m, i) => <React.Fragment key={i}>
    <Message hit={i===hitIndex && searchQuery} interrupted={m.interrupted} text={m.content} user={m.role === 'user'} c={m.author ? speakerFor(c,m.author) : c} speaker={m.speaker} voices={voices}
      actions={!busy && <>
        {i===messages.length-1 && !!m.versions?.length && <button className="older-version" onClick={restore}>切换版本 · {m.versions.length+1}</button>}
        {branch && <>
          <IconBtn label="绘制此刻" onClick={() => show({kind:'art',at:i})}><WandSparkles/></IconBtn>
          <IconBtn label="从此处分支" onClick={() => branch(i)}><GitBranch/></IconBtn>
        </>}
      </>}
      onRetry={i === messages.length-1 ? onRetry : null}/>
    {illustrations.get(i)?.map(pic => <button key={pic.id} className="still" onClick={() => show({kind:'art',at:i,initial:'album',focus:pic})}>
      <img src={pic.image} alt="打开剧情插图" loading="lazy" onLoad={scrollToEnd}/>
    </button>)}
  </React.Fragment>)
})

// Keep scroll feedback local: reading earlier messages never re-renders the history.
function useFollow(scroller, follow, threshold) {
  const [away, setAway] = useState(false)
  useLayoutEffect(() => {
    const el = scroller.current
    const atEnd = () => el.scrollHeight - el.scrollTop - el.clientHeight < threshold
    const sync = () => {
      follow.current = atEnd()
      setAway(!follow.current)
    }
    const observer = new ResizeObserver(() => {
      // The keyboard and a multiline draft can both shrink the viewport.
      if (follow.current) el.scrollTop = el.scrollHeight
      setAway(!atEnd())
    })
    observer.observe(el)
    observer.observe(el.firstElementChild)
    el.addEventListener('scroll', sync, { passive:true })
    return () => { observer.disconnect(); el.removeEventListener('scroll', sync) }
  }, [scroller, follow, threshold])
  return away
}

function Composer({ input, send, stream, replySlot, openTools, suggestions, c, selected, smart, live, busy, invalidGroup, settings, currentModel, drafts, threadId, clearTarget, hasModel, scroller, follow, immersive, savingPaused }) {
  const [draft, setDraft] = useState(() => drafts.get(threadId)?.text || '')
  const [menu, setMenu] = useState(null)
  const caret = useRef(null)
  const activeOption = useRef(null)
  const members = c.members
  const plan = members && recipients(members,draft,selected,smart)
  const blocked = savingPaused || plan?.blocked
  const corrected = plan?.conflict && retarget(members,draft,selected)
  const showSuggestions = !immersive && !busy && !draft && !!suggestions?.length
  const away = useFollow(scroller,follow,showSuggestions ? 14 : 56)
  const status = savingPaused ? '保存已暂停'
    : !members ? (!currentModel && draft ? '草稿已保留，连接后再发送' : 'AI 角色生成的内容为虚构')
    : live ? `${live.character.name} 正在回复 · ${live.index+1}/${live.count}`
    : blocked ? '请确认发言人' : '发送：'+plan.label
  function jump() {
    const el=scroller.current
    const smooth=!busy && !matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({top:el.scrollHeight,behavior:smooth?'smooth':'instant'})
  }
  const setup = hasModel ? '选择聊天模型' : '连接聊天模型'
  useLayoutEffect(()=>{
    if (draft || selected || smart) drafts.set(threadId,{text:draft,target:selected,smart})
    else drafts.delete(threadId)
  },[draft,selected,smart,threadId,drafts])
  useLayoutEffect(() => {
    if (caret.current !== null) {
      input.current.setSelectionRange(caret.current, caret.current)
      caret.current = null
    }
    input.current.style.height = 'auto'
    input.current.style.height = `${input.current.scrollHeight}px`
  }, [draft, input])
  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block:'nearest' })
  }, [menu])
  function write(text) {
    setDraft(text)
  }
  function submit(text) {
    if (blocked || !send(text)) return
    if (text === draft) write('')
    if (matchMedia('(pointer: fine)').matches) input.current.focus({ preventScroll:true })
  }
  function suggest(text) {
    // Suggestions never incur a request, even after connecting the first model.
    write(text)
    input.current.focus({ preventScroll:true })
  }
  function pick(member) {
    const result = insertMention(draft, menu, member.name)
    caret.current = result.caret
    setMenu(null)
    write(result.text)
    input.current.focus({preventScroll:true})
  }
  function onKey(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.shiftKey) return
    if (menu && ['ArrowUp','ArrowDown','Tab','Enter','Escape'].includes(e.key)) {
      e.preventDefault()
      if (e.key === 'Escape') return setMenu(null)
      if (e.key === 'Enter' || e.key === 'Tab') return pick(menu.matches[menu.index])
      const count = menu.matches.length
      setMenu({ ...menu, index:(menu.index + count + (e.key === 'ArrowUp' ? -1 : 1)) % count })
    } else if (e.key === 'Enter') {
      e.preventDefault(); submit(draft)
    }
  }
  return <>
    {/* Keep the choices after the dialogue without lifting keystrokes out of Composer. */}
    {away && !showSuggestions && <IconBtn className={busy?'jump-latest receiving':'jump-latest'} label="回到最新消息" onClick={jump}><ArrowDown size={18}/></IconBtn>}
    {replySlot && showSuggestions && createPortal(
      <div className="suggestions" role="group" aria-label={members ? '开局接话，点选填入输入框' : '快捷回复'}>
        <small><Sparkles size={14}/> 接话灵感 · 点选后可编辑</small>
        {suggestions.map(text => <button key={text} title={members ? '填入输入框，确认后再发送' : undefined}
          onClick={() => suggest(text)}><Pencil size={13}/>{text}</button>)}
      </div>, replySlot)}
    {plan?.blocked && !menu && <div className="recipient-alert" role="alert">
      {plan.missing ? '指定角色已离群，请重新选人。' : plan.unknown ? `群里没有「@${plan.unknown.slice(0,30)}」，请修改或删除点名。` : <>
        <span>头像和文字点名不同，想让谁回复？</span>
        <button onClick={clearTarget}>保留 @{plan.mentions.map(m=>m.name).join('、')}</button>
        {corrected && <button onClick={()=>suggest(corrected)}>改为 @{plan.picked.name}</button>}
      </>}
    </div>}
    <form className="composer" onSubmit={e => { e.preventDefault(); if (!menu) submit(draft) }}>
      {menu && <div className="mention-list" id="mention-list" role="listbox" aria-label="本轮点名">
        {menu.matches.map((m,i) => <button key={m.id} type="button" role="option" tabIndex={-1} id={`mention-${i}`}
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
          const {value, selectionStart, maxLength} = e.target
          write(value)
          setMenu(e.nativeEvent.isComposing ? null : mentionAt(members, value, selectionStart, maxLength))
        }}
        onCompositionEnd={e => {
          const {value, selectionStart, maxLength} = e.target
          setMenu(mentionAt(members, value, selectionStart, maxLength))
        }}
        onBlur={() => setMenu(null)} onSelect={e => {
          if (menu && (menu.end !== e.target.selectionStart || menu.end !== e.target.selectionEnd)) setMenu(null)
        }}
        disabled={!!invalidGroup} placeholder={away && showSuggestions ? '说点什么…' : members ? '发消息，@ 点名…' : `给${c.name}发消息…`} onKeyDown={onKey}/>
      {away && showSuggestions && <button type="button" className="inspire" aria-label="查看接话建议" onClick={jump}><Sparkles size={14}/>接话 {suggestions.length}</button>}
      {busy ? <IconBtn label="停止生成" className="send stop" onClick={() => stream.current?.abort()}><Square fill="currentColor" size={15}/></IconBtn> :
        menu ? <IconBtn className="send" label="插入角色名" onMouseDown={e => e.preventDefault()} onClick={() => pick(menu.matches[menu.index])}><CornerDownLeft size={19}/></IconBtn> :
        <button className="send" aria-label="发送" disabled={!draft.trim() || blocked} onMouseDown={e => e.preventDefault()}><SendHorizontal size={20}/></button>}
    </form>
    <div className="chat-foot"><button className={!currentModel?'connect':''} onClick={settings} title={currentModel?.name || setup+' · 设置 API Key'}>
      {currentModel ? <Sparkles size={13}/> : <Settings size={14}/>}
      <span>{currentModel?.kind === 'relay' ? '中转 · ' : ''}{currentModel?.name || setup}</span><ChevronDown size={13}/>
    </button>
      <span aria-live="polite">{status}</span></div>
  </>
}

export function Conversation({ thread, c, data, currentModel, update, favorite, modal, back, newChat, branch, models, drafts, startScenario, saveReading, previewOnly, searchQuery, clearSearch, savingPaused, world }) {
  const reading = readingSettings(data.reading)
  const [colors, setColors] = useState({})
  // Read only portraits already displayed by the page; no new image requests.
  const portraitLoaded = useCallback((id, image) => {
    const accent = samplePortrait(image)
    setColors(old => old[id] === accent ? old : { ...old, [id]:accent })
  }, [])
  const portraitColor = colors[c.members ? c.members[0]?.id : c.id]
  const voices = c.members && reading.theme === 'avatar' ? colors : undefined
  const style = readingStyle(reading, portraitColor)
  const [live, setLive] = useState(null)
  const [replySlot, setReplySlot] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState(false)
  const [target, setTarget] = useState(drafts.get(thread.id)?.target || '')
  const drawer = useDrawer(info,'(max-width:1080px)',()=>setInfo(false))
  const [studio,show] = useState(null)
  const [art,setArt] = useState([])
  const [immersive,immerse] = useState(false)
  const [notice,warn] = useState('')
  const [smart,smartMode] = useState(!!drafts.get(thread.id)?.smart)
  const [progress,step] = useState('')
  useEffect(()=>{
    if (world) return
    let cancelled=false
    pictures('thread',thread.id).then(rows => {
      if (!cancelled && rows.length) setArt(rows.sort((a,b) => a.time-b.time))
    }).catch(() => { if (!cancelled) warn('无法打开相册。') })
    return ()=>{cancelled=true}
  },[thread.id])
  function onArtChange(picture, removed) {
    if (previewOnly && !removed) update(null)
    setArt(rows => updateAlbum(rows, picture, removed))
  }
  const wallpaper = useMemo(() => {
    if (!thread.wallpaper) return
    const pic = art.find(p => p.id === thread.wallpaper)
    return pic && { '--wall':`url(${pic.image})` }
  }, [art, thread.wallpaper])
  // Leave the underlying journal / art draft mounted while choosing a model.
  const settings=()=>modal({kind:'settings'})
  const studioProps={data,c,thread,update,models,settings,close:()=>show(null)}
  const stream = useRef(null)
  useEffect(()=>{ if (savingPaused) stream.current?.abort() },[savingPaused])
  const scroller = useRef(null)
  const follow = useRef(!searchQuery && !thread.messages.at(-1)?.opening)
  const input = useRef(null)
  const readingAnchor = useRef(null)
  function applyReading(next) {
    // Keep the first visible passage in view when reflowing an older chapter.
    const el = scroller.current
    if (!follow.current && el.scrollTop > 0) {
      const top = el.getBoundingClientRect().top
      const node = Array.from(el.firstElementChild.children).find(n => n.getBoundingClientRect().bottom > top)
      if (node) {
        const rect = node.getBoundingClientRect()
        readingAnchor.current = { node, fraction:(top-rect.top)/Math.max(1,rect.height) }
      }
    }
    show(null)
    saveReading(next)
  }
  useLayoutEffect(() => {
    const anchor = readingAnchor.current
    readingAnchor.current = null
    if (!anchor?.node.isConnected) return
    const el = scroller.current, rect = anchor.node.getBoundingClientRect()
    el.scrollTop += rect.top - el.getBoundingClientRect().top + anchor.fraction*rect.height
  }, [data.reading])
  const scrollToEnd = useCallback(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [])
  const { messages, group } = thread
  const members = c.members || []
  const member = id => speakerFor(c, id)
  const editGroup = () => { setInfo(false); modal({kind:'group',id:thread.id,group}) }
  const invalidGroup = group && (members.length < 2 || new Set(members.map(m => m.name)).size !== members.length)
  const selected = target
  const continuation = recipients(members,'',selected,smart)
  const retryPlan = useRef(null)
  const hits = useMemo(()=>messageHits(messages,searchQuery),[messages,searchQuery])
  const [cursor,seek] = useState(0)
  const hitIndex = hits[cursor]
  useLayoutEffect(()=>{
    if (hitIndex===undefined) return
    follow.current=false
    const el=scroller.current, match=el.querySelector('[data-hit] mark') || el.querySelector('[data-hit] .bubble')
    if (!match) return
    el.scrollTop += match.getBoundingClientRect().top - el.getBoundingClientRect().top - Math.max(12,(el.clientHeight-match.offsetHeight)/2)
  },[hitIndex,searchQuery,art])
  const groupKey = JSON.stringify(group)
  useEffect(() => { retryPlan.current = null; setError('') },[groupKey])
  useEffect(() => {
    if (world && messages.at(-1)?.scene) { retryPlan.current=null; setError(''); warn('') }
  },[messages])
  const busy = live !== null || !!progress
  const first = messages.length === 1
  const script = !world && !group && scenarioForRole(c.id)
  const last = messages.at(-1)
  const resume = last?.interrupted && last.author!==narrator.id && (!group || (member(last.author) && (!selected || selected===last.author)))
  const suggestions = resume ? [(group ? `@${member(last.author).name} ` : '')+'请接着刚才的话说。']
    : group ? openingReplies(thread)?.filter(text =>
    !selected || !text.startsWith('@') || text.startsWith(`@${member(selected)?.name} `)) : world?.suggestions || (first && c.suggestions)

  useEffect(() => () => {
    stream.current?.abort()
    stream.current = null
    window.speechSynthesis?.cancel()
  }, [])
  useLayoutEffect(() => {
    // A fresh script starts with several lines. Let readers see the setup first.
    if (messages.at(-1)?.opening && !live && !progress && !error) return
    scrollToEnd()
  }, [live, messages, error, progress, art, scrollToEnd])

  function send(text, retry = false) {
    if (savingPaused || stream.current || invalidGroup || (!retry && !text.trim())) return
    if (!currentModel) { modal({ kind: 'settings' }); return }
    const replace = retry && last?.role === 'assistant'
    const next = retry ? (replace ? messages.slice(0,-1) : messages) :
      [...messages, {role:'user',content:text.trim(), ...(group && selected ? { target:selected } : {})}]
    const plan = group && !replace ? recipients(members, next.at(-1).content,
      retry ? last.target : selected, retry ? last.smart : smart) : null
    if (plan?.blocked) { warn('原来的发言人已变化，请重新点名发送。'); return }
    const queue = !group ? [c] : replace ? [member(last.author)].filter(Boolean) : plan.queue
    if (!queue.length) return
    if (!retry) {
      if (plan?.choose) next.at(-1).smart=true
      update(next)
    }
    run(next, queue, replace, plan?.choose)
    return true
  }

  async function run(history, queue, replacing = false, choose=false) {
    if (savingPaused || stream.current || invalidGroup) return
    if (!currentModel) { modal({kind:'settings'}); return }
    const ctl = new AbortController()
    stream.current = ctl
    if (searchQuery) clearSearch()
    follow.current = true
    setError('');warn('');step('准备剧情…')
    let next = history, index = 0, answer = '', frame = null
    let story=storyOf(thread)
    const automatic=history===messages && !replacing
    function append(interrupted=false) {
      const speaker = queue[index]
      const attribution = group || speaker===narrator ? {author:speaker.id, speaker:speaker.name} : {}
      next = [...next,withAnswer(replacing ? messages.at(-1) : null,answer,attribution,interrupted)]
      answer = ''
      update(next)
    }
    // The unmount cleanup also aborts. Flush synchronously while the old thread
    // is still identifiable. Never replace a complete answer with a partial one.
    function keepFragment() {
      if (answer.trim() && !replacing && index<queue.length) { append(true); index++ }
    }
    ctl.signal.addEventListener('abort',keepFragment,{once:true})
    try {
      const range=compressionRange(story,history,data)
      if(range && !replacing) {
        step('正在压缩记忆…')
        try {
          story=await compress(story,range,history,c,data,ctl.signal)
          ctl.signal.throwIfAborted()
          update(null,{story})
        } catch(e) {
          if(ctl.signal.aborted)throw e
          warn('压缩失败，原文仍保留。'+e.message)
        }
      }
      const context=await recall(story,history,data,ctl.signal,warn)
      const shared=[group?.scene,context].filter(Boolean).join('\n')
      if(choose) {
        step('正在选择发言者…')
        queue=await direct(c,history,shared,data,ctl.signal)
        choose=false
      }
      step('')
      for (;index < queue.length;index++) {
        const character = queue[index]
        answer = ''
        const paint = () => {
          frame = null
          if (stream.current === ctl) setLive({ character, text:answer, replacing, index, count:queue.length })
        }
        // Keep every token for stop/retry, but only repaint once per animation frame.
        const emit = text => {
          answer = text
          if (frame === null) frame = requestAnimationFrame(paint)
        }
        paint()
        if(character===narrator) await narrate(c,next,shared,data,ctl.signal,emit)
        else await requestChat({ character, messages:next, nickname:data.nickname, provider:currentModel.id, memory:data.memory,context,through:story.through,
          group:group ? { name:group.name, scene:group.scene, members:members.map(m => m.name) } : undefined }, ctl.signal,emit)
        if (frame !== null) cancelAnimationFrame(frame)
        if (stream.current !== ctl) return
        ctl.signal.throwIfAborted()
        append()
      }
      retryPlan.current = null
      if(data.autoArt && data.imageProvider && !replacing && changeOfScene(next.slice(Math.max(0,history.length-(automatic?0:1))))) {
        step('检测到转场，正在绘图…');setLive(null)
        try {
          const at=next.length-1
          const picture = await generate({data,thread,at,prompt:scenePrompt({...thread,messages:next,story},c,at,data)},ctl.signal)
          onArtChange(picture)
        } catch(e) { if(!ctl.signal.aborted)warn('转场绘图失败：'+e.message) }
      }
    } catch (err) {
      if (stream.current !== ctl) return
      // Transport errors can arrive after the first chunk, just like Stop.
      if (!ctl.signal.aborted) keepFragment()
      if (ctl.signal.aborted && replacing) { warn('已停止生成，原回复已保留。'); return }
      if (index < queue.length) {
        retryPlan.current = { next, queue:queue.slice(index), replacing, choose, expected:replacing ? messages : next }
        setError(ctl.signal.aborted ? '已停止生成。' : err instanceof TypeError ? '无法连接本地服务，请确认项目正在运行。' : err.message)
      }
    } finally {
      if (frame !== null) cancelAnimationFrame(frame)
      if (stream.current === ctl) { setLive(null);step('');stream.current = null }
    }
  }
  const canRetry = last?.scene ? false : group ? !invalidGroup && !last?.opening && (last?.role === 'user' || member(last?.author)) : !first
  function retryLast() {
    if (last.author === narrator.id) run(messages.slice(0,-1), [narrator], true)
    else send('', true)
  }
  function startFresh() {
    if (previewOnly) {
      setInfo(false); warn('已经是新对话了，发出第一条消息后会保存。')
      input.current?.focus({preventScroll:true})
    } else newChat()
  }
  function restore() {
    if (busy || !last?.versions?.length) return
    update([...messages.slice(0,-1),previousAnswer(last)])
    retryPlan.current=null; setError(''); warn('')
  }
  const heartProps = { c, favorites:data.favorites, favorite }
  const tools = [
    [Brain,'故事手册',()=>show({kind:'journal'})],
    [WandSparkles,'画场景',()=>show({kind:'art',at:messages.length-1})],
    [Images,'相册',()=>show({kind:'art',initial:'album',at:messages.length-1})],
    [BookOpen,'旁白',()=>run(messages,[narrator])],
    ...(group?[[Play,'续聊一轮',()=>run(messages,continuation.queue,false,continuation.choose)]]:[]),
    [Scan,immersive?'退出沉浸':'沉浸',()=>immerse(v=>!v)],
  ]
  const toolButtons = tools.map(([Icon,title,action]) => <button key={title} onClick={() => {
    if (studio?.kind === 'tools') show(null)
    action()
  }} aria-label={title} title={title==='续聊一轮'?'不发送草稿 · '+continuation.label:undefined}
    disabled={busy || (title==='续聊一轮' && continuation.missing) || (['旁白','续聊一轮'].includes(title) && (savingPaused || !messages.length || !!invalidGroup))}>
    <Icon size={15}/>{title}{title==='续聊一轮' && <small>{continuation.missing?'请重新选人':continuation.label}</small>}
  </button>)
  const activeScenery = visibleScenery(reading, wallpaper)
  return <div className={`room ${immersive?'immersive':''}`} aria-busy={busy}>
    <div className={`chat-main ${reading.layout === 'novel' ? 'novel' : ''} ${wallpaper?'has-art':''}`}
      data-scenery={activeScenery} style={{ ...style, ...wallpaper }}>
      <SceneryLayer scene={activeScenery} active={reading.motion} variant="chat"/>
      <header className="chat-head">
        <IconBtn label="返回" onClick={back}><ArrowLeft size={21}/></IconBtn>
        <div className="chat-name"><Portrait c={c} onReady={portraitLoaded}/><b>{thread.title || c.name}</b></div>
        <IconBtn label="聊天外观" className="appearance-trigger" aria-haspopup="dialog" onClick={() => show({kind:'appearance'})}>
          <Palette size={19}/><span>{reading.layout === 'novel' ? '小说' : '外观'}</span>
        </IconBtn>
        {world ? <button className="world-return" onClick={back}>{world.name}</button> : group ? <IconBtn label="管理群聊" onClick={editGroup} disabled={busy}><Pencil size={18}/></IconBtn> : <>
          <HeartBtn {...heartProps}/>
          <IconBtn label="新建对话" onClick={startFresh}><MessageCirclePlus size={20}/></IconBtn>
        </>}
        {!world && <IconBtn className="info-toggle" label="角色资料" onClick={() => setInfo(true)}><PanelRight size={19}/></IconBtn>}
      </header>
      {!!hits.length && <div className="search-nav">
        <span>“{searchQuery}”</span><b>{cursor+1} / {hits.length}</b>
        <IconBtn label="上一处" onClick={()=>seek((cursor+hits.length-1)%hits.length)}><ArrowUp size={17}/></IconBtn>
        <IconBtn label="下一处" onClick={()=>seek((cursor+1)%hits.length)}><ArrowDown size={17}/></IconBtn>
        <IconBtn label="结束查找" onClick={clearSearch}><X size={17}/></IconBtn>
      </div>}
      <div className="messages" ref={scroller}>
        <div className="message-wrap">
          {group ? <div className="scene">
            <div><BookOpen size={15}/>{thread.branch || '开场'}<span>{c.subtitle}</span></div>
            {group.scene || '群聊已建立。发条消息，邀请大家加入话题。'}
          </div> : <div className="chat-intro"><Portrait c={c}/><h2>{c.name}</h2><p>{c.subtitle}</p>{thread.branch&&<small>{thread.branch}</small>}</div>}
          <MessageHistory {...{ messages, c, art, busy, show, branch, scrollToEnd, voices, hitIndex, searchQuery, restore }}
            onRetry={!busy && canRetry ? retryLast : null} replacing={!!live?.replacing}/>
          <div ref={setReplySlot}/>
          {live && <Message voices={voices} text={live.text} c={live.character} speaker={(group || live.character===narrator) && live.character.name} pending/>}
          {progress && <p className="running" role="status">{progress}</p>}
          {notice && <p className="tip">{notice}</p>}
          {error && <div role="alert" className="error-box">{error}<button disabled={busy || savingPaused} onClick={() => {
            const plan = retryPlan.current
            if (plan && JSON.stringify(plan.expected)!==JSON.stringify(messages)) {
              setError(''); warn('对话已有新消息，请根据最新内容重新发送。'); return
            }
            if (plan) run(plan.next,plan.queue,plan.replacing,plan.choose)
          }}>重试</button></div>}
        </div>
      </div>
      <div className="compose-wrap">
        {world ? <fieldset disabled={busy || savingPaused} className="world-controls" aria-label="岛上行动">{world.actions}</fieldset> :
          <div className="studio-tools">{toolButtons}</div>}
        {group && (invalidGroup ? <button className="error-box" onClick={editGroup}>请补齐至少两位不同名字的角色 · 管理群聊</button> :
          <div className="targets" aria-label="指定本轮发言角色">
            <button aria-pressed={!selected&&!smart} onClick={() => {setTarget('');smartMode(false)}} disabled={busy}>全员</button>
            <button aria-pressed={smart} onClick={()=>{setTarget('');smartMode(true)}} disabled={busy}><Sparkles size={14}/>智能</button>
            {members.map(m => <button key={m.id} aria-label={`@${m.name}`} aria-pressed={selected === m.id} onClick={() => {smartMode(false); setTarget(m.id === selected ? '' : m.id); input.current.focus() }} disabled={busy}><Portrait c={m}/><span className="target-name"><span>@</span>{m.name}</span></button>)}
          </div>)}
        <Composer {...{scroller,follow,immersive,savingPaused}} clearTarget={()=>setTarget('')} hasModel={models.some(m=>m.purpose==='text')} openTools={world ? null : () => show({kind:'tools'})} {...{ input, send, stream, replySlot, suggestions, c, selected, smart, live, busy, invalidGroup, settings, currentModel, drafts }} threadId={thread.id}/>
      </div>
    </div>
    {studio?.kind==='appearance' && <Appearance settings={reading} portraitColor={portraitColor} character={group ? members[0] : c}
      wallpaper={wallpaper} close={() => show(null)} save={applyReading}/>}
    {studio?.kind==='tools' && <Dialog title="聊天工具" close={() => show(null)}>
      <div className="tool-grid">{toolButtons}</div>
      <p className="tool-note">{group ? '「续聊一轮」不发送草稿。「旁白」和「续聊一轮」' : '「旁白」'}会直接请求模型。</p>
    </Dialog>}
    {studio?.kind==='journal' && <Journal {...studioProps}/>}
    {studio?.kind==='art' && <ArtStudio {...studioProps} {...studio} art={art} onArtChange={onArtChange}/>}
    {info && <button className="backdrop info-toggle" aria-label="收起角色资料" onClick={() => setInfo(false)}/>}
    {!world && <section ref={drawer} role={info?'dialog':undefined} aria-label="资料" aria-modal={info || undefined} className={`bio ${info ? 'show' : ''}`} style={style}>
      <IconBtn className="info-toggle" label="关闭资料" onClick={() => setInfo(false)}><X size={19}/></IconBtn>
      {group ? <>
        <h2>{c.name}</h2><p>{group.scene || '自由聊天'}</p>
        <h3 className="members-title">群成员 · {members.length} 位 AI 角色</h3>
        {members.map(m => <div key={m.id} className="member-row"><Portrait c={m} onReady={portraitLoaded}/><span>{m.name}<small>{m.subtitle}</small></span></div>)}
        <button onClick={editGroup} disabled={busy}><Pencil/>修改群名和成员</button>
      </> : <>
      <Portrait c={c}/><h2>{c.name}</h2><p>{c.subtitle}</p><div>{c.tags.map(tag => <span className="tag" key={tag}>{tag}</span>)}</div>
      {c.feature && <p>{c.feature}</p>}
      {script && <div className="role-scenario">
        <h3 className="members-title">和{c.name}一起群聊</h3>
        <ScenarioCard {...{ script, startScenario }} disabled={busy}/>
      </div>}
      <button onClick={startFresh}><MessageCirclePlus/>新建对话</button>
      {data.custom.some(item => item.id === c.id) && <button onClick={() => modal({ kind:'edit', c })}><Pencil/>编辑角色</button>}
      </>}
      {!previewOnly && <button onClick={() => modal({ kind:'deleteThread', id:thread.id })}><Trash2/>删除对话</button>}
    </section>}
  </div>
}
