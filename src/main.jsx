import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { roster } from './characters'
import { newScenario } from './scenarios'
import { load, saveChanges, newThread, chatProfile, configureStorage } from './storage'
import { branchThread } from './story'
import { Sidebar, MobileNav, Discover, tabIndexOf } from './discover'
import { Dialog, RolePreview, Editor, SettingsDialog, GroupEditor, ThreadDialog, ReauthDialog, allowDiscard } from './dialogs'
import { Conversation } from './conversation'
import { Worlds } from './worlds'
import { newIsland, islandPath, residents, chatId } from './island'
import { api, watchSession } from './session'
import { readingSettings } from './reading.js'
import { initBackRouter, navigateBack, navigateRoute, normalizeRoute, useBackOverlay } from './back-stack.js'
import { useMobileGestures } from './gestures.js'
import './style.css'
import './studio.css'
import './reading.css'
import './echo.css'
import './worlds.css'

function App({initial,initialModels,user}) {
  const [data, setData] = useState(initial)
  const latest = useRef(data)
  const [models, setModels] = useState(initialModels)
  const [path, setPath] = useState(() => normalizeRoute(location.hash))
  const pathRef = useRef(path)
  pathRef.current = path
  const [dialog, setDialog] = useState(null)
  const [reauthNeeded, setReauthNeeded] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [mobile, setMobile] = useState(false)
  const [storageWarning, warn] = useState(false)
  const appRef = useRef(null)
  const queryRef = useRef(null)
  const previous = useRef(null)
  const fromRole = useRef(null)
  // Navigation state is local to this tab. Unsent text never goes into chat history.
  const [views] = useState(() => new Map())
  const [drafts] = useState(() => new Map())
  const characters = useMemo(() => [...data.custom, ...roster], [data.custom])
  const [previews] = useState(() => new Map())
  const [searchHit, setSearchHit] = useState(null)
  const channel = useRef(null)
  const refresh = useRef(null)
  const remoteRevision = useRef(0)
  const pending = useRef(0)
  const blocked = useRef(false)
  const thread = data.threads.find(t => 'chat/'+t.id === path) || previews.get(path.slice(5))
  const active = thread && chatProfile(thread,characters)
  const [emptyIsland] = useState(newIsland)
  const island = data.worlds?.huideng || emptyIsland
  const visiting = residents.find(r => path===islandPath(r.id))
  const page = active ? 'chat' : visiting ? 'worlds' : ['chats','mine','favorites','groups','worlds'].includes(path) ? path : 'home'
  // Android may defer :active until touchend. Reflect the actual press without
  // forcing React renders, and clear it when a scroll or a drag takes over.
  useEffect(() => {
    let pressed
    const release = () => {
      if (pressed) delete pressed.dataset.pressed
      pressed = null
    }
    const down = e => {
      release()
      if (!e.isPrimary || e.pointerType === 'mouse' || e.button !== 0) return
      pressed = e.target.closest('button:enabled:not(.backdrop)')
      if (pressed) pressed.dataset.pressed = 'true'
    }
    const events = ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']
    document.addEventListener('pointerdown', down, true)
    events.forEach(type => window.addEventListener(type, release))
    return () => {
      document.removeEventListener('pointerdown', down, true)
      events.forEach(type => window.removeEventListener(type, release))
      release()
    }
  }, [])

  const main = useRef(null)
  const lastPage = useRef(page)
  // The nav stays mounted. Animate only the new keyed view, never a live copy
  // of the departing conversation or any of its network/storage effects.
  useLayoutEffect(() => {
    const from = lastPage.current
    lastPage.current = page
    if (from === page && page !== 'chat' && page !== 'worlds') return
    const view = main.current.firstElementChild
    const forward = visiting || page === 'chat' || (from !== 'chat' && tabIndexOf(page) > tabIndexOf(from))
    view.style.setProperty('--enter-x', forward ? '1' : '-1')
    view.classList.add('page-enter')
  }, [page, path])
  const currentModel = models.find(m => m.purpose === 'text' && m.id === data.provider)

  useBackOverlay(mobile, () => setMobile(false))
  useMobileGestures({
    appRef,
    mainRef: main,
    page,
    enabled: !active && !visiting && !dialog && !reauthNeeded,
    mobileOpen: mobile,
    setMobile,
    onSwitchTab: target => go(target),
  })

  useEffect(() => {
    const unlisten = initBackRouter(next => {
      setPath(next)
      setMobile(false)
      setDialog(null)
    })
    const leaving = e => {
      if (!document.querySelector('dialog[open][data-dirty],.room[aria-busy=true]') && !pending.current && !blocked.current) return
      e.preventDefault(); e.returnValue = ''
    }
    window.addEventListener('beforeunload', leaving)
    const keys = e => {
      if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open],[aria-modal=true]')) return
      if (e.key === 'Escape') setMobile(false)
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && queryRef.current && !e.target.matches('input,textarea,select')) {
        e.preventDefault(); setMobile(false); queryRef.current.focus(); queryRef.current.select()
      }
    }
    window.addEventListener('keydown', keys)
    return () => { unlisten(); window.removeEventListener('beforeunload', leaving); window.removeEventListener('keydown', keys) }
  }, [])
  useEffect(() => { document.title = `${active?.name || visiting?.name || (page==='worlds'?'回灯岛':'角色聊天')} · Echo` }, [active,visiting,page])

  useEffect(() => watchSession(user.id, event => {
    if (event.type === 'logout' || event.type === 'switched') hardLock()
    else if (event.type === 'expired') setReauthNeeded(true)
    else if (event.type === 'unlocked') setReauthNeeded(false)
  }), [user.id])

  useEffect(() => {
    if (!('BroadcastChannel' in window)) return
    const bus = new BroadcastChannel(`echo.updates.${user.id}`)
    channel.current = bus
    // Defer remote updates while the user is editing or the model is streaming.
    // Don't drop notifications: catch up when the form/room closes or regains focus.
    refresh.current = async () => {
      const idle = () => !pending.current && !blocked.current && !document.querySelector('.room[aria-busy=true],dialog[open]')
      if (!idle() || remoteRevision.current <= (latest.current.revision || 0)) return
      const snapshot = latest.current
      try {
        const next = await load()
        if (idle() && snapshot === latest.current && next.revision > (snapshot.revision || 0)) {
          latest.current = next; setData(next)
        }
      } catch { warn('读取其他页面的更新失败。') }
    }
    bus.onmessage = ({data:revision}) => {
      remoteRevision.current = Math.max(revision,remoteRevision.current)
      refresh.current()
    }
    window.addEventListener('focus',refresh.current)
    return () => { window.removeEventListener('focus',refresh.current); bus.close() }
  }, [])
  useEffect(() => { refresh.current?.() }, [path,dialog])

  function commit(change, removedThreads) {
    removedThreads?.forEach(id => { drafts.delete(id); previews.delete(id) })
    const before = latest.current
    const next = { ...before, ...change }
    latest.current = next
    setData(next)
    if (blocked.current) return
    pending.current++
    saveChanges(before,next,removedThreads).then(saved => {
      if (!blocked.current && latest.current === next) {
        // A favorite/settings write may have merged changes from another tab.
        // Keep the original base for a running reply so its next write still
        // detects a concurrent edit of the same conversation.
        if (saved.threads !== next.threads && document.querySelector('.room[aria-busy=true],dialog[open][data-dirty]')) {
          remoteRevision.current = Math.max(saved.revision,remoteRevision.current)
        } else { latest.current = saved; setData(saved) }
      }
      channel.current?.postMessage(saved.revision)
    }).catch(err => {
      blocked.current = true
      warn(err.cause==='conflict' ? '另一页已修改同一记录，已暂停保存。请先备份本页，再刷新。' : '写入失败，已暂停保存。请备份本页，检查存储空间后刷新。')
    }).finally(()=>{ pending.current--; refresh.current?.() })
  }
  function backup() {
    const link=document.createElement('a')
    link.download='Echo-文本备份.json'
    link.href=URL.createObjectURL(new Blob([JSON.stringify(latest.current)],{type:'application/json'}))
    link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),10000)
  }
  function updateIsland(change) {
    const worlds=latest.current.worlds
    const before=worlds?.huideng || emptyIsland
    if (blocked.current || before.run!==island.run) return
    const next=change(before)
    if (next===before) return
    if (next.run!==before.run) residents.forEach(r=>drafts.delete(chatId(before,r.id)))
    commit({worlds:{...worlds,huideng:next}})
  }
  function go(route, hit=null) {
    setSearchHit(hit)
    setMobile(false); setDialog(null)
    const target = navigateRoute(pathRef.current, route)
    setPath(target)
  }
  function goBack(fallback) {
    setSearchHit(null)
    setMobile(false); setDialog(null)
    const replaced = navigateBack(fallback)
    if (replaced !== null) setPath(replaced)
  }
  function openThread(id, query) {
    if (page !== 'chat') { previous.current = page; fromRole.current = null }
    go(`chat/${id}`,query ? {id,query} : null)
  }
  function addThread(t, changes) {
    commit({ ...changes, threads:[t, ...latest.current.threads] })
    openThread(t.id)
  }
  function startScenario(script) {
    const t = newScenario(script)
    if (thread) fromRole.current = { id:t.id, returnTo:path }
    addThread(t)
  }
  function back() {
    const fallback = fromRole.current?.id === thread.id
      ? fromRole.current.returnTo
      : (previous.current || (thread.group ? 'groups' : 'chats'))
    goBack(fallback)
  }
  function openChat(c, fresh = false) {
    const empty = [...previews.values()].find(t => t.owner === c.id)
    const recent = latest.current.threads.find(t => t.owner === c.id)
    if (!fresh && recent && !drafts.get(empty?.id)?.text) return openThread(recent.id)
    const t = empty || newThread(c)
    previews.set(t.id,t)
    openThread(t.id)
  }
  function update(messages, fields={}) {
    const { threads } = latest.current
    const found = threads.find(t => t.id === thread.id) || previews.get(thread.id)
    if (!found) return
    previews.delete(found.id)
    commit({ threads:[{ ...found, ...fields, messages:messages ?? found.messages, time:Date.now() }, ...threads.filter(t => t.id !== thread.id)] })
  }
  function branch(at) {
    addThread(branchThread(thread,at))
  }
  function saveGroup(group) {
    const { threads } = latest.current
    const old = threads.find(t => t.id === dialog.id)
    const t = { id:crypto.randomUUID(), messages:[], ...old, group, time:Date.now() }
    commit({ threads:[t, ...threads.filter(item => item.id !== t.id)] })
    close()
    openThread(t.id)
    return true
  }
  function favorite(id) {
    const { favorites } = latest.current
    commit({ favorites:favorites.includes(id) ? favorites.filter(k => k !== id) : [id, ...favorites] })
  }
  function edit(c) {
    const custom = [c, ...latest.current.custom.filter(item => item.id !== c.id)]
    commit({ custom })
    if (!dialog.c) openChat(c)
    close()
    return true
  }
  function remove() {
    const id = dialog.id
    const isRole = dialog.kind === 'deleteRole'
    if (isRole) {
      const removed=[...data.threads,...previews.values()].filter(t=>t.owner===id).map(t=>t.id)
      commit({ custom:data.custom.filter(c => c.id !== id), favorites:data.favorites.filter(k => k !== id),
        threads:data.threads.filter(t => t.owner !== id).map(t => t.group?.ids.includes(id)
          ? { ...t, group:{ ...t.group, ids:t.group.ids.filter(k => k !== id) } } : t) },removed)
      go('mine')
    } else {
      commit({ threads:data.threads.filter(t => t.id !== id) },[id])
      go(page === 'groups' || thread?.group ? 'groups' : 'chats')
    }
  }
  const close = () => setDialog(null)
  const modal = d => { setMobile(false); setDialog(d) }
  const toggle = () => mobile || matchMedia('(max-width: 780px)').matches ? setMobile(v => !v) : setCollapsed(v => !v)
  const common = { page, data, go, characters, modal, openChat, openThread, favorite, toggle, collapsed }
  const deletingRole = dialog?.kind === 'deleteRole'

  return <div ref={appRef} className={`app ${collapsed ? 'collapsed' : ''} ${mobile ? 'menu-open' : ''}`}>
    <Sidebar {...common} current={thread?.id} mobile={mobile}/>
    <main ref={main}>{active ? <Conversation key={thread.id} previewOnly={previews.has(thread.id)} savingPaused={blocked.current}
      searchQuery={searchHit?.id === thread.id ? searchHit.query : ''} clearSearch={() => setSearchHit(null)} {...{ thread, c:active, data, currentModel, update, favorite, modal, branch, models, drafts, back, startScenario }}
      saveReading={reading => commit({ reading })} newChat={() => openChat(active, true)}/> :
      page==='worlds' ? <Worlds key={island.run+path} save={island} change={updateIsland} savingPaused={blocked.current}
        {...{visiting,go,goBack,modal,data,models,currentModel,drafts,toggle,collapsed}} saveReading={reading => commit({reading})}/> :
      <Discover key={page} {...common} views={views} queryRef={queryRef} startScenario={startScenario}/>}
      {!active && !visiting && <MobileNav page={page} go={go}/>}
    </main>
    {storageWarning && <div role="alert" className="toast">{storageWarning} <button onClick={backup}>备份文本</button></div>}
    {dialog?.kind === 'preview' && <RolePreview c={dialog.c} origin={dialog.origin} {...{ favorite, openChat, close }} favorites={data.favorites}
      returning={data.threads.some(t => t.owner === dialog.c.id)}/>}
    {dialog?.kind === 'edit' && <Editor existing={dialog.c} submit={edit} close={close}
      remove={() => modal({ kind:'deleteRole', id:dialog.c.id })}/>}
    {dialog?.kind === 'group' && <GroupEditor existing={dialog.group} characters={characters} custom={data.custom} close={close} submit={saveGroup}/>}
    {dialog?.kind === 'settings' && <SettingsDialog {...{ data, models, setModels, currentModel, close, user }}
      submit={value => { commit(value); close() }}
      onImportBackup={restored => {
        blocked.current = false
        warn(false)
        latest.current = restored
        setData(restored)
        channel.current?.postMessage(restored.revision)
      }}/>}
    {reauthNeeded && <ReauthDialog user={user} onSwitchAccount={hardLock} onUnlocked={async () => {
      setReauthNeeded(false)
      try {
        const res = await api('/api/models', { cache: 'no-store' })
        if (res.ok) setModels(await res.json())
      } catch { /* ignore transient network error */ }
    }}/>}
    {['deleteThread','rename'].includes(dialog?.kind) && <ThreadDialog
      thread={data.threads.find(t=>t.id===dialog.id)} characters={characters} close={close} remove={remove}
      showThoughts={readingSettings(data.reading).showThoughts}
      rename={dialog.kind==='rename' ? title=>{
        commit({threads:latest.current.threads.map(t=>t.id===dialog.id?{...t,title}:t)})
        close()
      } : null}/>}
    {deletingRole && <Dialog title="删除角色？" close={close}>
      <p className="tip">这个角色及其单聊记录和图片将永久删除。角色会退出群聊，之前的群消息仍保留。</p>
      <div className="actions"><button className="secondary" onClick={close}>取消</button><button className="delete" onClick={remove}>确认删除</button></div>
    </Dialog>}
  </div>
}

