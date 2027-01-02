import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { roster } from './characters'
import { newScenario } from './scenarios'
import { configureStorage } from './storage'
import { Sidebar, MobileNav, Discover, tabIndexOf } from './discover'
import { Dialog, RolePreview, Editor, SettingsDialog, GroupEditor, ThreadDialog, DeleteRoleDialog, ReauthDialog, AndroidUpdateDialog } from './dialogs'
import { fetchAndroidLatest, getAndroidVersion, isAndroidApp } from './native-bridge.js'
import { Conversation } from './conversation'
import { Worlds } from './worlds'
import { AgentStudio } from './agent-studio.jsx'
import { CreateWorldDialog, ImportRoleToWorldDialog, ImportWorldDialog } from './world-dialogs'
import {
  applyServerWorldOps, createPreviewWorld, createServerWorld, deleteServerTemplate,
  deleteServerWorld, detectLegacyIndexedDb, fetchSync, fetchWorld, migrateLegacyToServer,
  saveServerPrefs, saveServerTemplate,
} from './world-api'
import { newIsland, islandPath, residents, chatId } from './island'
import { api, watchSession } from './session'
import { readingSettings } from './reading.js'
import { initBackRouter, navigateBack, navigateRoute, normalizeRoute, useBackOverlay } from './back-stack.js'
import { useMobileGestures } from './gestures.js'
import { useLivePortraitMap } from './live-portraits.jsx'
import { useTactileMotion } from './tactile.js'
import './style.css'
import './studio.css'
import './reading.css'
import './echo.css'
import './worlds.css'

function summaryToThread(w) {
  const isGroup = w.characterCount > 1
  const sole = w.castPreview?.[0]
  return {
    id: w.id,
    title: w.name,
    owner: !isGroup ? (sole?.templateId || sole?.id) : undefined,
    group: isGroup ? {
      name: w.name,
      scene: w.premise || '',
      ids: (w.castPreview || []).map(c => c.templateId || c.id),
    } : undefined,
    castPreview: w.castPreview || [],
    branch: w.legacyBranch || '',
    time: w.updatedAt || w.createdAt || Date.now(),
    messages: w.lastMessage
      ? [{ role: 'assistant', speaker: w.lastMessage.speaker, content: w.lastMessage.content }]
      : [],
  }
}

function worldToSummary(w) {
  const activeMsgs = w.messagesByScene?.[w.activeSceneId] || Object.values(w.messagesByScene || {})[0] || []
  const last = activeMsgs.at(-1)
  const msgCount = Object.values(w.messagesByScene || {}).reduce((acc, list) => acc + list.length, 0)
  return {
    id: w.id,
    name: w.name,
    genre: w.genre,
    premise: (w.premise || '').slice(0, 140),
    clock: w.clock,
    activeSceneId: w.activeSceneId,
    characterCount: w.characters?.length || 0,
    sceneCount: w.scenes?.length || 0,
    messageCount: msgCount,
    castPreview: (w.characters || []).slice(0, 4).map(c => ({
      id: c.id, name: c.name, image: c.image, position: c.position, kind: c.kind, templateId: c.templateId,
    })),
    lastMessage: last ? { content: last.content, speaker: last.speaker, createdAt: last.createdAt } : null,
    legacyBranch: w.scenes?.[0]?.legacyBranch || '',
    legacySourceId: w.legacySourceId || '',
    messageCount: Number(w.messageCount) || 0,
    sceneCount: Number(w.sceneCount) || 1,
    revision: w.revision,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt || Date.now(),
  }
}

