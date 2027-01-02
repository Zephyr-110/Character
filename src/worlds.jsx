import React, { useRef, useState } from 'react'
import {
  ArrowRight, BookOpen, Check, ChevronRight, Clock3, Earth, Feather, Mail, MailOpen,
  MapPin, MessageCircle, Moon, Plus, RotateCcw, Send, Ship, Sparkles, Trash2, Upload, UsersRound,
} from 'lucide-react'
import { MenuBtn, Portrait, IconBtn } from './discover'
import { Dialog } from './dialogs'
import { Conversation } from './conversation'
import { act, islandCharacter, islandIntro, islandPath, islandThread, letters, newIsland, posted, resident, residents, sceneSuggestions, shown } from './island'
import { previewMessageText } from './message-format.js'
import { readingSettings } from './reading.js'
import { useScrollReveal } from './reveal.js'
import { breatheVars } from './live-portraits.jsx'
import xia from './island/xia.svg'
import yan from './island/yan.svg'
import mo from './island/mo.svg'

const portraits = { isleXia: xia, isleYan: yan, isleMo: mo }
function logEntry({ type, from, to }) {
  const name = resident(from).name
  if (type === 'take') return `你收下了${name}的信。`
  if (type === 'show') return `你把${name}的信给${resident(to).name}看了。`
  return `白鹭号载着${name}的信驶向十二年前。`
}

function HuidengSection({ save, visit, bag, reset, savingPaused, showThoughts }) {
  const mail = letters(save), end = posted(save)
  const started = save.events.length > 0 || Object.keys(save.chats).length > 0
  const next = residents.find(r => !mail.includes(r))
  return <>
    <section className="island-cover" aria-label="回灯岛">
      <div className="island-copy">
        <div className="island-time"><Moon size={15}/>{end ? '00:00　·　午夜之后' : '23:17　·　末班邮船'}</div>
        <h1>回灯岛</h1>
        {end ? <><h3>尾声 · {end.ending}</h3><p>{end.result}</p></> : <p>{islandIntro}</p>}
        <div className="island-cta">
          {!end && next && <button className="primary" onClick={() => visit(next)}>去找{next.name}<ArrowRight size={17}/></button>}
          <button className={end || !next ? 'primary' : 'secondary'} onClick={() => bag()}><Mail size={17}/>{end ? '回看信件' : next ? `邮袋 ${mail.length}/3` : '选一封寄出'}</button>
          {started && <button className="text-btn" onClick={reset} disabled={savingPaused}><RotateCcw size={15}/>重新开始</button>}
        </div>
      </div>
    </section>
    {end && <p className="island-after" role="status"><Feather size={17}/>{end.echo}</p>}
    <div className="island-heading"><h2><UsersRound size={20}/>岛上居民</h2><span>{end ? '可以继续和他们聊聊' : '私聊互不可见'}</span></div>
    <div className="island-people">{residents.map((r, idx) => {
      const last = save.chats[r.id]?.at(-1)
      return <button className="islander" data-reveal="" style={breatheVars(r.id, idx)} key={r.id} aria-label={'拜访' + r.name} onClick={() => visit(r)}>
        <img src={portraits[r.id]} alt=""/>
        <span className="islander-bio"><strong>{r.name}<small>{r.subtitle}</small></strong>
          <span><MapPin size={13}/>{r.place}</span>
        </span><ChevronRight size={17}/>
        <span className="islander-status">{end && end !== r ? <><Mail size={14}/>未寄出</> : mail.includes(r) ? <><Check size={14}/>{end ? '已寄出' : '已收信'}</> : <><Mail size={14}/>待收信</>}
          <span>{last && !last.scene ? previewMessageText(last.content, { includeThoughts: showThoughts }) : end ? '午夜之后' : r.title}</span>
        </span>
      </button>
    })}</div>
    <div className="island-heading"><h2><BookOpen size={19}/>岛上纪事</h2></div>
    <ol className="island-log" data-reveal="">
      {save.events.slice().reverse().map(e => <li key={[e.type, e.from, e.to].join('-')}><span>{e.type === 'post' ? '全岛' : '信使'}</span>{logEntry(e)}</li>)}
      <li><span>全岛</span>雾里响了三声汽笛。白鹭号今夜只等一封信。</li>
    </ol>
    <p className="island-tip">回灯岛为内置精选剧本世界，进度已随当前账号同步至服务器，支持跨设备续玩。</p>
  </>
}

