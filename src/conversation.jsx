import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from './dialogs'
import { useDrawer } from './drawer'
import { useBackOverlay } from './back-stack.js'
import { useChatGestures } from './gestures.js'
import { triggerHaptic } from './native-bridge.js'
import { recipients, withAnswer, previousAnswer, messageHits } from './interactions'
import { Appearance } from './appearance'
import { readingSettings, readingStyle, samplePortrait, visibleScenery } from './reading.js'
import { SceneryLayer } from './scenery.jsx'
import {
  ArrowDown, ArrowUp, ArrowLeft, Palette, MessageCirclePlus, PanelRight, Pencil, Brain, Images,
  WandSparkles, BookOpen, Play, Scan, Trash2, X, Sparkles, CircleHelp, Clock3, SlidersHorizontal,
  Undo2, UsersRound, MapPin, Crown, Earth, Zap, RefreshCw,
} from 'lucide-react'
import { Portrait, HeartBtn, IconBtn, ScenarioCard } from './discover'
import { openingReplies, scenarioForRole } from './scenarios'
import { requestChat, historyForTurns, pictures, updateAlbum } from './storage'
import { ArtStudio, Journal } from './studio'
import {
  narrator, storyOf, direct, recall, recallWorldMemories, recallPublicMemories, narrate,
  compress, compressWorld, ensembleReply, compressionRange, worldCompressionRange,
  generate, changeOfScene, scenePrompt,
} from './story'
import {
  applyServerWorldOps, commitServerTurn, undoServerTurn, replaceServerLast,
  restoreServerVersion, listServerArt,
} from './world-api'
import { extractStateDirective, filterMessagesVisibleToAll, hasEpistemicDivergence, isAudienceAllowed, stripControlBlock } from '../epistemic.mjs'
import { baselineTurnMinutes } from '../world-clock.mjs'
import { ConfigMenuDialog, WorldClockDialog, WorldStudioDialog } from './world-dialogs'
import { DirectorPanel } from './director-panel'
import { Message } from './conversation/Message'
import { MessageHistory } from './conversation/MessageHistory'
import { Composer } from './conversation/Composer'
import { createStreamPacer } from './conversation/stream-pacer.js'
import { speakerFor } from './conversation/conversation-utils.js'

function FormatGuideDialog({ close, openAppearance }) {
  return <Dialog title="格式说明" close={close}>
    <ul className="format-guide-list">
      <li><strong>普通文字</strong><span>台词（角色实际说出的话）</span></li>
      <li><code>*文字*</code><span>动作（身体动作、神态与短促反应）</span></li>
      <li><code>〔文字〕</code><span>角色心声（内心想法，已做严格认知隔离，角色绝无法偷听）</span></li>
    </ul>
    <p className="tip">发送消息或编辑开场白时都可以使用这些轻量标记，不会启用其他 Markdown 语法。</p>
    <div className="actions">
      <button type="button" className="secondary" onClick={openAppearance}><Palette size={15}/>聊天外观</button>
      <button type="button" className="primary" onClick={close}>知道了</button>
    </div>
  </Dialog>
}

function mergeDeltaPermissions(rawDelta, sceneSettings) {
  if (!rawDelta || typeof rawDelta !== 'object') return null
  const out = {}
  const solo = Boolean(sceneSettings?.soloMode)
  if (sceneSettings?.autoAdvance) {
    if (typeof rawDelta.setTime === 'string' && rawDelta.setTime.trim()) out.setTime = rawDelta.setTime.trim()
    else if (Number.isFinite(Number(rawDelta.timeDeltaMin)) && Number(rawDelta.timeDeltaMin) !== 0) {
      out.timeDeltaMin = Number(rawDelta.timeDeltaMin)
    }
  }
  if (sceneSettings?.allowEntryLeave && !solo) {
    if (Array.isArray(rawDelta.enter) && rawDelta.enter.length) out.enter = rawDelta.enter
    if (Array.isArray(rawDelta.leave) && rawDelta.leave.length) out.leave = rawDelta.leave
  }
  if (sceneSettings?.allowNpcSpawn && !solo && rawDelta.spawnNpc?.name) {
    out.spawnNpc = rawDelta.spawnNpc
  }
  return Object.keys(out).length ? out : null
}

function compactClockLabel(clock) {
  if (!clock) return ''
  const hh = String(clock.hour ?? 0).padStart(2, '0')
  const mm = String(clock.minute ?? 0).padStart(2, '0')
  const wd = clock.label?.match(/周[日一二三四五六]/)?.[0] || ''
  return `${clock.month}/${clock.day} ${wd} ${hh}:${mm}`.trim()
}

function sameIdSet(a = [], b = []) {
  const sa = new Set(Array.isArray(a) ? a : [])
  const sb = new Set(Array.isArray(b) ? b : [])
  if (sa.size !== sb.size) return false
  for (const id of sa) if (!sb.has(id)) return false
  return true
}