function snapshotToAppData(snap) {
  const p = snap?.prefs || {}
  const worldsList = Array.isArray(snap?.worlds) ? snap.worlds : []
  return {
    nickname: p.nickname || '漫游者',
    provider: p.provider || '',
    memory: p.memory || 16,
    memoryProvider: p.memoryProvider || '',
    promptProvider: p.promptProvider || '',
    imageProvider: p.imageProvider || '',
    vectorProvider: p.vectorProvider || '',
    autoMemory: Boolean(p.autoMemory),
    autoArt: Boolean(p.autoArt),
    artStyle: p.artStyle || '日系动画，细腻光影，电影感构图',
    threshold: p.threshold || 24,
    favorites: Array.isArray(p.favorites) ? p.favorites : [],
    reading: p.reading || {},
    worlds: { huideng: p.huideng && p.huideng.run ? p.huideng : null },
    custom: Array.isArray(snap?.templates) ? snap.templates : [],
    worldSummaries: worldsList,
    threads: worldsList.map(summaryToThread),
    prefsRevision: p.revision || 1,
    quotas: snap?.quotas || null,
    usage: snap?.usage || null,
  }
}

function parseWorldRoute(route) {
  if (route.startsWith('world/')) return route.slice(6)
  if (route.startsWith('chat/')) return route.slice(5)
  return ''
}

