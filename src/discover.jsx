import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, BookOpen, Eye, ChevronLeft, ChevronRight, Compass, Dices, Earth, Heart, Menu, MessageCircle,
  MessagesSquare, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sparkles, UsersRound, X,
  Pencil, Trash2, ArrowUpRight, Coffee, Gamepad2, Orbit, LayoutGrid, WandSparkles, UserRound, BadgeCheck, Clock3, RotateCw, MessageCircleMore } from 'lucide-react'
import { categories, roster } from './characters'
import { useCarousel, wrap } from './carousel'
import { useDrawer } from './drawer'
import { useScrollReveal } from './reveal.js'
import { readingSettings } from './reading.js'
import { SceneryLayer } from './scenery.jsx'
import { scenarios } from './scenarios'
import { chatProfile, preview } from './storage'
import { plainMessageText, previewMessageText, speechMessageText } from './message-format.js'
import { triggerHaptic } from './native-bridge.js'
import { LivePortraitMedia, LivePortraitPool, breatheVars } from './live-portraits.jsx'

const categoryIcons = { '全部':LayoutGrid, '新面孔':Sparkles, '日常陪伴':Coffee, '奇幻冒险':Orbit, '心动剧情':Heart, '悬疑推理':Search, '游戏搭子':Gamepad2 }
function Category({value}) {
  const Icon = categoryIcons[value] || WandSparkles
  return <><Icon size={15}/>{value}</>
}

const featured = roster.filter(c => c.feature)
const newCount = roster.filter(c => c.isNew).length
const picks = ['wenxian', 'ke', 'zhuzhou', 'tangli', 'jingheng', 'chilan', 'modou', 'zhiwei', 'miku', 'xizhi', 'seven', 'lu', 'feitao']
  .map(id => roster.find(c => c.id === id)).filter(Boolean)
const recommended = [...picks, ...roster.filter(c => !picks.includes(c))]
const threadTime = new Intl.DateTimeFormat('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' })
function formatThreadTime(time) {
  const date = new Date(time)
  return Number.isFinite(date.getTime()) ? threadTime.format(date) : ''
}

export const pages = {
  home: { short:'发现', label: '发现角色', icon: Compass },
  worlds: { short:'世界', label: '我的世界', icon: Earth },
  chats: { short:'对话', label: '我的对话', icon: MessageCircleMore },
  groups: { short:'群聊', label: '角色群聊', icon: MessagesSquare },
  favorites: { short:'收藏', label: '我的收藏', icon: Heart },
  mine: { short:'我的', label: '我的角色', icon: UsersRound },
}

const BUILTIN_THUMB_IDS = new Set(roster.map(r => r.id))
function portraitSrc(c, full = false) {
  if (full || !c?.image) return c?.image || ''
  const m = /^\/portraits\/([a-z0-9_-]+)\.webp$/i.exec(c.image)
  return m && BUILTIN_THUMB_IDS.has(m[1]) ? `/portraits/${m[1]}.thumb.webp` : c.image
}

export function Portrait({ c, className = '', loading, onReady, full = false }) {
  if (c.members) return <span className={`cluster ${className}`}>
    {c.members.length ? c.members.slice(0,3).map(m => <Portrait key={m.id} c={m}/>) : <UsersRound size={20}/>}
  </span>
  return <img className={className} style={{ objectPosition: c.position }} src={portraitSrc(c, full)} loading={loading} decoding="async" alt="" draggable={false}
    onLoad={onReady && (e => onReady(c.id, e.currentTarget))} />
}

export function IconBtn({ label, children, className = '', ...props }) {
  return <button type="button" className={`icon-btn ${className}`} title={label} aria-label={label} {...props}>{children}</button>
}

