import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from './dialogs'
import { useDrawer } from './drawer'
import { useBackOverlay } from './back-stack.js'
import { recipients, withAnswer, previousAnswer, messageHits } from './interactions'
import { Appearance } from './appearance'
import { readingSettings, readingStyle, samplePortrait, visibleScenery } from './reading.js'
import { SceneryLayer } from './scenery.jsx'
import { ArrowDown, ArrowUp, ArrowLeft, Palette, MessageCirclePlus, PanelRight, Pencil, Brain, Images, WandSparkles, BookOpen, Play, Scan, Trash2, X, Sparkles, CircleHelp } from 'lucide-react'
import { Portrait, HeartBtn, IconBtn, ScenarioCard } from './discover'
import { openingReplies, scenarioForRole } from './scenarios'
import { requestChat, pictures, updateAlbum } from './storage'
import { ArtStudio, Journal } from './studio'
import { narrator, storyOf, direct, recall, narrate, compress, compressionRange, generate, changeOfScene, scenePrompt } from './story'
import { Message } from './conversation/Message'
import { MessageHistory } from './conversation/MessageHistory'
import { Composer } from './conversation/Composer'
import { speakerFor } from './conversation/conversation-utils.js'

function FormatGuideDialog({ close, openAppearance }) {
  return <Dialog title="格式说明" close={close}>
    <ul className="format-guide-list">
      <li><strong>普通文字</strong><span>台词（角色实际说出的话）</span></li>
      <li><code>*文字*</code><span>动作（身体动作、神态与短促反应）</span></li>
      <li><code>〔文字〕</code><span>角色心声（内心想法，可在聊天外观中隐藏）</span></li>
    </ul>
    <p className="tip">发送消息或编辑开场白时都可以使用这些轻量标记，不会启用其他 Markdown 语法。</p>
    <div className="actions">
      <button type="button" className="secondary" onClick={openAppearance}><Palette size={15}/>聊天外观</button>
      <button type="button" className="primary" onClick={close}>知道了</button>
    </div>
  </Dialog>
}