export function Conversation({
  // Legacy / Huideng Island props
  thread: legacyThread, c: legacyC, world, update: legacyUpdate, branch,
  // Unified World props
  worldData, activeSceneId, onSwitchScene, onWorldUpdated, onEnsureWorldPersisted,
  onDeleteWorld, onRefreshWorld, libraryCharacters = [],
  // Shared props
  data, currentModel, favorite, modal, back, newChat, models, drafts, startScenario,
  saveReading, previewOnly: legacyPreviewOnly, searchQuery, clearSearch, savingPaused,
}) {
  const isUnified = Boolean(worldData)
  const previewOnly = isUnified ? Boolean(worldData.previewOnly) : Boolean(legacyPreviewOnly)

  const activeScene = useMemo(() => {
    if (!isUnified) return null
    return worldData.scenes.find(s => s.id === (activeSceneId || worldData.activeSceneId)) || worldData.scenes[0] || null
  }, [isUnified, worldData, activeSceneId])

  const presentChars = useMemo(() => {
    if (!isUnified || !activeScene) return []
    const byId = new Map(worldData.characters.map(ch => [ch.id, ch]))
    const list = (activeScene.presentIds || []).map(id => byId.get(id)).filter(Boolean)
    return list.length ? list : worldData.characters.slice(0, 1)
  }, [isUnified, worldData, activeScene])

  const [optimisticMsgs, setOptimisticMsgs] = useState(null)
  const [pendingSaveByScene, setPendingSaveByScene] = useState({})
  const [savingPending, setSavingPending] = useState(false)
  const [failedTurnByScene, setFailedTurnByScene] = useState({})

  const sceneKey = isUnified && activeScene ? `${worldData.id}:${activeScene.id}` : ''
  const activeSceneKeyRef = useRef(sceneKey)
  activeSceneKeyRef.current = sceneKey
  const pendingSave = sceneKey ? (pendingSaveByScene[sceneKey] || null) : null
  const failedTurn = sceneKey ? (failedTurnByScene[sceneKey] || null) : null

  const setPendingFor = useCallback((key, valOrFn) => {
    if (!key) return
    setPendingSaveByScene(prev => {
      const nextVal = typeof valOrFn === 'function' ? valOrFn(prev[key] || null) : valOrFn
      if (!nextVal) {
        if (!(key in prev)) return prev
        const copy = { ...prev }
        delete copy[key]
        return copy
      }
      return { ...prev, [key]: nextVal }
    })
  }, [])

  const setFailedFor = useCallback((key, valOrFn) => {
    if (!key) return
    setFailedTurnByScene(prev => {
      const nextVal = typeof valOrFn === 'function' ? valOrFn(prev[key] || null) : valOrFn
      if (!nextVal) {
        if (!(key in prev)) return prev
        const copy = { ...prev }
        delete copy[key]
        return copy
      }
      return { ...prev, [key]: nextVal }
    })
  }, [])

  useEffect(() => {
    if (!stream.current) {
      setOptimisticMsgs(null)
      setError('')
      setConflictNotice(false)
      if (activeScene?.id) setTarget(drafts.get(activeScene.id)?.target || '')
    }
  }, [worldData?.id, activeScene?.id])

  const unifiedProfile = useMemo(() => {
    if (!isUnified || !activeScene) return null
    if (presentChars.length > 1) {
      return {
        id: activeScene.id,
        name: activeScene.title || worldData.name,
        members: presentChars,
        tags: [worldData.genre || '多人场景'],
        subtitle: presentChars.map(m => m.name).join('、'),
      }
    }
    const solo = presentChars[0] || { id: 'solo', name: worldData.name, subtitle: '', image: '/portraits/mio.webp', persona: '' }
    return { ...solo, tags: solo.tags || [worldData.genre || '自由世界'] }
  }, [isUnified, worldData, activeScene, presentChars])

  const unifiedThread = useMemo(() => {
    if (!isUnified || !activeScene) return null
    const msgs = optimisticMsgs ?? (worldData.messagesByScene?.[activeScene.id] || [])
    const multi = presentChars.length > 1
    return {
      id: activeScene.id,
      owner: !multi ? presentChars[0]?.id : undefined,
      title: activeScene.title || worldData.name,
      messages: msgs,
      wallpaper: activeScene.wallpaperId || '',
      branch: activeScene.legacyBranch || '',
      group: multi ? {
        name: activeScene.title || worldData.name,
        scene: activeScene.description || worldData.premise || '',
        ids: presentChars.map(m => m.id),
      } : null,
      story: {
        world: worldData.premise || '',
        scene: activeScene.description || '',
        summary: activeScene.summary || '',
        through: activeScene.summaryThrough || 0,
        notes: [],
        relations: [],
      },
    }
  }, [isUnified, worldData, activeScene, optimisticMsgs, presentChars])

  const thread = isUnified ? unifiedThread : legacyThread
  const c = isUnified ? unifiedProfile : legacyC

  const reading = useMemo(() => readingSettings(data.reading), [data.reading])
  const [colors, setColors] = useState({})
  const portraitLoaded = useCallback((id, image) => {
    const accent = samplePortrait(image)
    setColors(old => old[id] === accent ? old : { ...old, [id]: accent })
  }, [])
  const portraitColor = colors[c.members ? c.members[0]?.id : c.id]
  const voices = useMemo(() => c.members && reading.theme === 'avatar' ? colors : undefined, [c.members, reading.theme, colors])
  const style = readingStyle(reading, portraitColor)

  const [live, setLive] = useState(null)
  const [settledIndex, setSettledIndex] = useState(-1)
  const [replySlot, setReplySlot] = useState(null)
  const [error, setError] = useState('')
  const [conflictNotice, setConflictNotice] = useState(false)
  const [info, setInfo] = useState(false)
  const [drawerTab, setDrawerTab] = useState('info') // 'info' | 'god'
  const [godMounted, setGodMounted] = useState(false)
  const [godBusy, setGodBusy] = useState(false)
  const [target, setTarget] = useState(drafts.get(thread.id)?.target || '')
  const [studio, show] = useState(null)
  const [art, setArt] = useState([])
  const [immersive, immerse] = useState(false)
  const [notice, warn] = useState('')
  const [speechOverride, setSpeechOverride] = useState('') // '' (follow scene) | 'smart' | 'all' | 'ensemble'
  const [progress, step] = useState('')
  const [restoredDraft, setRestoredDraft] = useState(null)
  const roomRef = useRef(null)
  const drawer = useDrawer(info, '(max-width:1080px)', () => setInfo(false))
  useBackOverlay(info, () => setInfo(false))
  useChatGestures({
    roomRef,
    drawerRef: drawer,
    drawerOpen: info,
    setDrawerOpen: setInfo,
    canOpenDrawer: !world && !immersive,
    onBack: back,
  })

  const restoreDraftForScene = useCallback((targetSceneId, targetSceneKey, text) => {
    if (!text) return
    if (targetSceneId) {
      const existing = drafts.get(targetSceneId) || {}
      drafts.set(targetSceneId, { ...existing, text })
    }
    if (!targetSceneKey || activeSceneKeyRef.current === targetSceneKey) {
      setRestoredDraft({ id: Date.now(), text, sceneKey: targetSceneKey || '' })
    }
  }, [drafts])

  const consumeRestoredDraft = useCallback(id => {
    setRestoredDraft(cur => cur?.id === id ? null : cur)
  }, [])

  const effectiveSpeechMode = isUnified
    ? (speechOverride || activeScene?.settings?.speechMode || 'smart')
    : (drafts.get(thread.id)?.smart ? 'smart' : 'all')
  const smart = effectiveSpeechMode === 'smart' || effectiveSpeechMode === 'ensemble'

  useEffect(() => {
    if (world) return
    let cancelled = false
    if (isUnified) {
      if (worldData.previewOnly) { setArt([]); return }
      listServerArt({ sceneId: activeScene.id }).then(rows => {
        if (!cancelled) setArt(rows.sort((a, b) => a.time - b.time))
      }).catch(() => { if (!cancelled) setArt([]) })
    } else {
      pictures('thread', thread.id).then(rows => {
        if (!cancelled && rows.length) setArt(rows.sort((a, b) => a.time - b.time))
      }).catch(() => { if (!cancelled) warn('无法打开相册。') })
    }
    return () => { cancelled = true }
  }, [thread.id, world, isUnified, worldData?.previewOnly, activeScene?.id])

  const update = useCallback((nextMessages, fields = {}) => {
    if (!isUnified) {
      legacyUpdate?.(nextMessages, fields)
      return
    }
    if (nextMessages !== null && nextMessages !== undefined) setOptimisticMsgs(nextMessages)
    if (fields && 'wallpaper' in fields && !worldData.previewOnly) {
      applyServerWorldOps(worldData.id, [{
        op: 'update_scene',
        summary: '更新聊天背景',
        data: { sceneId: activeScene.id, wallpaperId: fields.wallpaper || '' },
      }]).then(res => onWorldUpdated?.(res.world)).catch(err => warn(err.message))
    }
  }, [isUnified, legacyUpdate, worldData?.id, worldData?.previewOnly, activeScene?.id, onWorldUpdated])

  function onArtChange(picture, removed) {
    setArt(rows => updateAlbum(rows, picture, removed))
  }

  const wallpaper = useMemo(() => {
    if (!thread.wallpaper) return
    const pic = art.find(p => p.id === thread.wallpaper)
    const url = pic ? pic.image : `/api/art/${encodeURIComponent(thread.wallpaper)}/image`
    return { '--wall': `url(${url})` }
  }, [art, thread.wallpaper])

  const settings = () => modal({ kind: 'settings' })
  const studioProps = {
    data, c, thread, update, models, settings,
    worldId: isUnified && !worldData.previewOnly ? worldData.id : undefined,
    sceneId: isUnified ? activeScene?.id : undefined,
    close: () => show(null),
  }

  const stream = useRef(null)
  useEffect(() => { if (savingPaused) stream.current?.abort() }, [savingPaused])
  const scroller = useRef(null)
  const follow = useRef(!searchQuery && !thread.messages.at(-1)?.opening)
  const input = useRef(null)
  const readingAnchor = useRef(null)

  function applyReading(next) {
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
  const editGroup = () => {
    if (isUnified) { show({ kind: 'worldStudio', tab: 'cast' }); return }
    setInfo(false)
    modal({ kind: 'group', id: thread.id, group })
  }
  const invalidGroup = !isUnified && group && (members.length < 2 || new Set(members.map(m => m.name)).size !== members.length)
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
  useEffect(() => { retryPlan.current = null; if (!isUnified) setError('') }, [groupKey, isUnified])
  useEffect(() => {
    if (world && messages.at(-1)?.scene) { retryPlan.current = null; setError(''); warn('') }
  }, [messages, world])

  const busy = live !== null || !!progress
  const first = messages.length === 1
  const script = !world && !group && scenarioForRole(c.templateId || c.id)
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
    if (messages.at(-1)?.opening && !live && !progress && !error) return
    scrollToEnd()
  }, [live, messages, error, progress, art, scrollToEnd])

  function buildCharRelations(worldObj, character) {
    const byId = new Map(worldObj.characters.map(ch => [ch.id, ch]))
    const nameOf = id => id === 'player' ? (data.nickname || '玩家') : (byId.get(id)?.name || id)
    return (worldObj.relations || [])
      .filter(r => r.fromId === character.id || r.toId === character.id)
      .map(r => ({
        fromName: nameOf(r.fromId),
        toName: nameOf(r.toId),
        label: r.label,
        attitude: r.attitude,
        affinity: r.affinity,
      }))
  }

  function buildPublicRelations(worldObj, presentIds) {
    const byId = new Map(worldObj.characters.map(ch => [ch.id, ch]))
    const nameOf = id => id === 'player' ? (data.nickname || '玩家') : (byId.get(id)?.name || id)
    const presentSet = new Set(presentIds)
    const out = []
    for (const r of (worldObj.relations || [])) {
      const bothPresent = presentSet.has(r.fromId) && presentSet.has(r.toId)
      if (bothPresent) {
        out.push({
          fromName: nameOf(r.fromId),
          toName: nameOf(r.toId),
          label: r.label,
          attitude: r.attitude,
          affinity: r.affinity,
        })
      } else if ((presentSet.has(r.fromId) && r.toId === 'player') || (r.fromId === 'player' && presentSet.has(r.toId))) {
        // Only expose public structural label (e.g. "姐弟") in shared ensemble prompt,
        // NEVER expose a character's private unilateral attitude toward the player to third parties.
        if (r.label) {
          out.push({
            fromName: nameOf(r.fromId),
            toName: nameOf(r.toId),
            label: r.label,
            attitude: '',
          })
        }
      }
    }
    return out
  }

  function send(text, retry = false) {
    if (godBusy) { warn('世界 Agent 正在调整世界，请稍候…'); return }
    if (savingPaused || pendingSave || stream.current || invalidGroup || (!retry && !text.trim())) return
    if (!currentModel) { modal({ kind: 'settings' }); return }
    const replace = retry && last?.role === 'assistant'
    const visibleIds = isUnified ? presentChars.map(m => m.id) : undefined
    const targetForTurn = retry ? (last?.target || '') : (group ? selected : '')
    const modeForTurn = retry ? (last?.speechMode || effectiveSpeechMode) : (group ? effectiveSpeechMode : '')
    const smartForTurn = retry
      ? (last?.speechMode ? ['smart', 'ensemble'].includes(last.speechMode) : Boolean(last?.smart))
      : smart

    if (retry && group && !replace && targetForTurn && !members.some(m => m.id === targetForTurn)) {
      warn('原指定角色已离场，请重新选择发言角色。')
      return
    }

    const next = retry ? (replace ? messages.slice(0, -1) : messages) : [
      ...messages,
      {
        role: 'user',
        content: text.trim(),
        ...(visibleIds ? { visibleTo: visibleIds } : {}),
        ...(group && selected ? { target: selected } : {}),
        ...(group ? { speechMode: effectiveSpeechMode } : {}),
      },
    ]
    const plan = group && !replace ? recipients(members, next.at(-1).content, targetForTurn, smartForTurn) : null
    if (plan?.blocked) { warn('原来的发言人已离场或变化，请重新点名或选择发言角色。'); return }
    const queue = !group ? [c] : replace ? [member(last.author)].filter(Boolean) : plan.queue
    if (!queue.length) return
    if (isUnified) setFailedFor(sceneKey, null)
    if (!retry) {
      setSettledIndex(-1)
      if (plan?.choose) next.at(-1).smart = true
      update(next)
    }
    if (isUnified) {
      const targetName = targetForTurn ? (member(targetForTurn)?.name || '') : ''
      const retryTurnId = retry && last?.role === 'user' ? (last.turnId || '') : ''
      runUnified(next, queue, replace, Boolean(plan?.choose), {
        userText: retry ? null : text.trim(),
        targetId: targetForTurn,
        targetName,
        speechMode: modeForTurn,
        turnId: retryTurnId || crypto.randomUUID(),
        appendToTurnId: retryTurnId,
        originPresentIds: presentChars.map(m => m.id),
      })
    } else runLegacy(next, queue, replace, plan?.choose)
    return true
  }

  async function runUnified(history, queue, replacing = false, choose = false, turnMeta = null) {
    if (savingPaused || pendingSave || stream.current) return
    if (!currentModel) { modal({ kind: 'settings' }); return }
    const ctl = new AbortController()
    stream.current = ctl
    if (searchQuery) clearSearch()
    follow.current = true
    setError(''); warn(''); setConflictNotice(false); setSettledIndex(-1)

    const meta = typeof turnMeta === 'string'
      ? { userText: turnMeta, targetId: '', targetName: '', speechMode: effectiveSpeechMode, turnId: crypto.randomUUID(), appendToTurnId: '', appliedExplicitTime: false }
      : {
          userText: turnMeta?.userText ?? null,
          targetId: turnMeta?.targetId || '',
          targetName: turnMeta?.targetName || '',
          speechMode: turnMeta?.speechMode || effectiveSpeechMode,
          turnId: turnMeta?.turnId || crypto.randomUUID(),
          appendToTurnId: turnMeta?.appendToTurnId || '',
          appliedExplicitTime: Boolean(turnMeta?.appliedExplicitTime),
        }
    const { userText, targetId, targetName, speechMode: runSpeechMode, turnId } = meta
    const appendToTurnId = meta.appendToTurnId
    const attemptId = crypto.randomUUID()

    let currentWorld = worldData
    let currentScene = activeScene
    let originSceneKey = `${currentWorld.id}:${currentScene.id}`
    setFailedFor(originSceneKey, null)
    const targetReplaceMsg = replacing ? messages.at(-1) : null
    const targetMessageId = targetReplaceMsg?.id || ''
    const targetTurnId = targetReplaceMsg?.turnId || ''
    let activePacer = null
    let next = history
    let index = 0
    let answer = ''
    let commitStarted = false
    let latestPresentIds = presentChars.map(ch => ch.id)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const committedReplies = []
    let mergedDelta = {}
    let initialQueue = [...queue]
    const initialChoose = choose

    const mergeDelta = delta => {
      if (!delta) return
      if (delta.setTime) mergedDelta.setTime = delta.setTime
      else if (delta.timeDeltaMin) mergedDelta.timeDeltaMin = (mergedDelta.timeDeltaMin || 0) + delta.timeDeltaMin
      if (delta.enter?.length) mergedDelta.enter = [...new Set([...(mergedDelta.enter || []), ...delta.enter])]
      if (delta.leave?.length) mergedDelta.leave = [...new Set([...(mergedDelta.leave || []), ...delta.leave])]
      if (delta.spawnNpc) mergedDelta.spawnNpc = delta.spawnNpc
    }

    try {
      // Materialize preview-only world in SQLite on first real sent message,
      // and remap all preview character IDs in both `queue` and `next` history!
      if (currentWorld.previewOnly && onEnsureWorldPersisted) {
        const previewWorld = currentWorld
        step('正在建立独立世界…')
        const persisted = await onEnsureWorldPersisted(previewWorld)
        ctl.signal.throwIfAborted()
        const idMap = new Map()
        previewWorld.characters.forEach((oldCh, idx) => {
          const match = persisted.characters.find(p =>
            (oldCh.templateId && p.templateId === oldCh.templateId) || p.name === oldCh.name,
          ) || persisted.characters[idx]
          if (match) idMap.set(oldCh.id, match.id)
        })
        const remapId = id => idMap.get(id) || id
        const remapList = list => Array.isArray(list) ? list.map(remapId) : list
        currentWorld = persisted
        currentScene = persisted.scenes.find(s => s.id === persisted.activeSceneId) || persisted.scenes[0]
        originSceneKey = `${currentWorld.id}:${currentScene.id}`
        queue = queue.map(ch => ch === narrator ? narrator
          : (persisted.characters.find(p => p.id === remapId(ch.id)) || persisted.characters[0] || ch))
        initialQueue = [...queue]
        next = next.map(m => ({
          ...m,
          ...(m.author ? { author: remapId(m.author) } : {}),
          ...(Array.isArray(m.visibleTo) ? { visibleTo: remapList(m.visibleTo) } : {}),
        }))
        setOptimisticMsgs(next)
      }

      const sceneCfg = currentScene.settings || {}
      const presentNow = currentScene.presentIds
        .map(id => currentWorld.characters.find(ch => ch.id === id))
        .filter(Boolean)
      const effectivePresent = presentNow.length ? presentNow : currentWorld.characters.slice(0, 1)
      const presentIds = effectivePresent.map(ch => ch.id)
      latestPresentIds = presentIds
      const availableCast = currentWorld.characters
        .filter(ch => !presentIds.includes(ch.id))
        .map(ch => ch.name)

      // Turn-based automatic memory compression (zero context gap, always skips undoable turn)
      const range = worldCompressionRange(currentScene, next, data)
      if (range && !replacing) {
        step('正在整理早期对话记忆…')
        try {
          const ops = await compressWorld(currentWorld, currentScene, range, next, data, ctl.signal)
          ctl.signal.throwIfAborted()
          const res = await applyServerWorldOps(currentWorld.id, ops, currentWorld.revision)
          currentWorld = res.world
          currentScene = currentWorld.scenes.find(s => s.id === currentScene.id) || currentScene
          onWorldUpdated?.(currentWorld)
        } catch (e) {
          if (ctl.signal.aborted) throw e
          warn('自动记忆归档失败，已保留全部未归档原文，下次将继续尝试。' + e.message)
        }
      }

      const summaryKnowers = currentScene.summaryKnowers
      const summaryPublicForAllPresent = Boolean(currentScene.summary)
        && presentIds.every(id => isAudienceAllowed(summaryKnowers, id))
      const summaryCtx = currentScene.summary ? `前情提要：${currentScene.summary}` : ''
      const sharedCtx = [
        currentWorld.name && `世界：${currentWorld.name}`,
        currentWorld.premise && `世界背景：${currentWorld.premise}`,
        currentWorld.rules && `世界规则：${currentWorld.rules}`,
        currentWorld.clock?.label && `当前世界时间：${currentWorld.clock.label}`,
        currentScene.description && `当前场景：${currentScene.description}`,
        currentWorld.directorNotes && `长期演出指引：${currentWorld.directorNotes}`,
        currentScene.tempDirection && `本场临时指引：${currentScene.tempDirection}`,
        summaryPublicForAllPresent && summaryCtx,
      ].filter(Boolean).join('\n')

      // Full unarchived turn window for epistemic divergence & ensemble context (never truncates mid-window!)
      const unarchivedHistory = historyForTurns(next, {
        retainTurns: data.memory || 16,
        through: summaryPublicForAllPresent ? (currentScene.summaryThrough || 0) : 0,
        autoMemory: Boolean(data.autoMemory),
        keepOpening: false,
      })

      // Hybrid group scheduler:
      // Use 1-call ensemble ONLY when user/scene wants 'ensemble' AND zero epistemic divergence exists!
      const isNarratorOnly = queue.length === 1 && queue[0] === narrator
      const canTryEnsemble = !replacing && !isNarratorOnly && choose && effectivePresent.length > 1
        && runSpeechMode === 'ensemble'
        && !hasEpistemicDivergence(presentIds, unarchivedHistory, currentWorld.memories, summaryKnowers)

      if (canTryEnsemble) {
        step('正在生成多人同屏互动…')
        try {
          const publicMsgsForRecall = filterMessagesVisibleToAll(unarchivedHistory, presentIds)
          const publicMemories = await recallPublicMemories(currentWorld.memories, presentIds, publicMsgsForRecall, data, ctl.signal, warn)
          ctl.signal.throwIfAborted()
          const turns = await ensembleReply({
            world: currentWorld,
            scene: currentScene,
            members: effectivePresent,
            messages: unarchivedHistory,
            data,
            publicMemories,
            relations: buildPublicRelations(currentWorld, presentIds),
            availableCast,
            maxSpeakers: sceneCfg.maxSpeakers || 2,
          }, ctl.signal)
          ctl.signal.throwIfAborted()
          const ensembleDelta = turns.stateDelta ? mergeDeltaPermissions(turns.stateDelta, sceneCfg) : null
          for (let ti = 0; ti < turns.length; ti++) {
            const turn = turns[ti]
            const { text: cleanText, directive: stateDelta } = extractStateDirective(turn.content)
            let perTurnDelta = mergeDeltaPermissions(stateDelta, sceneCfg)
            if (ti === turns.length - 1 && ensembleDelta) {
              perTurnDelta = perTurnDelta ? { ...perTurnDelta, ...ensembleDelta } : ensembleDelta
            }
            if (perTurnDelta) mergeDelta(perTurnDelta)
            const finalContent = cleanText || stripControlBlock(turn.content).trim()
            if (!finalContent) continue
            const attribution = { author: turn.character.id, speaker: turn.character.name, visibleTo: presentIds }
            committedReplies.push({
              ...attribution,
              content: finalContent,
              ...(perTurnDelta ? { stateDelta: perTurnDelta } : {}),
            })
            next = [...next, withAnswer(null, finalContent, attribution, false)]
          }
          setOptimisticMsgs(next)
          setSettledIndex(next.length - 1)
          queue = []
          choose = false
        } catch (e) {
          if (ctl.signal.aborted) throw e
          // Gracefully fall back to isolated director mode
        }
      }

      let turnTargets = {}
      if (choose && effectivePresent.length > 1 && !isNarratorOnly) {
        step('正在决定自然接话人物…')
        const picked = await direct(
          { name: currentScene.title, members: effectivePresent },
          unarchivedHistory, sharedCtx, data, ctl.signal, sceneCfg.maxSpeakers || 2, presentIds,
        )
        turnTargets = picked.turnTargets || {}
        queue = picked
        choose = false
      }
      step('')

      for (; index < queue.length; index++) {
        const character = queue[index]
        answer = ''
        const pacer = createStreamPacer({
          reducedMotion: reduced,
          onFrame: shown => {
            if (stream.current === ctl) setLive({ character, text: shown, replacing, index, count: queue.length })
          },
        })
        activePacer = pacer
        const emit = text => { answer = text; pacer.push(text) }
        setLive({ character, text: '', replacing, index, count: queue.length })

        if (character === narrator) {
          await narrate(c, unarchivedHistory, sharedCtx, data, ctl.signal, emit, presentIds)
        } else {
          const liveChar = currentWorld.characters.find(ch => ch.id === character.id) || character
          const multiNow = effectivePresent.length > 1
          const recalledMemories = await recallWorldMemories(currentWorld.memories, liveChar.id, next, data, ctl.signal, warn)
          ctl.signal.throwIfAborted()
          const charCanSeeSummary = Boolean(currentScene.summary) && isAudienceAllowed(summaryKnowers, liveChar.id)
          await requestChat({
            character: liveChar,
            messages: next,
            nickname: data.nickname,
            provider: currentModel.id,
            memory: data.memory,
            autoMemory: Boolean(data.autoMemory),
            turnBased: true,
            context: charCanSeeSummary ? summaryCtx : undefined,
            summaryKnowers,
            through: charCanSeeSummary ? (currentScene.summaryThrough || 0) : 0,
            world: { name: currentWorld.name, premise: currentWorld.premise, rules: currentWorld.rules },
            playerProfile: currentWorld.playerProfile,
            clock: currentWorld.clock,
            scene: {
              title: currentScene.title,
              location: currentScene.location,
              description: currentScene.description,
              multi: multiNow,
              members: multiNow ? effectivePresent.map(m => m.name) : undefined,
            },
            group: multiNow ? { name: currentScene.title, scene: currentScene.description || currentWorld.premise, members: effectivePresent.map(m => m.name) } : undefined,
            characterConfig: liveChar.config,
            sceneConfig: sceneCfg,
            worldMemories: recalledMemories,
            memoriesRanked: true,
            relations: buildCharRelations(currentWorld, liveChar),
            direction: currentWorld.directorNotes,
            tempDirection: currentScene.tempDirection,
            turnTarget: turnTargets[liveChar.name],
            availableCast,
          }, ctl.signal, emit)
        }
        if (stream.current !== ctl) return
        ctl.signal.throwIfAborted()
        await pacer.finish(200)
        pacer.stop()
        activePacer = null
        if (stream.current !== ctl) return
        ctl.signal.throwIfAborted()

        const { text: cleanText, directive: stateDelta } = extractStateDirective(answer)
        const allowedDelta = mergeDeltaPermissions(stateDelta, sceneCfg)
        if (allowedDelta) mergeDelta(allowedDelta)
        const finalContent = cleanText || stripControlBlock(answer).trim()
        const attribution = {
          author: character.id,
          speaker: character.name,
          visibleTo: presentIds,
        }
        committedReplies.push({
          ...attribution,
          content: finalContent,
          interrupted: false,
          ...(allowedDelta ? { stateDelta: allowedDelta } : {}),
        })
        next = [...next, withAnswer(replacing ? messages.at(-1) : null, finalContent, attribution, false)]
        answer = ''
        setSettledIndex(next.length - 1)
        setLive(null)
        setOptimisticMsgs(next)
      }

      // Gentle automatic world-clock progression if autoAdvance is ON and no explicit time jump occurred
      // (including earlier speakers in the same turn when regenerating, or an earlier partial commit).
      const earlierSameTurnHasTime = replacing && Boolean(targetTurnId) && messages.slice(0, -1)
        .some(m => m.turnId === targetTurnId && m.hasTimeDelta)
      const hasAnyExplicitTime = Boolean(meta.appliedExplicitTime || earlierSameTurnHasTime || mergedDelta.setTime || mergedDelta.timeDeltaMin)
      if (sceneCfg.autoAdvance && !hasAnyExplicitTime && committedReplies.length) {
        const mins = baselineTurnMinutes(userText || '', committedReplies.map(r => r.content).join(' '))
        if (mins > 0) {
          mergedDelta.timeDeltaMin = mins
          const lastRep = committedReplies.at(-1)
          lastRep.stateDelta = { ...(lastRep.stateDelta || {}), timeDeltaMin: mins }
        }
      }
      const hasPerMsgDelta = committedReplies.some(r => r.stateDelta && typeof r.stateDelta === 'object')
      const finalDelta = !hasPerMsgDelta && Object.keys(mergedDelta).length ? mergedDelta : null

      // Persist atomically to SQLite (with idempotency key `turnId` & `attemptId`)
      commitStarted = true
      step('正在保存…')
      const userPayload = userText !== null
        ? {
            content: userText,
            visibleTo: presentIds,
            ...(targetId ? { target: targetId } : {}),
            ...(runSpeechMode ? { speechMode: runSpeechMode } : {}),
          }
        : null

      if (replacing && committedReplies.length) {
        const lastRep = committedReplies.at(-1)
        const updated = await replaceServerLast(currentWorld.id, currentScene.id, {
          content: lastRep.content,
          author: lastRep.author,
          speaker: lastRep.speaker,
          interrupted: lastRep.interrupted,
          stateDelta: lastRep.stateDelta || null,
          targetMessageId,
          expectedTurnId: targetTurnId,
          expectedRevision: currentWorld.revision,
          attemptId,
        })
        setOptimisticMsgs(null)
        onWorldUpdated?.(updated)
      } else if (userPayload !== null || committedReplies.length) {
        const res = await commitServerTurn(currentWorld.id, currentScene.id, {
          turnId,
          appendToTurnId,
          attemptId,
          userMessage: userPayload,
          assistantMessages: committedReplies,
          stateDelta: finalDelta,
          expectedRevision: currentWorld.revision,
        })
        setOptimisticMsgs(null)
        onWorldUpdated?.(res.world)
        currentWorld = res.world
        currentScene = res.world.scenes.find(s => s.id === currentScene.id) || currentScene
      }
      retryPlan.current = null

      // Optional auto scene illustration
      if (data.autoArt && data.imageProvider && !replacing && changeOfScene(next.slice(Math.max(0, history.length - 1)))) {
        step('检测到转场，正在绘图…'); setLive(null)
        try {
          const at = next.length - 1
          const picture = await generate({
            data, thread: { ...thread, messages: next }, worldId: currentWorld.id, sceneId: currentScene.id, at,
            prompt: scenePrompt({ ...thread, messages: next }, c, at, data),
          }, ctl.signal)
          onArtChange(picture)
        } catch (e) { if (!ctl.signal.aborted) warn('转场绘图失败：' + e.message) }
      }
    } catch (err) {
      if (stream.current !== ctl) return
      activePacer?.stop()
      const errMsg = ctl.signal.aborted
        ? '已停止生成。'
        : err instanceof TypeError
          ? '网络连接失败，未能保存到服务器。'
          : (err?.message || '生成或保存失败，请重试。')

      // 1. On 409 optimistic concurrency conflict, NEVER force-write over the server!
      if (err?.status === 409) {
        setOptimisticMsgs(null)
        if (!replacing && userText) restoreDraftForScene(currentScene.id, originSceneKey, userText)
        if (activeSceneKeyRef.current === originSceneKey) {
          setConflictNotice(true)
          setError(err?.message || '当前世界已在另一台设备更新，你的输入已保留在输入框，请点「同步最新」后再发。')
        }
        return
      }

      // 2. Model generation SUCCEEDED, but SQLite commit failed due to network / 5xx:
      // NEVER leave phantom messages in `optimisticMsgs`! Surface explicit pendingSave card
      // keyed by scene so switching scenes never drops it, and re-save idempotently without re-calling LLM.
      if (commitStarted) {
        setOptimisticMsgs(null)
        const userPayload = userText !== null
          ? {
              content: userText,
              visibleTo: latestPresentIds,
              ...(targetId ? { target: targetId } : {}),
              ...(runSpeechMode ? { speechMode: runSpeechMode } : {}),
            }
          : null
        const hasPerMsg = committedReplies.some(r => r.stateDelta && typeof r.stateDelta === 'object')
        const finalDelta = replacing
          ? (committedReplies.at(-1)?.stateDelta || null)
          : (!hasPerMsg && Object.keys(mergedDelta).length ? mergedDelta : null)
        setPendingFor(originSceneKey, {
          kind: replacing ? 'replace' : 'turn',
          worldId: currentWorld.id,
          sceneId: currentScene.id,
          sceneKey: originSceneKey,
          turnId,
          appendToTurnId,
          targetMessageId,
          expectedTurnId: targetTurnId,
          attemptId,
          expectedRevision: currentWorld.revision,
          userMessage: userPayload,
          assistantMessages: committedReplies,
          stateDelta: finalDelta,
          error: errMsg,
        })
        return
      }

      // 3. Streaming failed or stopped BEFORE commit started:
      if (answer.trim() && !replacing && index < queue.length) {
        const character = queue[index]
        const { text: cleanText } = extractStateDirective(answer)
        const finalContent = cleanText || stripControlBlock(answer).trim()
        if (finalContent) {
          committedReplies.push({
            author: character.id,
            speaker: character.name,
            visibleTo: latestPresentIds,
            content: finalContent,
            interrupted: true,
          })
          index++
        }
      }

      // 3A. If at least one partial/complete reply was produced, commit what we have under `turnId`
      //     INCLUDING any stateDelta produced by the completed speaker(s), and offer targeted retry for remaining speakers.
      if (!replacing && currentWorld && !currentWorld.previewOnly && committedReplies.length > 0) {
        const userPayload = userText !== null
          ? {
              content: userText,
              visibleTo: latestPresentIds,
              ...(targetId ? { target: targetId } : {}),
              ...(runSpeechMode ? { speechMode: runSpeechMode } : {}),
            }
          : null
        const partialHasPerMsg = committedReplies.some(r => r.stateDelta && typeof r.stateDelta === 'object')
        const partialDelta = !partialHasPerMsg && Object.keys(mergedDelta).length ? { ...mergedDelta } : null
        const partialAppliedExplicitTime = Boolean(meta.appliedExplicitTime || mergedDelta.setTime || mergedDelta.timeDeltaMin)
        try {
          const res = await commitServerTurn(currentWorld.id, currentScene.id, {
            turnId,
            appendToTurnId,
            attemptId,
            userMessage: userPayload,
            assistantMessages: committedReplies,
            stateDelta: partialDelta,
            expectedRevision: currentWorld.revision,
          })
          setOptimisticMsgs(null)
          onWorldUpdated?.(res.world)
          if (index < queue.length) {
            setFailedFor(originSceneKey, {
              sceneId: currentScene.id,
              userText: null,
              targetId,
              targetName,
              speechMode: runSpeechMode,
              choose: false,
              originalPresentIds: [...latestPresentIds],
              resolvedSpeakerIds: queue.slice(index).map(ch => ch.id),
              remainingSpeakerIds: queue.slice(index).map(ch => ch.id),
              appliedExplicitTime: partialAppliedExplicitTime,
              turnId: res.turnId,
              appendToTurnId: res.turnId,
              error: errMsg,
            })
          }
          if (activeSceneKeyRef.current === originSceneKey) setError(errMsg)
          return
        } catch (commitErr) {
          setOptimisticMsgs(null)
          if (commitErr?.status === 409) {
            if (userText) restoreDraftForScene(currentScene.id, originSceneKey, userText)
            if (activeSceneKeyRef.current === originSceneKey) {
              setConflictNotice(true)
              setError('当前世界已在另一台设备更新，请同步最新后再继续。')
            }
            return
          }
          setPendingFor(originSceneKey, {
            kind: 'turn',
            worldId: currentWorld.id,
            sceneId: currentScene.id,
            sceneKey: originSceneKey,
            turnId,
            appendToTurnId,
            attemptId,
            expectedRevision: currentWorld.revision,
            userMessage: userPayload,
            assistantMessages: committedReplies,
            stateDelta: partialDelta,
            error: commitErr?.message || errMsg,
          })
          return
        }
      }

      // 3B. Zero replies succeeded: NEVER write an orphan user-only turn to DB!
      //     Clear optimistic messages so DB and UI stay 100% consistent, and record `failedTurn`
      //     snapshotting exact scene, original present cast, resolved speakers, speechMode, and turnId.
      setOptimisticMsgs(null)
      if (ctl.signal.aborted && replacing) {
        if (activeSceneKeyRef.current === originSceneKey) warn('已停止生成，原回复已保留。')
      } else if (!replacing && (userText !== null || appendToTurnId)) {
        setFailedFor(originSceneKey, {
          sceneId: currentScene.id,
          userText,
          targetId,
          targetName,
          speechMode: runSpeechMode,
          choose: initialChoose,
          originalPresentIds: [...latestPresentIds],
          resolvedSpeakerIds: initialQueue.map(ch => ch.id),
          remainingSpeakerIds: initialQueue.map(ch => ch.id),
          appliedExplicitTime: Boolean(meta.appliedExplicitTime),
          turnId,
          appendToTurnId,
          error: errMsg,
        })
        if (activeSceneKeyRef.current === originSceneKey) setError(errMsg)
      } else if (activeSceneKeyRef.current === originSceneKey) {
        setError(errMsg)
      }
    } finally {
      activePacer?.stop()
      if (stream.current === ctl) { setLive(null); step(''); stream.current = null }
    }
  }

  // Legacy engine (used by built-in 回灯岛 theater)
  async function runLegacy(history, queue, replacing = false, choose = false) {
    if (savingPaused || stream.current || invalidGroup) return
    if (!currentModel) { modal({ kind: 'settings' }); return }
    const ctl = new AbortController()
    stream.current = ctl
    if (searchQuery) clearSearch()
    follow.current = true
    setError(''); warn(''); setSettledIndex(-1)
    let next = history, index = 0, answer = '', activePacer = null
    let story = storyOf(thread)
    const automatic = history === messages && !replacing
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const range = compressionRange(story, history, data)
    if (!choose && !(range && !replacing) && queue[0]) {
      setLive({ character: queue[0], text: '', replacing, index: 0, count: queue.length })
    }
    function append(interrupted = false) {
      const speaker = queue[index]
      const attribution = group || speaker === narrator ? { author: speaker.id, speaker: speaker.name } : {}
      next = [...next, withAnswer(replacing ? messages.at(-1) : null, answer, attribution, interrupted)]
      answer = ''
      setSettledIndex(next.length - 1)
      setLive(null)
      update(next)
    }
    function keepFragment() {
      activePacer?.stop()
      if (answer.trim() && !replacing && index < queue.length) { append(true); index++ }
    }
    ctl.signal.addEventListener('abort', keepFragment, { once: true })
    try {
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
        const pacer = createStreamPacer({
          reducedMotion: reduced,
          onFrame: shown => {
            if (stream.current === ctl) setLive({ character, text: shown, replacing, index, count: queue.length })
          },
        })
        activePacer = pacer
        const emit = text => { answer = text; pacer.push(text) }
        setLive({ character, text: '', replacing, index, count: queue.length })
        if (character === narrator) await narrate(c, next, shared, data, ctl.signal, emit)
        else await requestChat({
          character, messages: next, nickname: data.nickname, provider: currentModel.id, memory: data.memory, context, through: story.through,
          group: group ? { name: group.name, scene: group.scene, members: members.map(m => m.name) } : undefined,
        }, ctl.signal, emit)
        if (stream.current !== ctl) return
        ctl.signal.throwIfAborted()
        await pacer.finish(200)
        pacer.stop()
        activePacer = null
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
      if (!ctl.signal.aborted) keepFragment()
      if (ctl.signal.aborted && replacing) { warn('已停止生成，原回复已保留。'); return }
      if (index < queue.length) {
        retryPlan.current = { next, queue: queue.slice(index), replacing, choose, expected: replacing ? messages : next }
        setError(ctl.signal.aborted ? '已停止生成。' : err instanceof TypeError ? '无法连接本地服务，请确认项目正在运行。' : err.message)
      }
    } finally {
      activePacer?.stop()
      if (stream.current === ctl) { setLive(null); step(''); stream.current = null }
    }
  }

  const isLatestUndoableAssistant = isUnified
    && Boolean(activeScene?.lastUndoableTurnId)
    && last?.role === 'assistant'
    && last?.turnId === activeScene.lastUndoableTurnId
  const canRetry = last?.scene ? false
    : isUnified ? !last?.opening && Boolean(last) && (last.role === 'user' || isLatestUndoableAssistant)
    : group ? !invalidGroup && !last?.opening && (last?.role === 'user' || member(last?.author)) : !first
  const canRestoreLast = isUnified
    ? Boolean(isLatestUndoableAssistant && last?.versions?.length && !pendingSave)
    : Boolean(last?.versions?.length)

  async function handleResavePending() {
    if (!pendingSave || savingPending) return
    const item = pendingSave
    const itemKey = item.sceneKey || sceneKey
    setSavingPending(true); setError(''); warn('')
    try {
      if (item.kind === 'replace' && item.assistantMessages.length) {
        const lastRep = item.assistantMessages.at(-1)
        const updated = await replaceServerLast(item.worldId, item.sceneId, {
          content: lastRep.content,
          author: lastRep.author,
          speaker: lastRep.speaker,
          interrupted: lastRep.interrupted,
          stateDelta: item.stateDelta,
          targetMessageId: item.targetMessageId,
          expectedTurnId: item.expectedTurnId,
          expectedRevision: item.expectedRevision,
          attemptId: item.attemptId,
        })
        setPendingFor(itemKey, null)
        onWorldUpdated?.(updated)
        warn(updated?.deduplicated ? '服务器已存在本次替换并已同步最新剧情，未覆盖后续消息。' : '已成功保存到服务器。')
      } else {
        const res = await commitServerTurn(item.worldId, item.sceneId, {
          turnId: item.turnId,
          appendToTurnId: item.appendToTurnId,
          attemptId: item.attemptId,
          userMessage: item.userMessage,
          assistantMessages: item.assistantMessages,
          stateDelta: item.stateDelta,
          expectedRevision: item.expectedRevision,
        })
        setPendingFor(itemKey, null)
        onWorldUpdated?.(res.world)
        warn(res.deduplicated ? '服务器已存在本轮记录，已自动同步且未重复写入。' : '已成功保存到服务器。')
      }
    } catch (err) {
      if (err?.status === 409) {
        const textToRestore = item.userMessage?.content
        setPendingFor(itemKey, null)
        if (textToRestore) restoreDraftForScene(item.sceneId, itemKey, textToRestore)
        setConflictNotice(true)
        setError(err.message || '当前世界已在另一台设备更新，旧操作已取消，请先点「同步最新」。')
      } else {
        setPendingFor(itemKey, old => old ? { ...old, error: err?.message || '重新保存失败，请检查网络后重试。' } : null)
      }
    } finally {
      setSavingPending(false)
    }
  }

  function handleDiscardPending() {
    if (!pendingSave || savingPending) return
    const item = pendingSave
    const itemKey = item.sceneKey || sceneKey
    const textToRestore = item.userMessage?.content
    setPendingFor(itemKey, null)
    setError('')
    if (textToRestore) {
      restoreDraftForScene(item.sceneId, itemKey, textToRestore)
      warn('已放弃未保存的回复，原输入已放回输入框。')
    }
  }

  function handleRetryFailedTurn() {
    if (!failedTurn || busy || savingPaused || pendingSave) return
    const ft = failedTurn
    if (ft.sceneId && ft.sceneId !== activeScene.id) return

    const currentPresentIds = presentChars.map(ch => ch.id)
    const presentById = new Map(presentChars.map(ch => [ch.id, ch]))
    const expectedSpeakers = (ft.userText !== null ? ft.resolvedSpeakerIds : ft.remainingSpeakerIds) || []
    const anyTargetLeft = (ft.targetId && !presentById.has(ft.targetId))
      || expectedSpeakers.some(id => id !== narrator.id && !presentById.has(id))
    const castChanged = Array.isArray(ft.originalPresentIds) && ft.originalPresentIds.length > 0
      && !sameIdSet(ft.originalPresentIds, currentPresentIds)

    // 1. NEVER silently widen visibility or redirect speakers if the scene's present cast changed!
    if (anyTargetLeft || castChanged) {
      setFailedFor(sceneKey, null)
      if (ft.userText) restoreDraftForScene(activeScene.id, sceneKey, ft.userText)
      setError(anyTargetLeft
        ? `原指定角色${ft.targetName ? `「${ft.targetName}」` : ''}已离场，已停止自动重发并将原消息放回输入框，请重新选择发言角色后再发送。`
        : '当前在场人物已变化（有新人物加入或离场），已停止自动重发并将原消息放回输入框，请确认发言范围后再发送。')
      return
    }

    // 2. Reconstruct exact original speaker queue without widening
    let retryQueue = []
    let retryChoose = false
    if (ft.userText !== null) {
      if (ft.choose && group) {
        retryQueue = presentChars
        retryChoose = true
      } else if (expectedSpeakers.length) {
        retryQueue = expectedSpeakers.map(id => id === narrator.id ? narrator : presentById.get(id)).filter(Boolean)
      } else {
        retryQueue = group ? presentChars : [c]
      }
    } else {
      retryQueue = (ft.remainingSpeakerIds || []).map(id => id === narrator.id ? narrator : presentById.get(id)).filter(Boolean)
    }
    if (!retryQueue.length) {
      setFailedFor(sceneKey, null)
      setError('当前没有可回复的在场角色。')
      return
    }

    const baseMessages = worldData.messagesByScene?.[activeScene.id] || []
    const visibleIds = [...currentPresentIds]
    const nextHistory = ft.userText !== null
      ? [...baseMessages, {
          role: 'user',
          content: ft.userText,
          visibleTo: visibleIds,
          ...(ft.targetId ? { target: ft.targetId } : {}),
          ...(ft.speechMode ? { speechMode: ft.speechMode } : {}),
        }]
      : baseMessages
    if (ft.userText !== null) setOptimisticMsgs(nextHistory)
    setFailedFor(sceneKey, null)
    runUnified(nextHistory, retryQueue, false, retryChoose, {
      userText: ft.userText,
      targetId: ft.targetId,
      targetName: ft.targetName,
      speechMode: ft.speechMode,
      turnId: ft.turnId,
      appendToTurnId: ft.appendToTurnId,
      appliedExplicitTime: Boolean(ft.appliedExplicitTime),
    })
  }

  function handleRestoreFailedDraft() {
    if (!failedTurn) return
    const textToRestore = failedTurn.userText
    const targetSceneId = failedTurn.sceneId || activeScene?.id
    setFailedFor(sceneKey, null)
    setError('')
    if (textToRestore) {
      restoreDraftForScene(targetSceneId, sceneKey, textToRestore)
      warn('原消息已放回输入框。')
    }
  }

  function retryLast() {
    if (!last) return
    if (last.author === narrator.id) {
      if (isUnified) {
        if (!isLatestUndoableAssistant) {
          warn('仅支持重新生成当前世界最新一轮回复，不能倒拨早期剧情时间线。')
          return
        }
        runUnified(messages.slice(0, -1), [narrator], true, false, null)
      } else runLegacy(messages.slice(0, -1), [narrator], true)
      return
    }
    if (isUnified && last.role === 'assistant') {
      if (!isLatestUndoableAssistant) {
        warn('仅支持重新生成当前世界最新一轮回复，不能倒拨早期剧情时间线。')
        return
      }
      const targetChar = presentChars.find(ch => ch.id === last.author)
      if (!targetChar) {
        warn('原发言角色已离场，无法重新生成该条回复。')
        return
      }
      runUnified(messages.slice(0, -1), [targetChar], true, false, null)
      return
    }
    send('', true)
  }

  async function handleUndoLastTurn() {
    if (!isUnified || busy || pendingSave || !activeScene?.lastUndoableTurnId || worldData.previewOnly) return
    setError(''); warn(''); setConflictNotice(false)
    try {
      const res = await undoServerTurn(worldData.id, activeScene.id, {
        expectedTurnId: activeScene.lastUndoableTurnId,
        expectedRevision: worldData.revision,
      })
      setFailedFor(sceneKey, null)
      setPendingFor(sceneKey, null)
      onWorldUpdated?.(res.world)
      if (res.restoredInput) {
        restoreDraftForScene(activeScene.id, sceneKey, res.restoredInput)
      }
      warn('已撤回上一轮对话，原消息已放回输入框。')
    } catch (err) {
      if (err?.status === 409) setConflictNotice(true)
      setError(err.message || '撤回失败。')
    }
  }

  async function restore() {
    if (busy || !canRestoreLast || !last?.versions?.length) return
    if (isUnified && !worldData.previewOnly) {
      try {
        const updated = await restoreServerVersion(worldData.id, activeScene.id, {
          targetMessageId: last.id,
          expectedTurnId: last.turnId,
          expectedRevision: worldData.revision,
        })
        onWorldUpdated?.(updated)
        retryPlan.current = null; setError(''); warn(''); setConflictNotice(false)
      } catch (err) {
        if (err?.status === 409) setConflictNotice(true)
        setError(err.message || '切换版本失败。')
      }
      return
    }
    update([...messages.slice(0, -1), previousAnswer(last)])
    retryPlan.current = null; setError(''); warn('')
  }

  function startFresh() {
    if (previewOnly) {
      setInfo(false); warn('已经是新世界了，发出第一条消息后会自动保存。')
      input.current?.focus({ preventScroll: true })
    } else newChat?.()
  }

  async function openPersistedStudio(targetStudio) {
    if (isUnified && worldData.previewOnly && onEnsureWorldPersisted) {
      try {
        await onEnsureWorldPersisted(worldData)
      } catch (err) {
        setError(err.message || '初始化世界失败，请重试。')
        return
      }
    }
    show(targetStudio)
  }

  function openGodDrawer() {
    triggerHaptic('tick')
    setGodMounted(true)
    setDrawerTab('god')
    if (matchMedia('(max-width: 1080px)').matches) setInfo(true)
  }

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

  const canUndo = isUnified && !worldData.previewOnly && !pendingSave && Boolean(activeScene?.lastUndoableTurnId)
  const heartProps = { c: { ...c, id: c.templateId || c.id }, favorites: data.favorites, favorite }

  const tools = isUnified ? [
    [Earth, '世界管理', () => openPersistedStudio({ kind: 'worldStudio', tab: 'cast' })],
    [Sparkles, 'Agent 旁聊', openGodDrawer],
    ...(canUndo ? [[Undo2, '撤回上一轮', handleUndoLastTurn]] : []),
    [WandSparkles, '画场景', () => openPersistedStudio({ kind: 'art', at: messages.length - 1 })],
    [Images, '相册', () => openPersistedStudio({ kind: 'art', initial: 'album', at: messages.length - 1 })],
    [BookOpen, '旁白', () => runUnified(messages, [narrator], false, false, null)],
    ...(group ? [[Play, '续聊一轮', () => runUnified(messages, continuation.queue, false, continuation.choose, null)]] : []),
    [Scan, immersive ? '退出沉浸' : '沉浸', () => { if (!immersive) setInfo(false); immerse(v => !v) }],
  ] : [
    [Brain, '故事手册', () => show({ kind: 'journal' })],
    [WandSparkles, '画场景', () => show({ kind: 'art', at: messages.length - 1 })],
    [Images, '相册', () => show({ kind: 'art', initial: 'album', at: messages.length - 1 })],
    [BookOpen, '旁白', () => runLegacy(messages, [narrator])],
    ...(group ? [[Play, '续聊一轮', () => runLegacy(messages, continuation.queue, false, continuation.choose)]] : []),
    [Scan, immersive ? '退出沉浸' : '沉浸', () => { if (!immersive) setInfo(false); immerse(v => !v) }],
  ]

  const toolButtons = tools.map(([Icon, title, action]) => <button key={title} type="button" onClick={() => {
    if (studio?.kind === 'tools') show(null)
    action()
  }} aria-label={title} title={title === '续聊一轮' ? '不发送草稿 · ' + continuation.label : undefined}
    disabled={busy || (title === '续聊一轮' && continuation.missing) || (['旁白', '续聊一轮', '撤回上一轮'].includes(title) && (godBusy || savingPaused || Boolean(pendingSave) || !messages.length || !!invalidGroup))}>
    <Icon size={15}/>{title}{title === '续聊一轮' && <small>{continuation.missing ? '请重新选人' : continuation.label}</small>}
  </button>)

  const activeScenery = visibleScenery(reading, wallpaper)

  async function quickTogglePresence(ch) {
    if (!isUnified || worldData.previewOnly || busy) return
    const isIn = activeScene.presentIds.includes(ch.id)
    if (isIn && activeScene.presentIds.length <= 1) {
      warn('场景中至少保留一位角色。')
      return
    }
    try {
      const res = await applyServerWorldOps(worldData.id, [{
        op: 'move_characters',
        data: { sceneId: activeScene.id, ...(isIn ? { leave: [ch.id] } : { enter: [ch.id] }) },
      }], worldData.revision)
      onWorldUpdated?.(res.world)
    } catch (err) {
      warn(err.message || '调整在场人物失败。')
    }
  }

  function dismissKeyboardOnTap(e) {
    if (!input.current || document.activeElement !== input.current) return
    if (window.getSelection?.()?.toString()) return
    if (e.target.closest('button, a, input, textarea, select, label, [role="button"]')) return
    input.current.blur()
  }

  return <div ref={roomRef} className={`room ${immersive ? 'immersive' : ''}`} aria-busy={busy || godBusy}>
    <span className="edge-back-pill" aria-hidden="true"><ArrowLeft size={18}/></span>
    <div className={`chat-main ${reading.layout === 'novel' ? 'novel' : ''} ${wallpaper ? 'has-art' : ''}`}
      data-scenery={activeScenery} style={{ ...style, ...wallpaper }}>
      <SceneryLayer scene={activeScenery} active={reading.motion} variant="chat"/>
      <header className="chat-head">
        <IconBtn label="返回" onClick={back}><ArrowLeft size={21}/></IconBtn>
        <div className="chat-name">
          <Portrait c={c} onReady={portraitLoaded}/>
          <div className="chat-title-stack">
            <b>{isUnified ? worldData.name : (thread.title || c.name)}</b>
            {isUnified && <button type="button" className="scene-pill-btn" disabled={busy} onClick={() => openPersistedStudio({ kind: 'worldStudio', tab: 'scenes' })} title="切换或新建场景">
              <MapPin size={12}/>{activeScene.title === worldData.name && presentChars.length <= 1 ? '当前场景' : activeScene.title}{presentChars.length > 1 ? ` · ${presentChars.length}人在场` : ''}
            </button>}
          </div>
        </div>

        {isUnified && <button type="button" className="clock-pill" onClick={() => openPersistedStudio({ kind: 'clock' })} title={worldData.clock?.label || '世界时钟'}>
          <Clock3 size={14}/><span>{compactClockLabel(worldData.clock)}</span>
        </button>}

        {isUnified && <IconBtn label="人物与场景配置" onClick={() => openPersistedStudio({ kind: 'config' })}><SlidersHorizontal size={18}/></IconBtn>}

        {isUnified && <button type="button" className={`god-head-btn ${drawerTab === 'god' ? 'active' : ''}`} onClick={() => {
          triggerHaptic('tick')
          const isSmall = matchMedia('(max-width: 1080px)').matches
          if (isSmall) {
            if (info && drawerTab === 'god') setInfo(false)
            else { setGodMounted(true); setDrawerTab('god'); setInfo(true) }
          } else {
            setDrawerTab(cur => {
              const next = cur === 'god' ? 'info' : 'god'
              if (next === 'god') setGodMounted(true)
              return next
            })
          }
        }} title="切换世界 Agent 旁聊">
          <Sparkles size={16}/><span>Agent</span>
        </button>}

        <IconBtn label="聊天外观" className="appearance-trigger" aria-haspopup="dialog" onClick={() => show({ kind: 'appearance' })}>
          <Palette size={19}/><span>{reading.layout === 'novel' ? '小说' : '外观'}</span>
        </IconBtn>
        {world ? <button type="button" className="world-return" onClick={back}>{world.name}</button>
          : isUnified ? null
          : group ? <IconBtn label="管理群聊" onClick={editGroup} disabled={busy}><Pencil size={18}/></IconBtn>
          : <>
            <HeartBtn {...heartProps}/>
            <IconBtn label="新建对话" onClick={startFresh}><MessageCirclePlus size={20}/></IconBtn>
          </>}
        {!world && <IconBtn className="info-toggle" label="世界与资料" onClick={() => { setDrawerTab('info'); setInfo(true) }}><PanelRight size={19}/></IconBtn>}
      </header>

      {!!hits.length && <div className="search-nav">
        <span>“{searchQuery}”</span><b>{safeCursor + 1} / {hits.length}</b>
        <IconBtn label="上一处" onClick={() => seek((safeCursor + hits.length - 1) % hits.length)}><ArrowUp size={17}/></IconBtn>
        <IconBtn label="下一处" onClick={() => seek((safeCursor + 1) % hits.length)}><ArrowDown size={17}/></IconBtn>
        <IconBtn label="结束查找" onClick={clearSearch}><X size={17}/></IconBtn>
      </div>}

      <div className="messages" ref={scroller} onClick={dismissKeyboardOnTap}>
        <div className="message-wrap">
          {group ? <div className="scene">
            <div><BookOpen size={15}/>{thread.branch || activeScene?.location || '多人场景'}<span>{c.subtitle}</span></div>
            {group.scene || '多人场景已开启，在场人物会按语境自然接话或沉默。'}
          </div> : <div className="chat-intro">
            <Portrait c={c}/><h2>{c.name}</h2><p>{c.subtitle}</p>
            {isUnified && activeScene?.description && <p className="intro-scene">{activeScene.description}</p>}
            {thread.branch && <small>{thread.branch}</small>}
          </div>}
          <MessageHistory
            messages={messages}
            c={c}
            art={art}
            busy={busy}
            onArt={onArt}
            onOpenAlbum={onOpenAlbum}
            canBranch={!isUnified && !!branch}
            onBranch={onBranchStable}
            scrollToEnd={scrollToEnd}
            voices={voices}
            hitIndex={hitIndex}
            searchQuery={searchQuery}
            onRestore={canRestoreLast ? onRestoreStable : null}
            onRetry={!busy && !pendingSave && canRetry ? onRetryStable : null}
            replacing={!!live?.replacing}
            settledIndex={settledIndex}
            showThoughts={reading.showThoughts}
            speechMode={reading.speechMode}
            scroller={scroller}
          />
          <div ref={setReplySlot}/>
          {live && <Message voices={voices} text={live.text} c={live.character} speaker={(group || live.character === narrator) && live.character.name} showThoughts={reading.showThoughts} speechMode={reading.speechMode} pending/>}
          {progress && <p className="running" role="status">{progress}</p>}
          {notice && <p className="tip">{notice}</p>}
          {pendingSave && <div role="alert" className="pending-save-box">
            <div className="pending-save-head">
              <strong>回复已生成，但尚未保存到服务器</strong>
              <span>{pendingSave.error}</span>
            </div>
            <div className="pending-save-preview">
              {pendingSave.userMessage?.content && <p><b>你：</b>{pendingSave.userMessage.content}</p>}
              {pendingSave.assistantMessages.map((m, i) => (
                <p key={i}><b>{m.speaker || '角色'}：</b>{m.content}</p>
              ))}
            </div>
            <div className="pending-save-actions">
              <button type="button" className="primary" disabled={savingPending} onClick={handleResavePending}>
                <RefreshCw size={14}/>{savingPending ? '保存中…' : '重新保存（不重复调用模型）'}
              </button>
              <button type="button" className="secondary" disabled={savingPending} onClick={handleDiscardPending}>
                放弃回复并放回输入框
              </button>
            </div>
          </div>}
          {(error || failedTurn) && <div role="alert" className="error-box">
            <span>{error || failedTurn?.error}</span>
            {conflictNotice && onRefreshWorld ? <button type="button" onClick={() => { setConflictNotice(false); setError(''); onRefreshWorld(worldData.id) }}><RefreshCw size={14}/>同步最新</button>
              : isUnified && failedTurn ? <div className="error-box-actions">
                <button type="button" disabled={busy || savingPaused || !!pendingSave} onClick={handleRetryFailedTurn}>重新发送</button>
                {failedTurn.userText && <button type="button" disabled={busy} onClick={handleRestoreFailedDraft}>放回输入框</button>}
              </div>
              : !isUnified && <button type="button" disabled={busy || savingPaused} onClick={() => {
                const plan = retryPlan.current
                if (plan && JSON.stringify(plan.expected) !== JSON.stringify(messages)) {
                  setError(''); warn('对话已有新消息，请根据最新内容重新发送。'); return
                }
                if (plan) runLegacy(plan.next, plan.queue, plan.replacing, plan.choose)
              }}>重试</button>}
          </div>}
        </div>
      </div>

      <div className="compose-wrap">
        {world ? <fieldset disabled={busy || savingPaused} className="world-controls" aria-label="岛上行动">{world.actions}</fieldset> :
          <div className="studio-tools">{toolButtons}</div>}
        {group && (invalidGroup ? <button type="button" className="error-box" onClick={editGroup}>请补齐至少两位不同名字的角色 · 管理群聊</button> :
          <div className="targets" aria-label="指定本轮发言角色">
            <button type="button" aria-pressed={!selected && effectiveSpeechMode === 'smart'} onClick={() => { triggerHaptic('tick'); setTarget(''); setSpeechOverride('smart') }} disabled={busy}><Sparkles size={14}/>智能</button>
            {isUnified && <button type="button" aria-pressed={!selected && effectiveSpeechMode === 'ensemble'} onClick={() => { triggerHaptic('tick'); setTarget(''); setSpeechOverride('ensemble') }} disabled={busy} title="无秘密冲突时 1 次调用生成多人互动"><Zap size={14}/>同屏</button>}
            <button type="button" aria-pressed={!selected && effectiveSpeechMode === 'all'} onClick={() => { triggerHaptic('tick'); setTarget(''); setSpeechOverride('all') }} disabled={busy}>全员</button>
            {members.map(m => <button key={m.id} type="button" aria-label={`@${m.name}`} aria-pressed={selected === m.id} onClick={() => { triggerHaptic('tick'); setSpeechOverride('all'); setTarget(m.id === selected ? '' : m.id); input.current.focus() }} disabled={busy}><Portrait c={m}/><span className="target-name"><span>@</span>{m.name}</span></button>)}
          </div>)}
        <Composer key={thread.id} {...{ scroller, follow, immersive }} restoredDraft={restoredDraft && (!restoredDraft.sceneKey || restoredDraft.sceneKey === sceneKey) ? restoredDraft : null} onRestoredDraftConsumed={consumeRestoredDraft} savingPaused={savingPaused || Boolean(pendingSave)} clearTarget={() => setTarget('')} hasModel={models.some(m => m.purpose === 'text')} openTools={world ? null : () => show({ kind: 'tools' })} openFormatHelp={openFormatHelp} {...{ input, send, stream, replySlot, suggestions, c, selected, smart, live, busy, invalidGroup, settings, currentModel, drafts }} threadId={thread.id}/>
      </div>
    </div>

    {studio?.kind === 'appearance' && <Appearance settings={reading} portraitColor={portraitColor} character={group ? members[0] : c}
      wallpaper={wallpaper} close={() => show(null)} save={applyReading}/>}
    {studio?.kind === 'format' && <FormatGuideDialog close={() => show(null)} openAppearance={() => show({ kind: 'appearance' })}/>}
    {studio?.kind === 'tools' && <Dialog title="聊天工具" close={() => show(null)}>
      <div className="tool-grid">
        {toolButtons}
        {isUnified && !worldData.previewOnly && <button type="button" onClick={() => show({ kind: 'clock' })}><Clock3 size={15}/>世界时钟</button>}
        {isUnified && !worldData.previewOnly && <button type="button" onClick={() => show({ kind: 'config' })}><SlidersHorizontal size={15}/>运行配置</button>}
        <button type="button" aria-label="格式说明" onClick={openFormatHelp}><CircleHelp size={15}/>格式说明</button>
      </div>
      <p className="tool-note">{group ? '「续聊一轮」不发送草稿。「旁白」和「续聊一轮」' : '「旁白」'}会直接请求模型。</p>
    </Dialog>}
    {studio?.kind === 'journal' && !isUnified && <Journal {...studioProps}/>}
    {studio?.kind === 'art' && <ArtStudio {...studioProps} {...studio} art={art} onArtChange={onArtChange}/>}
    {studio?.kind === 'clock' && isUnified && <WorldClockDialog world={worldData} scene={activeScene} onApplied={w => onWorldUpdated?.(w)} close={() => show(null)}/>}
    {studio?.kind === 'config' && isUnified && <ConfigMenuDialog world={worldData} scene={activeScene} onApplied={w => onWorldUpdated?.(w)} close={() => show(null)}/>}
    {studio?.kind === 'worldStudio' && isUnified && <WorldStudioDialog
      world={worldData} scene={activeScene} data={data} characters={libraryCharacters}
      initialTab={studio.tab || 'cast'} onApplied={w => onWorldUpdated?.(w)}
      onSwitchScene={sid => onSwitchScene?.(sid)} settings={settings} close={() => show(null)}/>}

    {info && <button type="button" className="backdrop info-toggle" aria-label="收起侧边面板" onClick={() => setInfo(false)}/>}
    <span className="bio-drag-backdrop" aria-hidden="true"/>
    {!world && <section ref={drawer} role={info ? 'dialog' : undefined} aria-label="世界与 Agent 面板" aria-modal={info || undefined}
      className={`bio ${info ? 'show' : ''} ${isUnified && drawerTab === 'god' ? 'god-mode' : ''}`} style={style}>
      <IconBtn className="info-toggle" label="关闭面板" onClick={() => setInfo(false)}><X size={19}/></IconBtn>
      {isUnified ? <>
        <div className="bio-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={drawerTab === 'info'} onClick={() => { triggerHaptic('tick'); setDrawerTab('info') }}><Earth size={14}/>世界与人物</button>
          <button type="button" role="tab" aria-selected={drawerTab === 'god'} onClick={() => { triggerHaptic('tick'); setGodMounted(true); setDrawerTab('god') }}><Sparkles size={14}/>世界 Agent</button>
        </div>
        {(godMounted || drawerTab === 'god') && <DirectorPanel
          world={worldData}
          scene={activeScene}
          currentModel={currentModel}
          openSettings={settings}
          onWorldUpdated={w => onWorldUpdated?.(w)}
          onRegenerateLast={() => { setInfo(false); retryLast() }}
          canRegenerate={!busy && canRetry && last?.role === 'assistant'}
          disabled={busy || savingPaused || Boolean(pendingSave)}
          hidden={drawerTab !== 'god'}
          onBusyChange={setGodBusy}
        />}
        <div className="bio-world-body" hidden={drawerTab !== 'info'}>
          <div className="bio-world-head">
            <h2>{worldData.name}</h2>
            <small>{worldData.genre} · {worldData.clock?.label}</small>
          </div>
          {worldData.premise && <p className="bio-premise">{worldData.premise}</p>}
          {(worldData.directorNotes || activeScene.tempDirection) && <div className="bio-directions">
            {activeScene.tempDirection && <div className="dir-pill"><b>本场临时指引：</b>{activeScene.tempDirection}</div>}
            {worldData.directorNotes && <div className="dir-pill"><b>长期方向：</b>{worldData.directorNotes}</div>}
          </div>}

          <div className="bio-section-head">
            <h3>世界人物志 · {worldData.characters.length}</h3>
            {!worldData.previewOnly && <button type="button" className="text-btn" onClick={() => { setInfo(false); show({ kind: 'worldStudio', tab: 'cast' }) }}>管理</button>}
          </div>
          <div className="bio-cast-list">
            {worldData.characters.map(ch => {
              const present = activeScene.presentIds.includes(ch.id)
              return <div key={ch.id} className={`member-row bio-char ${present ? 'present' : 'away'}`}>
                <Portrait c={ch} onReady={portraitLoaded}/>
                <span>
                  <b>{ch.name}{ch.kind === 'npc' && <em className="npc-tag">NPC</em>}</b>
                  <small>{ch.activity || ch.subtitle || (present ? '当前在场' : '未在当前场景')}</small>
                </span>
                {!worldData.previewOnly && <button type="button" className="presence-btn" disabled={busy || godBusy} onClick={() => quickTogglePresence(ch)}>
                  {present ? '离场' : '拉入'}
                </button>}
              </div>
            })}
          </div>

          {worldData.scenes.length > 0 && <>
            <div className="bio-section-head">
              <h3>场景切换 · {worldData.scenes.length}</h3>
              {!worldData.previewOnly && <button type="button" className="text-btn" onClick={() => { setInfo(false); show({ kind: 'worldStudio', tab: 'scenes' }) }}>+ 场景</button>}
            </div>
            <div className="bio-scene-list">
              {worldData.scenes.map(s => <button key={s.id} type="button" disabled={busy || godBusy} className={`bio-scene-btn ${s.id === activeScene.id ? 'active' : ''}`}
                onClick={() => { setInfo(false); onSwitchScene?.(s.id) }}>
                <MapPin size={14}/><span>{s.title}</span><small>{s.presentIds.length}人</small>
              </button>)}
            </div>
          </>}

          {!worldData.previewOnly && <div className="bio-quick-actions">
            <button type="button" onClick={() => { setInfo(false); show({ kind: 'worldStudio', tab: 'memories' }) }}><Brain size={16}/>记忆库 ({worldData.memories.length})</button>
            <button type="button" onClick={() => { setInfo(false); show({ kind: 'worldStudio', tab: 'relations' }) }}><UsersRound size={16}/>关系网 ({worldData.relations.length})</button>
            <button type="button" onClick={() => { setInfo(false); show({ kind: 'config' }) }}><SlidersHorizontal size={16}/>人物与场景配置</button>
            <button type="button" onClick={() => { setInfo(false); show({ kind: 'clock' }) }}><Clock3 size={16}/>调整世界时间</button>
            {!group && <button type="button" onClick={() => { setInfo(false); startFresh() }}><MessageCirclePlus size={16}/>和{c.name}新开世界</button>}
            {onDeleteWorld && <button type="button" className="danger-row" onClick={() => {
              if (window.confirm(`确定永久删除世界「${worldData.name}」吗？无法撤销。`)) { setInfo(false); onDeleteWorld(worldData.id) }
            }}><Trash2 size={16}/>删除此世界</button>}
          </div>}
        </div>
      </> : <>
        {group ? <>
          <h2>{c.name}</h2><p>{group.scene || '自由聊天'}</p>
          <h3 className="members-title">群成员 · {members.length} 位 AI 角色</h3>
          {members.map(m => <div key={m.id} className="member-row"><Portrait c={m} onReady={portraitLoaded}/><span>{m.name}<small>{m.subtitle}</small></span></div>)}
          <button type="button" onClick={editGroup} disabled={busy}><Pencil/>修改群名和成员</button>
        </> : <>
          <Portrait c={c} full/><h2>{c.name}</h2><p>{c.subtitle}</p><div>{c.tags.map(tag => <span className="tag" key={tag}>{tag}</span>)}</div>
          {c.feature && <p>{c.feature}</p>}
          {script && <div className="role-scenario">
            <h3 className="members-title">和{c.name}一起群聊</h3>
            <ScenarioCard {...{ script, startScenario }} disabled={busy}/>
          </div>}
          <button type="button" onClick={startFresh}><MessageCirclePlus/>新建对话</button>
          {data.custom.some(item => item.id === c.id) && <button type="button" onClick={() => modal({ kind: 'edit', c })}><Pencil/>编辑角色</button>}
        </>}
        {!previewOnly && <button type="button" onClick={() => modal({ kind: 'deleteThread', id: thread.id })}><Trash2/>删除对话</button>}
      </>}
    </section>}
  </div>
}