export function HeartBtn({ c, favorites, favorite }) {
  const active = favorites.includes(c.id)
  function toggle(e) {
    triggerHaptic(active ? 'tick' : 'medium')
    if (!active && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      e.currentTarget.querySelector('svg').animate(
        [{ transform:'scale(.82)' }, { transform:'scale(1.24)', offset:.42 }, { transform:'scale(1)' }],
        { duration:290, easing:'ease-out' })
    }
    favorite(c.id)
  }
  return <IconBtn className={`heart ${active ? 'active' : ''}`} label={active ? `取消收藏${c.name}` : `收藏${c.name}`}
    aria-pressed={active} onClick={toggle}><Heart size={18} fill={active ? 'currentColor' : 'none'} /></IconBtn>
}

export function Sidebar({ page, go, modal, characters, data, current, openChat, openThread, toggle, mobile }) {
  const recent = data.threads.slice(0, 6)
  const includeThoughts = readingSettings(data.reading).showThoughts
  const drawer = useDrawer(mobile,'(max-width:780px)',toggle)
  return <>
    {mobile && <button className="backdrop mobile-only" onClick={toggle} aria-label="关闭侧栏" />}
    <span className="drag-backdrop mobile-only" aria-hidden="true"/>
    <aside ref={drawer} className="sidebar" role={mobile?'dialog':undefined} aria-label="导航" aria-modal={mobile || undefined}>
      <div className="brand-row">
        <button className="brand" onClick={() => go('home')}><img src="/echo.svg" alt=""/>Echo</button>
        <IconBtn label="收起侧栏" onClick={toggle}><PanelLeftClose size={19}/></IconBtn>
      </div>
      <button className="primary create" onClick={() => modal({ kind: 'edit' })}><Plus size={20}/>创建角色</button>
      <button className={`agent-entry ${page === 'agent' ? 'selected' : ''}`} aria-current={page === 'agent' ? 'page' : undefined} onClick={() => go('agent')}>
        <Sparkles size={17}/><span>Agent</span><small>创作台</small>
      </button>
      <nav>{Object.entries(pages).map(([id, { label, icon: Icon }]) =>
        <button key={id} className={page === id ? 'selected' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={20}/>{label}</button>)}</nav>
      <div className="side-scroll">
        <div className="side-heading">{recent.length ? '最近对话' : '快速开聊'}
          {recent.length > 0 && <IconBtn label="查看全部对话" onClick={() => go('chats')}><ChevronRight size={16}/></IconBtn>}
        </div>
        {recent.length ? recent.map(t => {
          const c = chatProfile(t,characters)
          return <button key={t.id} className={`side-person ${t.id === current ? 'selected' : ''}`} onClick={() => openThread(t.id)}>
            <Portrait c={c}/><span>{t.title || c.name}<small>{preview(t, { includeThoughts })}</small></span></button>
        }) : [roster[0], roster[3], roster[2], roster[4], roster[1]].map(c =>
          <button key={c.id} className="side-person" onClick={() => openChat(c)}>
            <Portrait c={c}/><span>{c.name}</span><ArrowUpRight size={15}/></button>)}
      </div>
      <button className="profile" onClick={() => modal({ kind: 'settings' })} aria-label="个人设置">
        <span className="user-icon"><UserRound size={21}/></span><span>{data.nickname}</span><Settings size={19}/>
      </button>
    </aside>
  </>
}

export const tabIndexOf = page => Object.keys(pages).indexOf(page)

export function MobileNav({ page, go }) {
  return <nav className="bottom-nav" aria-label="底部导航" style={{ '--tab':tabIndexOf(page), '--tabs':Object.keys(pages).length }}>
    <span className="nav-indicator" aria-hidden="true"/>
    {Object.entries(pages).map(([id, { short, label, icon: Icon }]) =>
      <button key={id} aria-current={page === id ? 'page' : undefined} aria-label={label} onClick={() => { if (page !== id) triggerHaptic('tick'); go(id) }}>
        <Icon size={20}/>{short}
      </button>)}
  </nav>
}

export function MenuBtn({ toggle, collapsed }) {
  return <>
    <IconBtn className="mobile-only" label="菜单" onClick={toggle}><Menu size={22}/></IconBtn>
    {collapsed && <IconBtn className="desktop-only" label="展开侧栏" onClick={toggle}><PanelLeftOpen size={20}/></IconBtn>}
  </>
}

function previewRole(e, c, modal) {
  const box = e.currentTarget.closest('.card,.hero').getBoundingClientRect()
  modal({ kind:'preview', c, origin:{ x:box.left + box.width / 2, y:box.top + box.height / 2 } })
}

function Poster({ index, offset, data, openChat, modal, livePortraits, portraitLayers }) {
  const c = featured[index]
  const continuing = data.threads.some(t => t.owner === c.id)
  return <div className={`poster hero-${c.id}`} style={{ '--tint':c.tint, left:`${offset * 100}%` }}
    inert={offset !== 0} aria-hidden={offset !== 0}>
    <LivePortraitMedia
      c={c}
      liveSrc={livePortraits?.[c.id]}
      layer={portraitLayers?.[c.id]}
      slotId={`hero-${c.id}`}
      kind="hero"
      className="hero-img"
      style={{ objectPosition: c.bannerPosition || c.position }}
      activeOverride={offset === 0 ? undefined : false}
    />
    <svg className="orbit" viewBox="0 0 480 320" aria-hidden="true" fill="none">
      <ellipse cx="164" cy="180" rx="296" ry="111" transform="rotate(-28 164 180)" stroke="currentColor"/>
      <path d="M349 28q1 12 12 13-11 1-12 13-1-12-12-13 11-1 12-13M78 272q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9" fill="white"/>
      <circle cx="397" cy="98" r="2" fill="white"/><circle cx="112" cy="58" r="2.5" fill="white"/>
    </svg>
    <div className="hero-copy">
      <div className="feature-label"><span className="signal" aria-hidden="true"><i/><i/><i/><i/><i/></span>今日精选 <span>0{index+1} / 0{featured.length}</span></div>
      <h1>{c.name}<BadgeCheck className="verified" size={23} fill="currentColor" /></h1>
      <p><span className="feature-story">{c.feature}</span><span className="feature-short">{c.subtitle}</span><strong>“{c.quote}”</strong></p>
      <div className="hero-actions">
        <button className="primary" onClick={() => openChat(c)}><MessageCircle size={18}/>{continuing?'继续聊天':'开始聊天'}</button>
        <IconBtn label="查看精选资料" onClick={e => previewRole(e, c, modal)}><Eye size={19}/></IconBtn>
      </div>
    </div>
  </div>
}

function Feature({ openChat, index, setIndex, data, modal, livePortraits, portraitLayers }) {
  const { track, slide, handlers } = useCarousel(index, featured.length, setIndex)
  const activeHasLayers = Boolean(portraitLayers?.[featured[index]?.id]?.fg)
  const driftRect = useRef(null)
  const driftRaf = useRef(0)
  const driftX = useRef(0)
  // Pre-warm all 5 featured Hero portraits shortly after mount so switching slides (e.g. to Syl) never flashes blank.
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const item of featured) {
        const layer = portraitLayers?.[item.id]
        const urls = layer?.fg && layer?.bg ? [layer.bg, layer.fg] : [item.image]
        for (const u of urls) {
          if (!u) continue
          const img = new Image()
          img.decoding = 'async'
          img.src = u
        }
      }
    }, 320)
    return () => clearTimeout(timer)
  }, [portraitLayers])
  function drift(e) {
    if (activeHasLayers || e.buttons || e.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion:reduce)').matches) return
    const el = e.currentTarget
    if (!driftRect.current) driftRect.current = el.getBoundingClientRect()
    driftX.current = e.clientX
    if (!driftRaf.current) {
      driftRaf.current = requestAnimationFrame(() => {
        driftRaf.current = 0
        const rect = driftRect.current
        if (el.isConnected && rect && rect.width > 0) {
          el.style.setProperty('--drift', `${(((driftX.current - rect.left) / rect.width - .5) * 10).toFixed(1)}px`)
        }
      })
    }
  }
  return <section className="hero" aria-label="今日精选" tabIndex={0} {...handlers}
    onPointerEnter={e => { if (e.pointerType === 'mouse') driftRect.current = e.currentTarget.getBoundingClientRect() }}
    onPointerLeave={e => {
      driftRect.current = null
      if (driftRaf.current) { cancelAnimationFrame(driftRaf.current); driftRaf.current = 0 }
      e.currentTarget.style.removeProperty('--drift')
    }}
    onKeyDown={e => {
      if (e.altKey || e.metaKey || e.ctrlKey || !['ArrowLeft','ArrowRight'].includes(e.key)) return
      e.preventDefault(); slide(e.key === 'ArrowLeft' ? -1 : 1)
    }}>
    <div className="poster-track" ref={track} onPointerMove={drift} aria-live="polite" aria-atomic="true">
      {[-1,0,1].map(offset => {
        const i = wrap(index + offset, featured.length)
        return <Poster key={featured[i].id} index={i} {...{ offset, data, openChat, modal, livePortraits, portraitLayers }}/>
      })}
    </div>
    <div className="slides">
      <div className="faces">{featured.map((item, i) => <button key={item.id} title={item.name}
        aria-label={'精选：'+item.name} aria-pressed={index === i} onClick={() => setIndex(i)}><Portrait c={item}/></button>)}</div>
      <IconBtn label="上一个精选" onClick={() => slide(-1)}><ChevronLeft size={19}/></IconBtn>
      <IconBtn label="下一个精选" onClick={() => slide(1)}><ChevronRight size={19}/></IconBtn>
    </div>
  </section>
}