function Overview({
  save, visit, bag, reset, toggle, collapsed, savingPaused, showThoughts,
  userWorlds = [], openWorld, createWorld, importWorld, deleteWorld,
}) {
  const browseRef = useRef(null)
  const [section, setSection] = useState('worlds')
  useScrollReveal(browseRef, `${section}:${userWorlds.length}:${save.run}:${save.events.length}`)

  return <div ref={browseRef} className="browse island" onScroll={e => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0)}>
    <div className="container">
      <header className="topbar">
        <MenuBtn {...{ toggle, collapsed }}/><h2>我的世界</h2>
        <div className="worlds-top-actions">
          <button type="button" className="secondary" onClick={() => go('agent')}><Sparkles size={15}/><span>Agent 帮建</span></button>
          <button type="button" className="secondary" onClick={importWorld}><Upload size={15}/><span>导入世界包</span></button>
          <button type="button" className="primary" onClick={createWorld}><Plus size={16}/><span>创建世界</span></button>
        </div>
      </header>

      <div className="group-switch worlds-switch" role="group" aria-label="世界视图">
        <button type="button" aria-pressed={section === 'worlds'} onClick={() => setSection('worlds')}>
          <Earth size={16}/>自由世界<small>{userWorlds.length}</small>
        </button>
        <button type="button" aria-pressed={section === 'huideng'} onClick={() => setSection('huideng')}>
          <Ship size={16}/>内置剧场 · 回灯岛
        </button>
      </div>

      {section === 'worlds' ? <>
        {!userWorlds.length ? <div className="empty worlds-empty">
          <Earth size={42}/>
          <h3>开启你的第一个持久化世界</h3>
          <p>每个世界拥有独立的时间线、人物志、认知隔离记忆库和专属世界 Agent。可以在「发现角色」开聊自动创建，让 Agent 帮建，或手动创建/导入设定包。</p>
          <div className="inline-actions">
            <button type="button" className="primary" onClick={() => go('agent')}><Sparkles size={16}/>让 Agent 帮我建</button>
            <button type="button" className="secondary" onClick={createWorld}><Plus size={16}/>手动创建</button>
            <button type="button" className="secondary" onClick={importWorld}><Upload size={15}/>导入设定包</button>
          </div>
        </div> : <div className="world-grid">
          {userWorlds.map((w, idx) => {
            const castProfile = w.castPreview?.length > 1
              ? { members: w.castPreview }
              : (w.castPreview?.[0] || { image: '/portraits/mio.webp', position: '50% 30%' })
            return <article key={w.id} className="world-card" data-reveal="" style={breatheVars(w.id, idx)}>
              <button type="button" className="world-card-main" onClick={() => openWorld(w.id)}>
                <div className="world-card-head">
                  <Portrait c={castProfile} className="world-card-avatar"/>
                  <div className="world-card-title">
                    <strong>{w.name}</strong>
                    <div className="world-card-badges">
                      <span className="pill">{w.genre || '自由世界'}</span>
                      {w.legacyBranch && <span className="pill">{w.legacyBranch}</span>}
                    </div>
                  </div>
                </div>
                {w.premise && <p className="world-card-premise">{w.premise}</p>}
                {w.lastMessage && <p className="world-card-last">
                  {w.lastMessage.speaker ? `${w.lastMessage.speaker}：` : ''}{previewMessageText(w.lastMessage.content, { includeThoughts: showThoughts })}
                </p>}
                <div className="world-card-meta">
                  <span><Clock3 size={13}/>{w.clock?.label || '未设定时间'}</span>
                  <span><UsersRound size={13}/>{w.characterCount} 人物</span>
                  <span><MapPin size={13}/>{w.sceneCount} 场景</span>
                  <span><MessageCircle size={13}/>{w.messageCount} 条</span>
                </div>
              </button>
              <div className="world-card-tools">
                <IconBtn label={`删除世界 ${w.name}`} onClick={() => {
                  if (window.confirm(`确定永久删除世界「${w.name}」及其所有场景、记忆、人物和相册图片吗？无法撤销。`)) {
                    deleteWorld(w.id)
                  }
                }}><Trash2 size={16}/></IconBtn>
              </div>
            </article>
          })}
        </div>}

        <div className="island-heading" style={{ marginTop: '34px' }}>
          <h2><Ship size={19}/>内置精选剧场 · 回灯岛</h2>
          <button type="button" className="text-btn" onClick={() => setSection('huideng')}>进入回灯岛 <ChevronRight size={15}/></button>
        </div>
        <button type="button" className="huideng-banner" onClick={() => setSection('huideng')}>
          <div>
            <strong>回灯岛 · 23:17 末班邮船</strong>
            <span>独立多结局互动剧场，三位居民私聊互不可见，进度跨设备自动同步。</span>
          </div>
          <ArrowRight size={18}/>
        </button>
      </> : <HuidengSection {...{ save, visit, bag, reset, savingPaused, showThoughts }}/>}
    </div>
  </div>
}