export function Conversation({ thread, c, data, currentModel, update, favorite, modal, back, newChat, branch, models, drafts, startScenario, saveReading, previewOnly, searchQuery, clearSearch, savingPaused, world }) {
  const reading = useMemo(() => readingSettings(data.reading), [data.reading])
  const [colors, setColors] = useState({})
  // Read only portraits already displayed by the page; no new image requests.
  const portraitLoaded = useCallback((id, image) => {
    const accent = samplePortrait(image)
    setColors(old => old[id] === accent ? old : { ...old, [id]: accent })
  }, [])
  const portraitColor = colors[c.members ? c.members[0]?.id : c.id]
  const voices = useMemo(() => c.members && reading.theme === 'avatar' ? colors : undefined, [c.members, reading.theme, colors])
  const style = readingStyle(reading, portraitColor)
  const [live, setLive] = useState(null)
  const [replySlot, setReplySlot] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState(false)
  const [target, setTarget] = useState(drafts.get(thread.id)?.target || '')
  const drawer = useDrawer(info, '(max-width:1080px)', () => setInfo(false))
  useBackOverlay(info, () => setInfo(false))
  const [studio, show] = useState(null)
  const [art, setArt] = useState([])
  const [immersive, immerse] = useState(false)
  const [notice, warn] = useState('')
  const [smart, smartMode] = useState(!!drafts.get(thread.id)?.smart)
  const [progress, step] = useState('')

  useEffect(() => {
    if (world) return
    let cancelled = false
    pictures('thread', thread.id).then(rows => {
      if (!cancelled && rows.length) setArt(rows.sort((a, b) => a.time - b.time))
    }).catch(() => { if (!cancelled) warn('无法打开相册。') })
    return () => { cancelled = true }
  }, [thread.id, world])

  function onArtChange(picture, removed) {
    if (previewOnly && !removed) update(null)
    setArt(rows => updateAlbum(rows, picture, removed))
  }

  const wallpaper = useMemo(() => {
    if (!thread.wallpaper) return
    const pic = art.find(p => p.id === thread.wallpaper)
    return pic && { '--wall': `url(${pic.image})` }
  }, [art, thread.wallpaper])

  // Leave the underlying journal / art draft mounted while choosing a model.
  const settings = () => modal({ kind: 'settings' })
  const studioProps = { data, c, thread, update, models, settings, close: () => show(null) }
  const stream = useRef(null)
  useEffect(() => { if (savingPaused) stream.current?.abort() }, [savingPaused])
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
        readingAnchor.current = { node, fraction: (top - rect.top) / Math.max(1, rect.height) }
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
    el.scrollTop += rect.top - el.getBoundingClientRect().top + anchor.fraction * rect.height
  }, [data.reading])

  const scrollToEnd = useCallback(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [])

  const { messages, group } = thread
  const members = c.members || []
  const member = id => speakerFor(c, id)
  const editGroup = () => { setInfo(false); modal({ kind: 'group', id: thread.id, group }) }
  const invalidGroup = group && (members.length < 2 || new Set(members.map(m => m.name)).size !== members.length)
  const selected = target
  const continuation = recipients(members, '', selected, smart)
  const retryPlan = useRef(null)

  const hits = useMemo(
    () => messageHits(messages, searchQuery, { includeThoughts: reading.showThoughts }),
    [messages, searchQuery, reading.showThoughts],
  )
  const [cursor, seek] = useState(0)
  const safeCursor = hits.length ? Math.min(cursor, hits.length - 1) : 0
  const hitIndex = hits[safeCursor]

  useLayoutEffect(() => {
    if (hitIndex === undefined) return
    follow.current = false
    const el = scroller.current, match = el.querySelector('[data-hit] mark') || el.querySelector('[data-hit] .bubble')
    if (!match) return
    el.scrollTop += match.getBoundingClientRect().top - el.getBoundingClientRect().top - Math.max(12, (el.clientHeight - match.offsetHeight) / 2)
  }, [hitIndex, searchQuery, art, reading.showThoughts])

  const groupKey = JSON.stringify(group)
  useEffect(() => { retryPlan.current = null; setError('') }, [groupKey])
  useEffect(() => {
    if (world && messages.at(-1)?.scene) { retryPlan.current = null; setError(''); warn('') }
  }, [messages, world])

  const busy = live !== null || !!progress
  const first = messages.length === 1
  const script = !world && !group && scenarioForRole(c.id)
  const last = messages.at(-1)
  const resume = last?.interrupted && last.author !== narrator.id && (!group || (member(last.author) && (!selected || selected === last.author)))
  const suggestions = resume ? [(group ? `@${member(last.author).name} ` : '') + '请接着刚才的话说。']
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
    const next = retry ? (replace ? messages.slice(0, -1) : messages) :
      [...messages, { role: 'user', content: text.trim(), ...(group && selected ? { target: selected } : {}) }]
    const plan = group && !replace ? recipients(members, next.at(-1).content,
      retry ? last.target : selected, retry ? last.smart : smart) : null
    if (plan?.blocked) { warn('原来的发言人已变化，请重新点名发送。'); return }
    const queue = !group ? [c] : replace ? [member(last.author)].filter(Boolean) : plan.queue
    if (!queue.length) return
    if (!retry) {
      if (plan?.choose) next.at(-1).smart = true
      update(next)
    }
    run(next, queue, replace, plan?.choose)
    return true
  }

  async function run(history, queue, replacing = false, choose = false) {
    if (savingPaused || stream.current || invalidGroup) return
    if (!currentModel) { modal({ kind: 'settings' }); return }
    const ctl = new AbortController()
    stream.current = ctl
    if (searchQuery) clearSearch()
    follow.current = true
    setError(''); warn(''); step('准备剧情…')
    let next = history, index = 0, answer = '', frame = null
    let story = storyOf(thread)
    const automatic = history === messages && !replacing
    function append(interrupted = false) {
      const speaker = queue[index]
      const attribution = group || speaker === narrator ? { author: speaker.id, speaker: speaker.name } : {}
      next = [...next, withAnswer(replacing ? messages.at(-1) : null, answer, attribution, interrupted)]
      answer = ''
      update(next)
    }
    // The unmount cleanup also aborts. Flush synchronously while the old thread
    // is still identifiable. Never replace a complete answer with a partial one.
    function keepFragment() {
      if (answer.trim() && !replacing && index < queue.length) { append(true); index++ }
    }
    ctl.signal.addEventListener('abort', keepFragment, { once: true })
    try {
      const range = compressionRange(story, history, data)
      if (range && !replacing) {
        step('正在压缩记忆…')
        try {
          story = await compress(story, range, history, c, data, ctl.signal)
          ctl.signal.throwIfAborted()
          update(null, { story })
        } catch (e) {
          if (ctl.signal.aborted) throw e
          warn('压缩失败，原文仍保留。' + e.message)
        }
      }
      const context = await recall(story, history, data, ctl.signal, warn)
      const shared = [group?.scene, context].filter(Boolean).join('\n')
      if (choose) {
        step('正在选择发言者…')
        queue = await direct(c, history, shared, data, ctl.signal)
        choose = false
      }
      step('')
      for (; index < queue.length; index++) {
        const character = queue[index]
        answer = ''
        const paint = () => {
          frame = null
          if (stream.current === ctl) setLive({ character, text: answer, replacing, index, count: queue.length })
        }
        // Keep every token for stop/retry, but only repaint once per animation frame.
        const emit = text => {
          answer = text
          if (frame === null) frame = requestAnimationFrame(paint)
        }
        paint()
        if (character === narrator) await narrate(c, next, shared, data, ctl.signal, emit)
        else await requestChat({
          character, messages: next, nickname: data.nickname, provider: currentModel.id, memory: data.memory, context, through: story.through,
          group: group ? { name: group.name, scene: group.scene, members: members.map(m => m.name) } : undefined,
        }, ctl.signal, emit)
        if (frame !== null) cancelAnimationFrame(frame)
        if (stream.current !== ctl) return
        ctl.signal.throwIfAborted()
        append()
      }
      retryPlan.current = null
      if (data.autoArt && data.imageProvider && !replacing && changeOfScene(next.slice(Math.max(0, history.length - (automatic ? 0 : 1))))) {
        step('检测到转场，正在绘图…'); setLive(null)
        try {
          const at = next.length - 1
          const picture = await generate({ data, thread, at, prompt: scenePrompt({ ...thread, messages: next, story }, c, at, data) }, ctl.signal)
          onArtChange(picture)
        } catch (e) { if (!ctl.signal.aborted) warn('转场绘图失败：' + e.message) }
      }
    } catch (err) {
      if (stream.current !== ctl) return
      // Transport errors can arrive after the first chunk, just like Stop.
      if (!ctl.signal.aborted) keepFragment()
      if (ctl.signal.aborted && replacing) { warn('已停止生成，原回复已保留。'); return }
      if (index < queue.length) {
        retryPlan.current = { next, queue: queue.slice(index), replacing, choose, expected: replacing ? messages : next }
        setError(ctl.signal.aborted ? '已停止生成。' : err instanceof TypeError ? '无法连接本地服务，请确认项目正在运行。' : err.message)
      }
    } finally {
      if (frame !== null) cancelAnimationFrame(frame)
      if (stream.current === ctl) { setLive(null); step(''); stream.current = null }
    }
  }

  const canRetry = last?.scene ? false : group ? !invalidGroup && !last?.opening && (last?.role === 'user' || member(last?.author)) : !first
  function retryLast() {
    if (last.author === narrator.id) run(messages.slice(0, -1), [narrator], true)
    else send('', true)
  }
  function startFresh() {
    if (previewOnly) {
      setInfo(false); warn('已经是新对话了，发出第一条消息后会保存。')
      input.current?.focus({ preventScroll: true })
    } else newChat()
  }
  function restore() {
    if (busy || !last?.versions?.length) return
    update([...messages.slice(0, -1), previousAnswer(last)])
    retryPlan.current = null; setError(''); warn('')
  }

  // Keep MessageHistory callbacks referentially stable so memoized rows skip work.
  const retryRef = useRef(retryLast)
  retryRef.current = retryLast
  const onRetryStable = useCallback(() => retryRef.current(), [])
  const restoreRef = useRef(restore)
  restoreRef.current = restore
  const onRestoreStable = useCallback(() => restoreRef.current(), [])
  const branchRef = useRef(branch)
  branchRef.current = branch
  const onBranchStable = useCallback(at => branchRef.current?.(at), [])
  const onArt = useCallback(at => show({ kind: 'art', at }), [])
  const onOpenAlbum = useCallback((at, focus) => show({ kind: 'art', at, initial: 'album', focus }), [])
  const openFormatHelp = useCallback(() => show({ kind: 'format' }), [])

  const heartProps = { c, favorites: data.favorites, favorite }
  const tools = [
    [Brain, '故事手册', () => show({ kind: 'journal' })],
    [WandSparkles, '画场景', () => show({ kind: 'art', at: messages.length - 1 })],
    [Images, '相册', () => show({ kind: 'art', initial: 'album', at: messages.length - 1 })],
    [BookOpen, '旁白', () => run(messages, [narrator])],
    ...(group ? [[Play, '续聊一轮', () => run(messages, continuation.queue, false, continuation.choose)]] : []),
    [Scan, immersive ? '退出沉浸' : '沉浸', () => immerse(v => !v)],
  ]
  const toolButtons = tools.map(([Icon, title, action]) => <button key={title} type="button" onClick={() => {
    if (studio?.kind === 'tools') show(null)
    action()
  }} aria-label={title} title={title === '续聊一轮' ? '不发送草稿 · ' + continuation.label : undefined}
    disabled={busy || (title === '续聊一轮' && continuation.missing) || (['旁白', '续聊一轮'].includes(title) && (savingPaused || !messages.length || !!invalidGroup))}>
    <Icon size={15}/>{title}{title === '续聊一轮' && <small>{continuation.missing ? '请重新选人' : continuation.label}</small>}
  </button>)

  const activeScenery = visibleScenery(reading, wallpaper)
  return <div className={`room ${immersive ? 'immersive' : ''}`} aria-busy={busy}>
    <div className={`chat-main ${reading.layout === 'novel' ? 'novel' : ''} ${wallpaper ? 'has-art' : ''}`}
      data-scenery={activeScenery} style={{ ...style, ...wallpaper }}>
      <SceneryLayer scene={activeScenery} active={reading.motion} variant="chat"/>
      <header className="chat-head">
        <IconBtn label="返回" onClick={back}><ArrowLeft size={21}/></IconBtn>
        <div className="chat-name"><Portrait c={c} onReady={portraitLoaded}/><b>{thread.title || c.name}</b></div>
        <IconBtn label="聊天外观" className="appearance-trigger" aria-haspopup="dialog" onClick={() => show({ kind: 'appearance' })}>
          <Palette size={19}/><span>{reading.layout === 'novel' ? '小说' : '外观'}</span>
        </IconBtn>
        {world ? <button type="button" className="world-return" onClick={back}>{world.name}</button> : group ? <IconBtn label="管理群聊" onClick={editGroup} disabled={busy}><Pencil size={18}/></IconBtn> : <>
          <HeartBtn {...heartProps}/>
          <IconBtn label="新建对话" onClick={startFresh}><MessageCirclePlus size={20}/></IconBtn>
        </>}
        {!world && <IconBtn className="info-toggle" label="角色资料" onClick={() => setInfo(true)}><PanelRight size={19}/></IconBtn>}
      </header>
      {!!hits.length && <div className="search-nav">
        <span>“{searchQuery}”</span><b>{safeCursor + 1} / {hits.length}</b>
        <IconBtn label="上一处" onClick={() => seek((safeCursor + hits.length - 1) % hits.length)}><ArrowUp size={17}/></IconBtn>
        <IconBtn label="下一处" onClick={() => seek((safeCursor + 1) % hits.length)}><ArrowDown size={17}/></IconBtn>
        <IconBtn label="结束查找" onClick={clearSearch}><X size={17}/></IconBtn>
      </div>}
      <div className="messages" ref={scroller}>
        <div className="message-wrap">
          {group ? <div className="scene">
            <div><BookOpen size={15}/>{thread.branch || '开场'}<span>{c.subtitle}</span></div>
            {group.scene || '群聊已建立。发条消息，邀请大家加入话题。'}
          </div> : <div className="chat-intro"><Portrait c={c}/><h2>{c.name}</h2><p>{c.subtitle}</p>{thread.branch && <small>{thread.branch}</small>}</div>}
          <MessageHistory
            messages={messages}
            c={c}
            art={art}
            busy={busy}
            onArt={onArt}
            onOpenAlbum={onOpenAlbum}
            canBranch={!!branch}
            onBranch={onBranchStable}
            scrollToEnd={scrollToEnd}
            voices={voices}
            hitIndex={hitIndex}
            searchQuery={searchQuery}
            onRestore={onRestoreStable}
            onRetry={!busy && canRetry ? onRetryStable : null}
            replacing={!!live?.replacing}
            showThoughts={reading.showThoughts}
            speechMode={reading.speechMode}
            scroller={scroller}
          />
          <div ref={setReplySlot}/>
          {live && <Message voices={voices} text={live.text} c={live.character} speaker={(group || live.character === narrator) && live.character.name} showThoughts={reading.showThoughts} speechMode={reading.speechMode} pending/>}
          {progress && <p className="running" role="status">{progress}</p>}
          {notice && <p className="tip">{notice}</p>}
          {error && <div role="alert" className="error-box">{error}<button type="button" disabled={busy || savingPaused} onClick={() => {
            const plan = retryPlan.current
            if (plan && JSON.stringify(plan.expected) !== JSON.stringify(messages)) {
              setError(''); warn('对话已有新消息，请根据最新内容重新发送。'); return
            }
            if (plan) run(plan.next, plan.queue, plan.replacing, plan.choose)
          }}>重试</button></div>}
        </div>
      </div>
      <div className="compose-wrap">
        {world ? <fieldset disabled={busy || savingPaused} className="world-controls" aria-label="岛上行动">{world.actions}</fieldset> :
          <div className="studio-tools">{toolButtons}</div>}
        {group && (invalidGroup ? <button type="button" className="error-box" onClick={editGroup}>请补齐至少两位不同名字的角色 · 管理群聊</button> :
          <div className="targets" aria-label="指定本轮发言角色">
            <button type="button" aria-pressed={!selected && !smart} onClick={() => { setTarget(''); smartMode(false) }} disabled={busy}>全员</button>
            <button type="button" aria-pressed={smart} onClick={() => { setTarget(''); smartMode(true) }} disabled={busy}><Sparkles size={14}/>智能</button>
            {members.map(m => <button key={m.id} type="button" aria-label={`@${m.name}`} aria-pressed={selected === m.id} onClick={() => { smartMode(false); setTarget(m.id === selected ? '' : m.id); input.current.focus() }} disabled={busy}><Portrait c={m}/><span className="target-name"><span>@</span>{m.name}</span></button>)}
          </div>)}
        <Composer {...{ scroller, follow, immersive, savingPaused }} clearTarget={() => setTarget('')} hasModel={models.some(m => m.purpose === 'text')} openTools={world ? null : () => show({ kind: 'tools' })} openFormatHelp={openFormatHelp} {...{ input, send, stream, replySlot, suggestions, c, selected, smart, live, busy, invalidGroup, settings, currentModel, drafts }} threadId={thread.id}/>
      </div>
    </div>
    {studio?.kind === 'appearance' && <Appearance settings={reading} portraitColor={portraitColor} character={group ? members[0] : c}
      wallpaper={wallpaper} close={() => show(null)} save={applyReading}/>}
    {studio?.kind === 'format' && <FormatGuideDialog close={() => show(null)} openAppearance={() => show({ kind: 'appearance' })}/>}
    {studio?.kind === 'tools' && <Dialog title="聊天工具" close={() => show(null)}>
      <div className="tool-grid">
        {toolButtons}
        <button type="button" aria-label="格式说明" onClick={openFormatHelp}><CircleHelp size={15}/>格式说明</button>
      </div>
      <p className="tool-note">{group ? '「续聊一轮」不发送草稿。「旁白」和「续聊一轮」' : '「旁白」'}会直接请求模型。</p>
    </Dialog>}
    {studio?.kind === 'journal' && <Journal {...studioProps}/>}
    {studio?.kind === 'art' && <ArtStudio {...studioProps} {...studio} art={art} onArtChange={onArtChange}/>}
    {info && <button type="button" className="backdrop info-toggle" aria-label="收起角色资料" onClick={() => setInfo(false)}/>}
    {!world && <section ref={drawer} role={info ? 'dialog' : undefined} aria-label="资料" aria-modal={info || undefined} className={`bio ${info ? 'show' : ''}`} style={style}>
      <IconBtn className="info-toggle" label="关闭资料" onClick={() => setInfo(false)}><X size={19}/></IconBtn>
      {group ? <>
        <h2>{c.name}</h2><p>{group.scene || '自由聊天'}</p>
        <h3 className="members-title">群成员 · {members.length} 位 AI 角色</h3>
        {members.map(m => <div key={m.id} className="member-row"><Portrait c={m} onReady={portraitLoaded}/><span>{m.name}<small>{m.subtitle}</small></span></div>)}
        <button type="button" onClick={editGroup} disabled={busy}><Pencil/>修改群名和成员</button>
      </> : <>
        <Portrait c={c}/><h2>{c.name}</h2><p>{c.subtitle}</p><div>{c.tags.map(tag => <span className="tag" key={tag}>{tag}</span>)}</div>
        {c.feature && <p>{c.feature}</p>}
        {script && <div className="role-scenario">
          <h3 className="members-title">和{c.name}一起群聊</h3>
          <ScenarioCard {...{ script, startScenario }} disabled={busy}/>
        </div>}
        <button type="button" onClick={startFresh}><MessageCirclePlus/>新建对话</button>
        {data.custom.some(item => item.id === c.id) && <button type="button" onClick={() => modal({ kind: 'edit', c })}><Pencil/>编辑角色</button>}
      </>}
      {!previewOnly && <button type="button" onClick={() => modal({ kind: 'deleteThread', id: thread.id })}><Trash2/>删除对话</button>}
    </section>}
  </div>
}