function Card({ c, openChat, favorites, favorite, edit, inspect, order, liveSrc, layer }) {
  const line = c.quote || (speechMessageText(c.greeting) || previewMessageText(c.greeting)).split('\n')[0]
  return <article className="card" data-reveal="" style={{ '--order': Math.min(order, 7), ...breatheVars(c.id, order) }}>
    <button className="card-main" onClick={() => openChat(c)} aria-label={`与${c.name}聊天`}>
      <LivePortraitMedia c={c} liveSrc={liveSrc} layer={layer} slotId={`card-${c.id}`} kind="card" className="card-media" loading={order < 15 ? 'eager' : 'lazy'}/>
      <span className="card-info"><strong>{c.name}</strong><ArrowUpRight size={18}/><span>{c.subtitle}</span>
        {line && <span className="card-line">“{line}”</span>}
      </span>
    </button>
    <HeartBtn {...{ c, favorites, favorite }}/>
    {edit ? <IconBtn className="edit-card" label={`编辑${c.name}`} onClick={edit}><Pencil size={16}/></IconBtn> :
      <IconBtn className="inspect-card" label={`预览${c.name}`} onClick={inspect}><Eye size={17}/></IconBtn>}
  </article>
}

const matches = (c, q) => [c.name, c.subtitle, plainMessageText(c.greeting), ...c.tags].join(' ').toLowerCase().includes(q)