function Mailbag({ save, focus, visit, perform, close, disabled }) {
  const mail = letters(save), end = posted(save)
  const [selected, select] = useState(focus || mail.at(-1))
  const [confirming, confirm] = useState(false)
  if (!selected) return <Dialog title="信使的邮袋" close={close}>
    <p className="tip">还没有信。先去拜访一位居民，点输入框上方的「收下信件」。你可以读完三封再选，也可以提前寄出。</p>
    <div className="actions"><button className="primary" onClick={() => visit(residents[0])}>去找迟夏<ArrowRight size={16}/></button></div>
  </Dialog>
  const from = selected.id
  return <Dialog title={confirming ? '寄往十二年前？' : '信使的邮袋'} close={close}>
    {!confirming && <div className="bag-tabs" role="group" aria-label="选择信件">{mail.map(r =>
      <button key={r.id} aria-pressed={r === selected} onClick={() => select(r)}>{end === r ? <Check size={15}/> : <MailOpen size={15}/>}{r.name}</button>)}</div>}
    <article className="island-paper">
      <h3>{selected.title}<Ship size={24}/></h3><p>{selected.letter}</p>
    </article>
    {end ? <p className="tip">午夜已过。寄出的是{end.name}的信，其他信件留在邮袋里。</p> : confirming ? <>
      <p className="tip">白鹭号只收一封信。寄出后，全岛都会看到变化，本轮不能改寄。{mail.length < 3 && `还有 ${3 - mail.length} 封信没收。`}</p>
      <div className="actions"><button className="secondary" onClick={() => confirm(false)}>再想想</button>
        <button className="primary" disabled={disabled} onClick={() => perform({ type: 'post', from })}><Send size={16}/>确认寄出</button></div>
    </> : <>
      <p className="tip">只给对方看这封信，不分享私聊，也不会占用寄信机会。</p>
      <div className="bag-share">{residents.filter(r => r !== selected).map(r => {
        const seen = shown(save, from, r.id)
        return <button key={r.id} disabled={disabled || seen} onClick={() => perform({ type: 'show', from, to: r.id })}>
          <img src={portraits[r.id]} alt=""/>{seen ? r.name + '已读' : `给${r.name}看`}</button>
      })}</div>
      <div className="actions"><button className="secondary" onClick={close}>收好</button>
        <button className="primary" disabled={disabled} onClick={() => confirm(true)}><Send size={16}/>寄出这封信</button></div>
    </>}
  </Dialog>
}

export function Worlds({
  save, change, visiting, go, goBack, modal, data, models, currentModel, drafts, toggle, collapsed, savingPaused, saveReading,
  userWorlds, openWorld, createWorld, importWorld, deleteWorld,
}) {
  const [panel, setPanel] = useState(null)
  const close = () => setPanel(null)
  const visit = r => { close(); r ? go(islandPath(r.id)) : (goBack ? goBack('worlds') : go('worlds')) }
  const bag = focus => setPanel({ kind: 'bag', focus })
  const mail = letters(save), end = posted(save)
  function perform(event) {
    change(current => act(current, event))
    if (event.type === 'take') bag(visiting)
    else visit(resident(event.to))
  }
  const next = residents.find(r => !mail.includes(r))
  const controls = visiting && <>
    {!end && !mail.includes(visiting) ? <button onClick={() => perform({ type: 'take', from: visiting.id })}><MailOpen size={16}/>收下信件</button> :
      <button onClick={() => visit(end ? null : next)}><MapPin size={15}/>{!end && next ? '去找' + next.name : '返回岛上'}</button>}
    <button onClick={() => bag()}><Mail size={16}/>{end ? '回看信件' : `邮袋 ${mail.length}/3`}{mail.length > 0 && !end && ' · 传阅或寄出'}</button>
  </>
  const thread = visiting && islandThread(save, visiting)
  const { nickname, provider, memory, reading } = data
  const showThoughts = readingSettings(reading).showThoughts
  return <>
    {visiting ? <Conversation c={{ ...islandCharacter(visiting), image: portraits[visiting.id] }} thread={thread}
      data={{ nickname, provider, memory, reading }} world={{ name: '回灯岛', actions: controls, suggestions: sceneSuggestions(thread.messages.at(-1)?.scene) }} back={() => visit()}
      {...{ modal, models, currentModel, drafts, savingPaused, saveReading }}
      update={messages => change(current => ({ ...current, chats: { ...current.chats, [visiting.id]: messages } }))}/> :
      <Overview {...{ save, visit, bag, toggle, collapsed, savingPaused, showThoughts, userWorlds, openWorld, createWorld, importWorld, deleteWorld }} reset={() => setPanel({ kind: 'reset' })}/>}
    {panel?.kind === 'bag' && <Mailbag {...{ save, visit, perform, close }} focus={panel.focus} disabled={savingPaused}/>}
    {panel?.kind === 'reset' && <Dialog title="重新开始回灯岛？" close={close}>
      <p className="tip">会清除本轮岛上的三段私聊、信件和纪事，无法撤销。不会影响其他角色或世界。</p>
      <div className="actions"><button className="secondary" onClick={close}>取消</button>
        <button className="delete" disabled={savingPaused} onClick={() => change(newIsland)}>确认重新开始</button></div>
    </Dialog>}
  </>
}