function App({ initialSnap, initialModels, user }) {
  const [data, setData] = useState(() => snapshotToAppData(initialSnap))
  const latest = useRef(data)
  latest.current = data
  const [models, setModels] = useState(initialModels)
  const [path, setPath] = useState(() => normalizeRoute(location.hash))
  const pathRef = useRef(path)
  pathRef.current = path
  const [dialog, setDialog] = useState(null)
  const [reauthNeeded, setReauthNeeded] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [mobile, setMobile] = useState(false)
  const [toast, setToast] = useState('')
  const [legacyInfo, setLegacyInfo] = useState(null)
  const [legacyDismissed, setLegacyDismissed] = useState(() => {
    try { return sessionStorage.getItem(`echo.legacy.dismiss.${user.id}`) === '1' } catch { return false }
  })
  const [migrating, setMigrating] = useState(false)
  const [androidUpdate, setAndroidUpdate] = useState(null)

  useEffect(() => {
    if (!isAndroidApp()) return
    const local = getAndroidVersion()
    if (!local) return
    let active = true
    fetchAndroidLatest().then(remote => {
      if (!active || !remote?.available || remote.versionCode <= local.versionCode) return
      let dismissed = 0
      try { dismissed = Number(localStorage.getItem('echo.android.update.dismissed') || 0) } catch { /* ignore */ }
      if (remote.force || dismissed !== remote.versionCode) {
        setAndroidUpdate({ update: remote, localVersion: local })
      }
    })
    return () => { active = false }
  }, [])

  const appRef = useRef(null)
  const queryRef = useRef(null)
  const previous = useRef(null)
  const fromRole = useRef(null)
  const [views] = useState(() => new Map())
  const [drafts] = useState(() => new Map())
  const [previews] = useState(() => new Map())
  const [mountKeys] = useState(() => new Map())
  const [worldCache, setWorldCache] = useState(() => {
    const map = new Map()
    if (initialSnap?.activeWorld) map.set(initialSnap.activeWorld.id, initialSnap.activeWorld)
    return map
  })
  const [activeSceneByWorld, setActiveSceneByWorld] = useState({})
  const [loadingWorldId, setLoadingWorldId] = useState('')
  const [searchHit, setSearchHit] = useState(null)

  const characters = useMemo(() => [...data.custom, ...roster], [data.custom])
  const currentWorldId = parseWorldRoute(path)
  const activeWorld = currentWorldId ? (worldCache.get(currentWorldId) || previews.get(currentWorldId) || null) : null
  const [emptyIsland] = useState(newIsland)
  const island = data.worlds?.huideng || emptyIsland
  const visiting = residents.find(r => path === islandPath(r.id))
  const page = currentWorldId ? 'chat' : visiting ? 'worlds' : ['chats', 'mine', 'favorites', 'groups', 'worlds', 'agent'].includes(path) ? path : 'home'

  const applySyncSnap = useCallback(snap => {
    const next = snapshotToAppData(snap)
    latest.current = next
    setData(next)
    if (snap?.activeWorld) {
      setWorldCache(old => {
        const m = new Map(old)
        m.set(snap.activeWorld.id, snap.activeWorld)
        return m
      })
    }
  }, [])

  const upsertWorldState = useCallback(world => {
    if (!world?.id) return
    setWorldCache(old => {
      const m = new Map(old)
      m.set(world.id, world)
      return m
    })
    const summary = worldToSummary(world)
    setData(old => {
      const others = old.worldSummaries.filter(w => w.id !== world.id)
      const worldSummaries = [summary, ...others]
      return { ...old, worldSummaries, threads: worldSummaries.map(summaryToThread) }
    })
  }, [])

  const refreshFromServer = useCallback(async (forceWorldId = '') => {
    if (document.querySelector('.room[aria-busy=true],dialog[open][data-dirty]')) return
    const wid = forceWorldId || parseWorldRoute(pathRef.current)
    const loadId = wid && !wid.startsWith('preview-') ? wid : ''
    try {
      const snap = await fetchSync(loadId)
      applySyncSnap(snap)
    } catch { /* silent background sync */ }
  }, [applySyncSnap])

  // Load full world when navigating to world/<id>
  useEffect(() => {
    if (!currentWorldId || currentWorldId.startsWith('preview-')) return
    let cancelled = false
    if (!worldCache.has(currentWorldId)) setLoadingWorldId(currentWorldId)
    fetchWorld(currentWorldId).then(w => {
      if (cancelled) return
      upsertWorldState(w)
      setLoadingWorldId('')
    }).catch(err => {
      if (cancelled) return
      setLoadingWorldId('')
      if (err?.status === 404) {
        setToast('该世界已不存在或已被删除。')
        go('worlds')
      } else {
        setToast(err.message || '读取世界失败，请重试。')
      }
    })
    return () => { cancelled = true }
  }, [currentWorldId])

  // Cross-device auto-sync on focus / visibilitychange
  useEffect(() => {
    const onFocus = () => refreshFromServer()
    const onVis = () => { if (document.visibilityState === 'visible') refreshFromServer() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [refreshFromServer])

  // Detect unmigrated legacy IndexedDB data once on startup
  useEffect(() => {
    let cancelled = false
    detectLegacyIndexedDb(user).then(found => {
      if (!cancelled && found) {
        // Check if already migrated (all legacy threads present by legacySourceId)
        const existingSources = new Set((latest.current.worldSummaries || []).map(w => w.legacySourceId).filter(Boolean))
        const legacyThreads = found.bundle?.state?.threads || []
        const unmigratedCount = legacyThreads.filter(t => t?.id && !existingSources.has(t.id)).length
        if (unmigratedCount > 0 || (found.customCount > 0 && latest.current.custom.length === 0) || (found.hasHuideng && !latest.current.worlds?.huideng)) {
          setLegacyInfo({ ...found, unmigratedCount })
        }
      }
    })
    return () => { cancelled = true }
  }, [user])

  // Touch press feedback (cancels immediately when the finger begins scrolling)
  useEffect(() => {
    let pressed = null
    let startX = 0, startY = 0
    const release = () => { if (pressed) delete pressed.dataset.pressed; pressed = null }
    const down = e => {
      release()
      if (!e.isPrimary || e.pointerType === 'mouse' || e.button !== 0) return
      pressed = e.target.closest('button:enabled:not(.backdrop)')
      if (pressed) {
        startX = e.clientX
        startY = e.clientY
        pressed.dataset.pressed = 'true'
      }
    }
    const move = e => {
      if (!pressed || !e.isPrimary) return
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) release()
    }
    const events = ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointermove', move, { capture: true, passive: true })
    events.forEach(type => window.addEventListener(type, release))
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointermove', move, true)
      events.forEach(type => window.removeEventListener(type, release))
      release()
    }
  }, [])

  const main = useRef(null)
  const lastPage = useRef(page)
  useLayoutEffect(() => {
    const from = lastPage.current
    lastPage.current = page
    if (from === page && page !== 'chat' && page !== 'worlds') return
    const view = main.current?.firstElementChild
    if (!view) return
    const forward = visiting || page === 'chat' || (from !== 'chat' && tabIndexOf(page) > tabIndexOf(from))
    view.style.setProperty('--enter-x', forward ? '1' : '-1')
    view.classList.add('page-enter')
  }, [page, path])

  const currentModel = models.find(m => m.purpose === 'text' && m.id === data.provider)
  const liveManifest = useLivePortraitMap()
  const livePortraits = liveManifest.live
  const portraitLayers = liveManifest.layers
  const livePaused = Boolean(dialog || reauthNeeded || androidUpdate || mobile)

  useTactileMotion(appRef)
  useBackOverlay(mobile, () => setMobile(false))
  useMobileGestures({
    appRef,
    mainRef: main,
    page,
    enabled: !currentWorldId && !visiting && page !== 'agent' && !dialog && !reauthNeeded && !androidUpdate,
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
      if (!document.querySelector('dialog[open][data-dirty],.room[aria-busy=true]')) return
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

  useEffect(() => {
    document.title = `${activeWorld?.name || visiting?.name || (page === 'worlds' ? '我的世界' : page === 'agent' ? 'Agent 创作台' : '角色聊天')} · Echo`
  }, [activeWorld, visiting, page])

  useEffect(() => watchSession(user.id, event => {
    if (event.type === 'logout' || event.type === 'switched') hardLock()
    else if (event.type === 'expired') setReauthNeeded(true)
    else if (event.type === 'unlocked') setReauthNeeded(false)
  }), [user.id])

  async function savePrefs(patch) {
    setData(old => ({
      ...old,
      ...patch,
      ...(patch.huideng !== undefined ? { worlds: { ...old.worlds, huideng: patch.huideng } } : {}),
    }))
    try {
      const saved = await saveServerPrefs(patch)
      setData(old => ({
        ...old,
        nickname: saved.nickname,
        provider: saved.provider,
        memory: saved.memory,
        memoryProvider: saved.memoryProvider,
        promptProvider: saved.promptProvider,
        imageProvider: saved.imageProvider,
        vectorProvider: saved.vectorProvider,
        autoMemory: saved.autoMemory,
        autoArt: saved.autoArt,
        artStyle: saved.artStyle,
        threshold: saved.threshold,
        favorites: saved.favorites,
        reading: saved.reading,
        worlds: { huideng: saved.huideng?.run ? saved.huideng : null },
        prefsRevision: saved.revision,
      }))
    } catch (err) {
      setToast(err.message || '保存设置失败，请重试。')
    }
  }

  function updateIsland(change) {
    const before = latest.current.worlds?.huideng || emptyIsland
    if (before.run !== island.run) return
    const next = change(before)
    if (next === before) return
    if (next.run !== before.run) residents.forEach(r => drafts.delete(chatId(before, r.id)))
    savePrefs({ huideng: next })
  }

  function go(route, hit = null) {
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

  function openWorld(id, query) {
    if (page !== 'chat') { previous.current = page; fromRole.current = null }
    go(`world/${id}`, query ? { id, query } : null)
  }

  const openThread = openWorld

  function back() {
    const fallback = fromRole.current?.id === currentWorldId
      ? fromRole.current.returnTo
      : (previous.current || 'worlds')
    goBack(fallback)
  }

  // Decision #1: Opening a role resumes existing default world if present;
  // opening fresh enters preview-only (zero DB write until first message!).
  function openChat(c, fresh = false) {
    const emptyPreview = [...previews.values()].find(w => w.templateId === c.id)
    const existing = latest.current.worldSummaries.find(w =>
      w.characterCount === 1 && (w.castPreview?.[0]?.templateId === c.id || w.castPreview?.[0]?.id === c.id),
    )
    if (!fresh && existing && !drafts.get(emptyPreview?.activeSceneId)?.text) {
      return openWorld(existing.id)
    }
    const previewWorld = emptyPreview || createPreviewWorld(c)
    previews.set(previewWorld.id, previewWorld)
    openWorld(previewWorld.id)
  }

  async function ensureWorldPersisted(previewWorld) {
    if (!previewWorld?.previewOnly) return previewWorld
    const ch = previewWorld.characters[0]
    const sc = previewWorld.scenes[0]
    const openingMsgs = (previewWorld.messagesByScene?.[sc.id] || []).map(m => ({
      role: m.role, author: ch.name, speaker: ch.name, content: m.content, opening: true,
    }))
    const created = await createServerWorld({
      name: previewWorld.name,
      genre: previewWorld.genre,
      premise: previewWorld.premise,
      rules: previewWorld.rules,
      characters: [{
        templateId: ch.templateId || ch.id,
        name: ch.name,
        subtitle: ch.subtitle,
        image: ch.image,
        position: ch.position,
        appearance: ch.appearance,
        persona: ch.persona,
        greeting: ch.greeting,
        voiceSamples: ch.voiceSamples,
      }],
      scenes: [{
        title: sc.title,
        location: sc.location,
        description: sc.description,
        kind: 'dynamic',
        present: [ch.name],
        messages: openingMsgs,
      }],
    })
    previews.delete(previewWorld.id)
    const stableKey = mountKeys.get(previewWorld.id) || previewWorld.id
    mountKeys.set(created.id, stableKey)
    upsertWorldState(created)
    // Seamlessly replace URL hash from preview-<uuid> to real world/<id> without breaking scroll or stream
    const nextRoute = `world/${created.id}`
    history.replaceState({ ...(history.state || {}), echoRoute: nextRoute }, '', `${location.pathname}${location.search}#${nextRoute}`)
    setPath(nextRoute)
    return created
  }

  async function startScenario(script) {
    const t = newScenario(script)
    const cast = script.cast.map(({ character }) => ({
      templateId: character.id,
      name: character.name,
      subtitle: character.subtitle || '',
      image: character.image,
      position: character.position,
      appearance: character.appearance || '',
      persona: character.persona,
      greeting: character.greeting || '',
    }))
    const initialMsgs = (t.messages || []).map(m => ({
      role: m.role,
      author: m.speaker || '',
      speaker: m.speaker || '',
      content: m.content,
      opening: Boolean(m.opening),
    }))
    try {
      const created = await createServerWorld({
        name: script.name,
        genre: script.genre || '群聊剧本',
        premise: script.scene || '',
        characters: cast,
        scenes: [{
          title: script.name,
          location: script.name,
          description: script.scene || '',
          kind: 'dynamic',
          present: cast.map(c => c.name),
          messages: initialMsgs,
        }],
      })
      upsertWorldState(created)
      if (currentWorldId) fromRole.current = { id: created.id, returnTo: path }
      openWorld(created.id)
    } catch (err) {
      setToast(err.message || '开启剧本失败，请重试。')
    }
  }

  async function saveGroup(group) {
    const cast = (group.ids || [])
      .map(id => characters.find(c => c.id === id))
      .filter(Boolean)
      .map(c => ({
        templateId: c.id,
        name: c.name,
        subtitle: c.subtitle || '',
        image: c.image,
        position: c.position,
        appearance: c.appearance || '',
        persona: c.persona,
        greeting: c.greeting || '',
      }))
    if (cast.length < 2) throw new Error('请至少选择两位角色。')
    const created = await createServerWorld({
      name: group.name,
      genre: '多人世界',
      premise: group.scene || '',
      characters: cast,
      scenes: [{
        title: group.name,
        location: group.name,
        description: group.scene || '',
        kind: 'dynamic',
        present: cast.map(c => c.name),
        messages: [],
      }],
    })
    upsertWorldState(created)
    close()
    openWorld(created.id)
    return true
  }

  function favorite(id) {
    const cur = latest.current.favorites
    savePrefs({ favorites: cur.includes(id) ? cur.filter(k => k !== id) : [id, ...cur] })
  }

  async function editCustomRole(c) {
    const saved = await saveServerTemplate(c)
    setData(old => ({ ...old, custom: [saved, ...old.custom.filter(item => item.id !== saved.id)] }))
    if (!dialog?.c) openChat(saved)
    close()
    return true
  }

  async function removeDialogTarget() {
    const id = dialog.id
    if (dialog.kind === 'deleteRole') {
      await deleteServerTemplate(id)
      setData(old => ({
        ...old,
        custom: old.custom.filter(c => c.id !== id),
        favorites: old.favorites.filter(k => k !== id),
      }))
      savePrefs({ favorites: latest.current.favorites.filter(k => k !== id) })
      go('mine')
    } else {
      await handleDeleteWorld(id, { throwOnError: true })
    }
  }

  async function handleDeleteWorld(worldId, { throwOnError = false } = {}) {
    try {
      await deleteServerWorld(worldId)
      setWorldCache(old => { const m = new Map(old); m.delete(worldId); return m })
      setData(old => {
        const worldSummaries = old.worldSummaries.filter(w => w.id !== worldId)
        return { ...old, worldSummaries, threads: worldSummaries.map(summaryToThread) }
      })
      if (currentWorldId === worldId) go('worlds')
      else setDialog(null)
    } catch (err) {
      if (throwOnError) throw err
      setToast(err.message || '删除世界失败。')
    }
  }

  async function handleRenameWorld(worldId, title) {
    if (!title) return
    const res = await applyServerWorldOps(worldId, [{ op: 'update_world', data: { name: title } }])
    upsertWorldState(res.world)
    close()
  }

  async function handleSwitchScene(worldId, sceneId) {
    setActiveSceneByWorld(old => ({ ...old, [worldId]: sceneId }))
    if (worldId && !worldId.startsWith('preview-')) {
      try {
        const res = await applyServerWorldOps(worldId, [{ op: 'update_world', data: { activeSceneId: sceneId } }])
        upsertWorldState(res.world)
      } catch { /* keep local switch even if transient network fails */ }
    }
  }

  async function handleMigrateLegacy() {
    if (!legacyInfo?.bundle || migrating) return ''
    setMigrating(true)
    try {
      const res = await migrateLegacyToServer(legacyInfo.bundle)
      applySyncSnap(res.snapshot)
      setLegacyInfo(null)
      const msg = `迁移完成：已导入 ${res.imported.worlds} 个世界、${res.imported.templates} 个自建角色、${res.imported.art} 张图片。`
      setToast(msg)
      return msg
    } catch (err) {
      setToast(err.message || '旧记录迁移失败，请稍后重试。')
      throw err
    } finally {
      setMigrating(false)
    }
  }

  const close = () => setDialog(null)
  const modal = d => { setMobile(false); setDialog(d) }
  const toggle = () => mobile || matchMedia('(max-width: 780px)').matches ? setMobile(v => !v) : setCollapsed(v => !v)
  const common = { page, data, go, characters, modal, openChat, openThread, favorite, toggle, collapsed }
  const deletingRole = dialog?.kind === 'deleteRole'
  const showLegacyBanner = Boolean(legacyInfo && !legacyDismissed)

  return <div ref={appRef} className={`app ${collapsed ? 'collapsed' : ''} ${mobile ? 'menu-open' : ''}`}>
    <div className="app-atmosphere" aria-hidden="true">
      <div className="app-aurora"/>
      <div className="app-grain"/>
    </div>
    <Sidebar {...common} current={currentWorldId} mobile={mobile}/>
    <main ref={main}>
      {currentWorldId ? (
        activeWorld ? <Conversation
          key={mountKeys.get(activeWorld.id) || activeWorld.id}
          worldData={activeWorld}
          activeSceneId={activeSceneByWorld[activeWorld.id] || activeWorld.activeSceneId}
          onSwitchScene={sid => handleSwitchScene(activeWorld.id, sid)}
          onWorldUpdated={upsertWorldState}
          onEnsureWorldPersisted={ensureWorldPersisted}
          onDeleteWorld={handleDeleteWorld}
          onRefreshWorld={wid => refreshFromServer(wid)}
          libraryCharacters={characters}
          searchQuery={searchHit?.id === activeWorld.id ? searchHit.query : ''}
          clearSearch={() => setSearchHit(null)}
          {...{ data, currentModel, favorite, modal, models, drafts, back, startScenario }}
          saveReading={reading => savePrefs({ reading })}
          newChat={() => {
            const firstChar = activeWorld.characters?.[0]
            if (firstChar) {
              const tpl = characters.find(ch => ch.id === firstChar.templateId) || firstChar
              openChat(tpl, true)
            } else modal({ kind: 'createWorld' })
          }}
        /> : <div className="empty startup" role="status">
          <h3>{loadingWorldId ? '正在载入世界…' : '正在同步…'}</h3>
          <button type="button" className="secondary" onClick={() => go('worlds')}>返回我的世界</button>
        </div>
      ) : page === 'agent' ? <AgentStudio
        data={data}
        currentModel={currentModel}
        characters={characters}
        openChat={openChat}
        openWorld={openWorld}
        go={go}
        modal={modal}
        toggle={toggle}
        collapsed={collapsed}
        onTemplateSaved={tpl => {
          if (!tpl?.id) return
          setData(old => ({ ...old, custom: [tpl, ...old.custom.filter(item => item.id !== tpl.id)] }))
        }}
        onWorldCreated={w => upsertWorldState(w)}
      /> : page === 'worlds' ? <Worlds
        key={island.run + path}
        save={island}
        change={updateIsland}
        savingPaused={false}
        userWorlds={data.worldSummaries}
        openWorld={openWorld}
        createWorld={() => modal({ kind: 'createWorld' })}
        importWorld={() => modal({ kind: 'importWorld' })}
        deleteWorld={handleDeleteWorld}
        {...{ visiting, go, goBack, modal, data, models, currentModel, drafts, toggle, collapsed }}
        saveReading={reading => savePrefs({ reading })}
      /> : <Discover key={page} {...common} views={views} queryRef={queryRef} startScenario={startScenario} livePortraits={livePortraits} portraitLayers={portraitLayers} livePaused={livePaused}/>}
      {!currentWorldId && !visiting && page !== 'agent' && <MobileNav page={page} go={go}/>}
    </main>

    {showLegacyBanner && !currentWorldId && <div role="region" className="legacy-banner" aria-label="同步旧版记录">
      <span>检测到本机浏览器存有旧版记录（{legacyInfo.threadCount} 段对话{legacyInfo.artCount ? `、${legacyInfo.artCount} 张图` : ''}），一键同步到服务器即可跨设备续聊。</span>
      <div className="legacy-banner-actions">
        <button type="button" className="primary" disabled={migrating} onClick={handleMigrateLegacy}>{migrating ? '同步中…' : '立即同步'}</button>
        <button type="button" className="text-btn" disabled={migrating} onClick={() => {
          setLegacyDismissed(true)
          try { sessionStorage.setItem(`echo.legacy.dismiss.${user.id}`, '1') } catch { /* ignore */ }
        }}>暂不</button>
      </div>
    </div>}

    {toast && <div role="status" className="toast">
      <span>{toast}</span>
      <button type="button" onClick={() => setToast('')}>知道了</button>
    </div>}

    {dialog?.kind === 'preview' && <RolePreview c={dialog.c} origin={dialog.origin} liveSrc={livePortraits[dialog.c.id]} layer={portraitLayers[dialog.c.id]} {...{ favorite, openChat, close }}
      favorites={data.favorites}
      hasWorlds={data.worldSummaries.length > 0}
      onImportToWorld={c => modal({ kind: 'importRole', c })}
      returning={data.threads.some(t => t.owner === dialog.c.id)}/>}
    {dialog?.kind === 'createWorld' && <CreateWorldDialog characters={characters} close={close} onCreated={w => { upsertWorldState(w); openWorld(w.id) }}/>}
    {dialog?.kind === 'importWorld' && <ImportWorldDialog close={close} onImported={w => { upsertWorldState(w); openWorld(w.id) }}/>}
    {dialog?.kind === 'importRole' && <ImportRoleToWorldDialog character={dialog.c} worlds={data.worldSummaries} close={close} onImported={w => {
      upsertWorldState(w)
      setToast(`已将「${dialog.c.name}」导入到世界「${w.name}」。`)
    }}/>}
    {dialog?.kind === 'edit' && <Editor existing={dialog.c} submit={editCustomRole} close={close}
      remove={() => modal({ kind: 'deleteRole', id: dialog.c.id })}/>}
    {dialog?.kind === 'group' && <GroupEditor existing={dialog.group} characters={characters} custom={data.custom} close={close} submit={saveGroup}/>}
    {dialog?.kind === 'settings' && <SettingsDialog
      {...{ data, models, setModels, currentModel, close, user }}
      storageInfo={{ quotas: data.quotas, usage: data.usage }}
      legacyInfo={legacyInfo}
      onMigrateLegacy={handleMigrateLegacy}
      submit={value => { savePrefs(value); close() }}
      onImportBackup={snap => {
        if (snap) applySyncSnap(snap)
        setWorldCache(new Map())
      }}/>}
    {reauthNeeded && <ReauthDialog user={user} onSwitchAccount={hardLock} onUnlocked={async () => {
      setReauthNeeded(false)
      try {
        const [mRes, snap] = await Promise.all([api('/api/models', { cache: 'no-store' }), fetchSync(parseWorldRoute(pathRef.current))])
        if (mRes.ok) setModels(await mRes.json())
        if (snap) applySyncSnap(snap)
      } catch { /* ignore transient error */ }
    }}/>}
    {['deleteThread', 'rename'].includes(dialog?.kind) && <ThreadDialog
      thread={data.threads.find(t => t.id === dialog.id)} characters={characters} close={close} remove={removeDialogTarget}
      showThoughts={readingSettings(data.reading).showThoughts}
      rename={dialog.kind === 'rename' ? title => handleRenameWorld(dialog.id, title) : null}/>}
    {deletingRole && <DeleteRoleDialog close={close} remove={removeDialogTarget}/>}
    {androidUpdate && <AndroidUpdateDialog update={androidUpdate.update} localVersion={androidUpdate.localVersion} close={() => setAndroidUpdate(null)}/>}
  </div>
}

const root = createRoot(document.getElementById('root'))
function hardLock() {
  root.unmount()
  document.title = '登录 · Echo'
  location.replace('/')
}
function startupError(title, detail, alternative) {
  root.render(<div className="empty startup" role="alert">
    <img src="/echo.svg" alt="Echo" width="52" height="52"/><h3>{title}</h3>
    <p className="tip">{detail}</p>
    {alternative && <a className="primary" href={alternative} referrerPolicy="no-referrer">打开新版 Echo · 4318</a>}
    <button className={alternative ? 'text-btn' : 'primary'} onClick={() => location.reload()}>重新加载</button>
  </div>)
}
async function start() {
  let user, initialModels, initialSnap
  try {
    const sessionRes = await fetch('/api/session', { cache: 'no-store', redirect: 'error' })
    if (sessionRes.headers.get('X-Echo-API') !== '3') {
      if (location.hostname === '127.0.0.1' && location.port === '4317') {
        return startupError('这里仍是旧版 Echo',
          '请双击项目中的 Start-Echo.cmd 启动新版。新版运行在 4318 时，可点下方按钮进入。两个端口的记录分开保存，原有对话不会被覆盖。',
          'http://127.0.0.1:4318/')
      }
      return startupError('请重启 Echo 服务', '请在部署主机上更新并重启 Echo，确认新版登录系统已启用。原有对话未改动。')
    }
    if (!sessionRes.ok) throw Error()
    const state = await sessionRes.json()
    if (!state.authenticated || !state.user) return hardLock()
    user = state.user
    configureStorage(user)
    const initialRoute = normalizeRoute(location.hash)
    const initialWorldId = parseWorldRoute(initialRoute)
    const [mRes, snap] = await Promise.all([
      api('/api/models', { cache: 'no-store' }),
      fetchSync(initialWorldId && !initialWorldId.startsWith('preview-') ? initialWorldId : ''),
    ])
    if (mRes.status === 401) return hardLock()
    if (!mRes.ok) throw Error()
    initialModels = await mRes.json()
    initialSnap = snap
  } catch {
    return startupError('无法连接 Echo 服务', '请确认 Echo 已启动并保持网络畅通，再重新加载页面。')
  }
  root.render(<App initialSnap={initialSnap} initialModels={initialModels} user={user}/>)
}
start()