export function ScenarioCard({ script, startScenario, disabled, order = 0 }) {
  return <button className="scenario-card" data-reveal="" style={breatheVars(script.name, order)} aria-label={`开新局：${script.name}`} disabled={disabled} onClick={() => startScenario(script)}>
    <span className="scenario-art">{script.cast.map(({ character }) => <Portrait key={character.id} c={character} loading={order < 9 ? 'eager' : 'lazy'}/>)}</span>
    <span className="scenario-title">{script.name}<small>{script.genre}</small></span>
    <span className="scenario-hook">{script.hook}</span>
    <span className="scenario-footer">{script.cast.map(m => m.character.name).join(' · ')}<b>开新局<ArrowUpRight size={15}/></b></span>
  </button>
}

function ScenarioShelf({ items, startScenario, createGroup }) {
  return <div className="scenario-shelf">
    <div className="scenario-grid">
      {items.map((script, idx) => <ScenarioCard key={script.name} order={idx} {...{ script, startScenario }}/>)}
      {createGroup && <button className="scenario-card free-group" data-reveal="" onClick={createGroup} aria-label="发起群聊">
        <Plus size={22}/><strong>发起群聊</strong><span>自选 2–6 位角色，写下你的开场。</span>
      </button>}
    </div>
  </div>
}