const root=createRoot(document.getElementById('root'))
function hardLock() {
  root.unmount()
  document.title='登录 · Echo'
  location.replace('/')
}
function startupError(title,detail,alternative) {
  root.render(<div className="empty startup" role="alert">
    <img src="/echo.svg" alt="Echo" width="52" height="52"/><h3>{title}</h3>
    <p className="tip">{detail}</p>
    {alternative && <a className="primary" href={alternative} referrerPolicy="no-referrer">打开新版 Echo · 4318</a>}
    <button className={alternative?'text-btn':'primary'} onClick={()=>location.reload()}>重新加载</button>
  </div>)
}
async function start() {
  // A running Node process can serve a newer dist with the old model schema.
  // Refuse writes to that version before even migrating the local journal.
  let user, initialModels
  try {
    const sessionRes=await fetch('/api/session',{cache:'no-store',redirect:'error'})
    if (sessionRes.headers.get('X-Echo-API')!=='3') {
      if(location.hostname==='127.0.0.1' && location.port==='4317') {
        return startupError('这里仍是旧版 Echo',
          '请双击项目中的 Start-Echo.cmd 启动新版。新版运行在 4318 时，可点下方按钮进入。两个端口的记录分开保存，原有对话不会被覆盖。',
          'http://127.0.0.1:4318/')
      }
      return startupError('请重启 Echo 服务','请在部署主机上更新并重启 Echo，确认新版登录系统已启用。原有对话未改动。')
    }
    if (!sessionRes.ok) throw Error()
    const state=await sessionRes.json()
    if (!state.authenticated || !state.user) return hardLock()
    user=state.user
    configureStorage(user)
    const res=await api('/api/models',{cache:'no-store'})
    if (res.status===401) return hardLock()
    if(!res.ok) throw Error()
    initialModels=await res.json()
  } catch {
    return startupError('无法连接本地服务','请确认 Echo 已启动，再重新加载页面。')
  }
  try {
    const initial=await load()
    root.render(<App initial={initial} initialModels={initialModels} user={user}/>)
  } catch {
    startupError('无法打开本地数据库','请允许浏览器保存站点数据，检查可用空间后刷新。原有数据未覆盖。')
  }
}
start()