export function Discover({ page, data, characters, go, modal, openChat, openThread, startScenario, favorite, toggle, collapsed, queryRef, views, livePortraits = {}, portraitLayers = {}, livePaused = false }) {
  const [saved] = useState(() => views.get(page) || {})
  const [query, setQuery] = useState(saved.query ?? '')
  const [tag, setTag] = useState(saved.tag ?? '全部')
  const [order, setOrder] = useState(saved.order ?? recommended)
  const [index, setIndex] = useState(saved.index ?? 0)
  const [batch, setBatch] = useState(0)
  const [groupTab, setGroupTab] = useState(saved.groupTab ?? 'scripts')
  const section = useRef(null)
  const header = useRef(null)
  const browse = useRef(null)
  const filters = useRef(null)
  const pinY = useRef(Infinity)
  const syncSticky = () => {
    const el = browse.current
    if (!el) return
    const top = el.scrollTop
    el.classList.toggle('scrolled', top > 8)
    el.classList.toggle('filters-pinned', Number.isFinite(pinY.current) && top >= pinY.current)
  }
  const measurePin = () => {
    const sec = section.current, head = header.current
    pinY.current = sec && head ? Math.max(0, sec.offsetTop + sec.offsetHeight - head.offsetHeight + 1) : Infinity
    syncSticky()
  }
  // Restore before paint. Keep scroll positions out of the render loop.
  useLayoutEffect(() => {
    browse.current.scrollTop = saved.top || 0
    if (filters.current) filters.current.scrollLeft = saved.left || 0
    measurePin()
  }, [saved])
  useEffect(() => {
    measurePin()
    const el = browse.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measurePin)
    ro.observe(el)
    return () => ro.disconnect()
  }, [page, Boolean(query)])
  useLayoutEffect(() => {
    const list = browse.current, bar = filters.current
    return () => views.set(page, { query, tag, order, index, groupTab, top:list.scrollTop, left:bar?.scrollLeft })
  }, [page, views, query, tag, order, index, groupTab])
  function search(value) {
    browse.current.scrollTop = 0
    setQuery(value)
  }
  function clearSearch() {
    search('')
    queryRef.current.focus({ preventScroll:true })
  }
  const q = query.trim().toLowerCase()
  const home = page === 'home'
  const groups = page === 'groups'
  const history = groups || page === 'chats'
  const createGroup = () => modal({kind:'group'})
  const list = history ? [] : page === 'favorites' ? data.favorites.map(id => characters.find(c => c.id === id)).filter(Boolean) :
    page === 'mine' ? data.custom : [...order, ...data.custom]
  const visible = list.filter(c => (!q || matches(c, q)) && (tag === '新面孔' ? c.isNew : tag === '全部' || c.tags.includes(tag)))
  const scripts = groups ? scenarios.filter(s => [s.name, s.genre, s.hook, s.scene].join(' ').toLowerCase().includes(q) ||
    s.cast.some(({ character }) => matches(character, q))) : []
  const appearance = readingSettings(data.reading)
  const includeThoughts = appearance.showThoughts
  // Only history pages search messages. Reuse the first hit for the preview.
  const profiles = useMemo(() => history ? data.threads.filter(t => !groups || t.group)
    .map(t => ({ t, c:chatProfile(t,characters) })) : [], [history, groups, data.threads, characters])
  const chats = q ? profiles.map(({ t, c }) => ({ t, c, hit:t.messages.find(m => plainMessageText(m.content, { includeThoughts }).toLowerCase().includes(q)) }))
    .filter(({ t, c, hit }) => hit || t.title?.toLowerCase().includes(q) || matches(c, q) || t.group?.scene?.toLowerCase().includes(q)) : profiles
  // Search both shelves. When only one has matches, show it without losing the user's tab.
  const onlyOneShelf = q && (!scripts.length || !chats.length)
  const showScripts = groups && (onlyOneShelf ? scripts.length > 0 : groupTab === 'scripts')
  const empty = history ? !showScripts && !chats.length : !visible.length
  function switchTab(next) {
    browse.current.scrollTop = 0
    setGroupTab(next)
  }
  function selectTag(value) {
    const top = section.current.getBoundingClientRect().top - header.current.getBoundingClientRect().bottom
    if (top < 0) browse.current.scrollTop += top - 12
    setTag(value)
  }
  function visitScripts() {
    // This shortcut always offers a new script, even after browsing old groups.
    views.delete('groups')
    go('groups')
  }
  const shuffle = () => {
    const next = [...order]
    for (let i = next.length-1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i+1))
      ;[next[i], next[j]] = [next[j], next[i]]
    }
    setOrder(next); setBatch(n=>n+1)
  }
  const browseScene = appearance.scenery === 'plain' ? 'harbor' : appearance.scenery
  useScrollReveal(browse, `${page}:${tag}:${batch}:${groupTab}:${q}:${visible.length}:${chats.length}:${scripts.length}`)
  // Keep the sky visible until the sticky controls overlap the scrolling cards.
  return <div className="browse-shell"><SceneryLayer scene={browseScene} active={appearance.motion} variant="browse"/><LivePortraitPool containerRef={browse} paused={livePaused}><div className="browse" ref={browse}
    onScroll={syncSticky}><div className="container">
    <header className="topbar" ref={header}>
      <MenuBtn {...{ toggle, collapsed }}/><h2>{pages[page].label}</h2>
      <label className="search"><Search size={18}/><input ref={queryRef} value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
          e.preventDefault(); if (query) clearSearch(); else e.currentTarget.blur()
        }}
        aria-label="搜索" placeholder={groups ? '搜索剧本、角色或群聊' : history ? '搜索角色或对话内容' : '搜索角色、关键词…'}/>
        {query ? <IconBtn label="清空搜索" onClick={clearSearch}><X size={16}/></IconBtn> : <kbd>/</kbd>}
      </label>
      {history ? <button className="random" onClick={createGroup} title="创建群聊" aria-label="创建群聊"><Plus size={19}/><span>创建群聊</span></button> :
        page === 'mine' ? <button className="random" onClick={() => modal({ kind:'edit' })} aria-label="创建角色"><Plus size={19}/><span>创建角色</span></button> :
        <button className="random" disabled={!visible.length} onClick={() => openChat(visible[Math.floor(Math.random() * visible.length)])} title="从当前结果中随机遇见" aria-label="随机遇见"><Dices size={19}/><span>随机遇见</span></button>}
    </header>
    {home && !q && <Feature {...{ openChat, index, setIndex, data, modal, livePortraits, portraitLayers }}/>}
    {home && <>
      <div className="section-title" ref={section}><h2><Sparkles size={22}/>{q ? '搜索结果' : '为你推荐'}<small aria-live="polite">{visible.length} 位</small></h2>
        {!q && <div className="discover-tools">
          <button className="text-btn" onClick={visitScripts}><MessagesSquare size={16}/>群聊开局</button>
          <button className="text-btn" onClick={shuffle}><RotateCw size={15}/>换一批</button>
        </div>}</div>
      <div className="filter-strip"><div className="filters" role="group" aria-label="筛选角色" ref={filters}>{['全部', '新面孔', ...categories].map(value => <button key={value} aria-pressed={tag === value} onClick={e => {
        selectTag(value)
        const bar = filters.current, item = e.currentTarget
        if (bar.scrollWidth > bar.clientWidth) {
          const offset = item.getBoundingClientRect().left - bar.getBoundingClientRect().left
          bar.scrollBy({ left:offset + (item.offsetWidth - bar.clientWidth) / 2,
            behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
        }
      }}>
        <Category value={value}/>{value === '新面孔' && <small aria-hidden="true">{newCount}</small>}
      </button>)}</div></div>
    </>}
    {groups && <div className="group-switch" role="group" aria-label="群聊分类">
      <button aria-pressed={showScripts} disabled={!!q && !scripts.length} onClick={() => switchTab('scripts')}>
        <BookOpen size={17}/>剧本开局<small>{scripts.length}</small>
      </button>
      <button aria-pressed={!showScripts} disabled={!!q && !chats.length} onClick={() => switchTab('history')}>
        <MessagesSquare size={17}/>我的群聊<small>{chats.length}</small>
      </button>
      <span>{showScripts ? '每次开局都会新建群聊' : '按最近聊天时间排序'}</span>
    </div>}
    {showScripts && <ScenarioShelf items={scripts} startScenario={startScenario} createGroup={!q && createGroup}/>}
    {empty ? <div className="empty">
      {q ? <Search/> : page === 'mine' ? <UsersRound/> : page === 'favorites' ? <Heart/> : <MessagesSquare/>}
      <h3>{q ? '没有找到匹配的内容' : page === 'mine' ? '创建你的第一个角色' : page === 'favorites' ? '还没有收藏角色' : groups ? '还没有群聊' : '还没有对话'}</h3>
      <p>{q ? '换一个关键词或清空筛选试试' : page === 'mine' ? '为角色写下性格、故事和第一句问候。' : page === 'favorites' ? '点击角色卡上的爱心，就能在这里找到他们。' : groups ? '从一个剧本开局，或点右上角自选成员。' : '选择一位角色，开始你们的故事。'}</p>
      <button className="primary" onClick={() => { if (q) { search(''); setTag('全部'); if (filters.current) filters.current.scrollLeft = 0 } else if (groups) switchTab('scripts'); else if (page === 'mine') modal({ kind: 'edit' }); else go('home') }}>
        {q ? '清空筛选' : groups ? '挑选剧本' : page === 'mine' ? '创建角色' : '发现角色'}<ArrowRight size={16}/></button>
    </div> : history ? !showScripts && <div className="thread-list">{chats.map(({ t, c, hit }, idx) =>
      <div className="thread" data-reveal="" style={breatheVars(t.id, idx)} key={t.id}>
        <button onClick={() => openThread(t.id,hit && q)}><Portrait c={c}/><span><b>{t.title || c.name}{t.branch && <i className="group-count">{t.branch}</i>}{t.group && <i className="group-count">群聊 · {c.members.length} 位角色</i>}</b>
          <small>{t.title && c.name+' · '}{hit ? <HitPreview text={previewMessageText(hit.content, { includeThoughts })} query={q}/> : preview(t, { includeThoughts })}</small></span>
          <time><Clock3 size={14}/>{formatThreadTime(t.time)}</time>
        </button><IconBtn label={'重命名与'+c.name+'的对话'} onClick={()=>modal({kind:'rename',id:t.id})}><Pencil size={16}/></IconBtn>
        <IconBtn label={`删除与${c.name}的对话`} onClick={() => modal({ kind:'deleteThread', id:t.id })}><Trash2 size={17}/></IconBtn>
      </div>)}</div> : <div className="grid" key={batch+':'+tag}>{visible.map((c,i) => <Card order={i} key={c.id} liveSrc={livePortraits[c.id]} layer={portraitLayers[c.id]} {...{ c, favorite, openChat, favorites:data.favorites }}
        inspect={e => previewRole(e, c, modal)} edit={page === 'mine' && (() => modal({ kind: 'edit', c }))}/>)}</div>}
  </div></div></LivePortraitPool></div>
}

function HitPreview({text,query}) {
  const i=text.toLowerCase().indexOf(query)
  if (i < 0) return text
  return <>{i>6?'…':''}{text.slice(Math.max(0,i-6),i)}<mark>{text.slice(i,i+query.length)}</mark>{text.slice(i+query.length)}</>
}
