import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  breatheVars,
  detectLiveCanvasCap,
  detectLiveVideoCap,
  portraitBreathConfig,
  selectLiveSlots,
} from './live-portraits-core.js'
import { getLivePortraitEngine } from './live-portrait-engine.js'

export { selectLiveSlots, breatheVars, detectLiveVideoCap, detectLiveCanvasCap, portraitBreathConfig }

function currentEnvVideoCap() {
  if (typeof window === 'undefined') return 0
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection
  return detectLiveVideoCap({
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    saveData: conn?.saveData,
    effectiveType: conn?.effectiveType,
    hardwareConcurrency: navigator.hardwareConcurrency || 8,
    deviceMemory: navigator.deviceMemory || 8,
  })
}

function currentEnvCanvasCap() {
  if (typeof window === 'undefined') return 0
  return detectLiveCanvasCap({
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    hardwareConcurrency: navigator.hardwareConcurrency || 8,
    deviceMemory: navigator.deviceMemory || 8,
    viewportWidth: window.innerWidth || 1280,
  })
}

let cachedLivePromise = null

export function fetchLivePortraitMap() {
  if (typeof window === 'undefined') return Promise.resolve({})
  if (!cachedLivePromise) {
    cachedLivePromise = fetch('/api/portraits/live', { cache: 'no-store' })
      .then(res => (res.ok ? res.json() : { live: {} }))
      .then(data => (data && typeof data.live === 'object' ? data.live : {}))
      .catch(() => ({}))
  }
  return cachedLivePromise
}

export function useLivePortraitMap() {
  const [map, setMap] = useState({})
  useEffect(() => {
    let active = true
    fetchLivePortraitMap().then(live => { if (active) setMap(live) })
    return () => { active = false }
  }, [])
  return map
}

const LivePoolContext = createContext(null)

function setsEqual(a, b) {
  return a.size === b.size && [...a].every(id => b.has(id))
}

export function LivePortraitPool({ containerRef, paused = false, children }) {
  const slotsRef = useRef(new Map()) // slotId -> { el, kind, hasVideo, visible, ratio, hovered }
  const observerRef = useRef(null)
  const timerRef = useRef(0)
  const [activeVideoIds, setActiveVideoIds] = useState(() => new Set())
  const [activeCanvasIds, setActiveCanvasIds] = useState(() => new Set())
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const recompute = useCallback(() => {
    if (pausedRef.current || document.hidden || document.querySelector('dialog[open]')) {
      setActiveVideoIds(prev => (prev.size ? new Set() : prev))
      setActiveCanvasIds(prev => (prev.size ? new Set() : prev))
      return
    }
    const videoCap = currentEnvVideoCap()
    const canvasCap = currentEnvCanvasCap()
    if (videoCap <= 0 && canvasCap <= 0) {
      setActiveVideoIds(prev => (prev.size ? new Set() : prev))
      setActiveCanvasIds(prev => (prev.size ? new Set() : prev))
      return
    }
    const rootEl = containerRef?.current
    const rootRect = rootEl
      ? rootEl.getBoundingClientRect()
      : { top: 0, height: window.innerHeight || 800 }
    const centerY = rootRect.top + rootRect.height * 0.48

    const allCandidates = []
    for (const [id, slot] of slotsRef.current.entries()) {
      if (!slot.el?.isConnected) continue
      const rect = slot.el.getBoundingClientRect()
      const midY = rect.top + rect.height / 2
      allCandidates.push({
        id,
        kind: slot.kind,
        hasVideo: slot.hasVideo,
        visible: slot.visible && rect.width > 0 && rect.height > 0,
        ratio: slot.ratio,
        hovered: slot.hovered,
        distFromCenter: Math.abs(midY - centerY),
      })
    }

    const nextVideos = videoCap > 0
      ? selectLiveSlots(allCandidates.filter(c => c.hasVideo), { maxTotal: videoCap, maxHero: 1 })
      : new Set()

    const nextCanvases = canvasCap > 0
      ? selectLiveSlots(allCandidates.filter(c => !nextVideos.has(c.id)), { maxTotal: canvasCap, maxHero: 1 })
      : new Set()

    setActiveVideoIds(prev => (setsEqual(prev, nextVideos) ? prev : nextVideos))
    setActiveCanvasIds(prev => (setsEqual(prev, nextCanvases) ? prev : nextCanvases))
  }, [containerRef])

  const scheduleRecompute = useCallback((delay = 0) => {
    clearTimeout(timerRef.current)
    if (delay <= 0) recompute()
    else timerRef.current = setTimeout(recompute, delay)
  }, [recompute])

  useEffect(() => {
    const rootEl = containerRef?.current || null
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(entries => {
          for (const entry of entries) {
            const id = entry.target.dataset.liveSlotId
            const slot = id && slotsRef.current.get(id)
            if (!slot) continue
            slot.visible = entry.isIntersecting && entry.intersectionRatio > 0.08
            slot.ratio = entry.intersectionRatio
          }
          scheduleRecompute(70)
        }, { root: rootEl, threshold: [0, 0.1, 0.4, 0.75] })
      : null
    observerRef.current = io

    for (const slot of slotsRef.current.values()) {
      if (slot.el && io) io.observe(slot.el)
    }

    const onScroll = () => scheduleRecompute(120)
    const onResize = () => scheduleRecompute(160)
    const onVis = () => scheduleRecompute(0)
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const onMq = () => scheduleRecompute(0)

    rootEl?.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    document.addEventListener('visibilitychange', onVis)
    mq?.addEventListener?.('change', onMq)
    scheduleRecompute(40)

    return () => {
      clearTimeout(timerRef.current)
      io?.disconnect()
      observerRef.current = null
      rootEl?.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVis)
      mq?.removeEventListener?.('change', onMq)
    }
  }, [containerRef, scheduleRecompute])

  useEffect(() => {
    scheduleRecompute(paused ? 0 : 70)
  }, [paused, scheduleRecompute])

  const register = useCallback((id, el, kind, hasVideo = false) => {
    if (!id || !el) return () => {}
    el.dataset.liveSlotId = id
    const slot = { el, kind, hasVideo, visible: true, ratio: 1, hovered: false }
    slotsRef.current.set(id, slot)
    observerRef.current?.observe(el)
    scheduleRecompute(50)
    return () => {
      observerRef.current?.unobserve(el)
      slotsRef.current.delete(id)
      scheduleRecompute(50)
    }
  }, [scheduleRecompute])

  const setHovered = useCallback((id, hovered) => {
    const slot = slotsRef.current.get(id)
    if (!slot || slot.hovered === hovered) return
    slot.hovered = hovered
    scheduleRecompute(hovered ? 80 : 120)
  }, [scheduleRecompute])

  const ctx = useMemo(
    () => ({ activeIds: activeVideoIds, activeVideoIds, activeCanvasIds, register, setHovered }),
    [activeVideoIds, activeCanvasIds, register, setHovered],
  )
  return <LivePoolContext.Provider value={ctx}>{children}</LivePoolContext.Provider>
}

/**
 * Progressive-enhancement living portrait renderer (Scheme A + optional MP4 slot):
 * 1. Always paints the crisp static .webp underneath (instant paint, zero flicker).
 * 2. If a real .mp4/.webm clip exists AND wins a video slot -> crossfades hardware video.
 * 3. Otherwise (all 33 built-in roles + any user-uploaded custom role!) -> attaches to the
 *    single shared WebGL living-portrait engine for subtle localized chest/shoulder breathing,
 *    face-safe rigid head coupling, character-mood floating dust/starlight, and pointer depth.
 * 4. If WebGL is unavailable or reduced-motion is enabled -> stays cleanly on static .webp
 *    (with gentle CSS fallback when motion is allowed).
 */
export function LivePortraitMedia({
  c,
  liveSrc,
  slotId,
  kind = 'card',
  className = '',
  style,
  loading,
  activeOverride,
  onPlayingChange,
}) {
  const pool = useContext(LivePoolContext)
  const wrapRef = useRef(null)
  const imgRef = useRef(null)
  const canvasRef = useRef(null)
  const videoRef = useRef(null)
  const [videoReady, setVideoReady] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const [canvasReady, setCanvasReady] = useState(false)
  const [envState, setEnvState] = useState(() => ({
    video: currentEnvVideoCap() > 0 && (typeof document === 'undefined' || !document.hidden),
    canvas: currentEnvCanvasCap() > 0 && (typeof document === 'undefined' || !document.hidden),
  }))

  const src = (!videoFailed && (liveSrc || c?.motion)) || ''
  const objectPosition = style?.objectPosition || c?.position

  const breathConfig = useMemo(
    () => portraitBreathConfig(c, { positionStr: objectPosition }),
    [c, objectPosition],
  )

  const shouldPlayVideo = Boolean(src) && (
    activeOverride !== undefined
      ? Boolean(activeOverride && envState.video)
      : Boolean(pool?.activeVideoIds.has(slotId))
  )

  const shouldRunCanvas = !shouldPlayVideo && (
    activeOverride !== undefined
      ? Boolean(activeOverride && envState.canvas)
      : Boolean(pool?.activeCanvasIds.has(slotId))
  )

  // Listen to visibility/reduced-motion when running outside LivePortraitPool (e.g. RolePreview)
  useEffect(() => {
    if (activeOverride !== true || typeof window === 'undefined') return
    const sync = () => setEnvState({
      video: currentEnvVideoCap() > 0 && !document.hidden,
      canvas: currentEnvCanvasCap() > 0 && !document.hidden,
    })
    sync()
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    document.addEventListener('visibilitychange', sync)
    mq?.addEventListener?.('change', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      mq?.removeEventListener?.('change', sync)
    }
  }, [activeOverride])

  // Register every portrait slot (with or without MP4) in LivePortraitPool
  useEffect(() => {
    if (!pool || !wrapRef.current || activeOverride !== undefined) return
    return pool.register(slotId, wrapRef.current, kind, Boolean(src))
  }, [pool, slotId, kind, src, activeOverride])

  // Optional MP4 playback lifecycle
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    if (shouldPlayVideo) {
      const p = v.play()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } else {
      v.pause()
      setVideoReady(false)
    }
  }, [shouldPlayVideo, src])

  // Shared WebGL living-portrait canvas lifecycle
  useEffect(() => {
    if (!shouldRunCanvas) {
      setCanvasReady(false)
      return
    }
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    const engine = getLivePortraitEngine()
    const detach = engine.attach(slotId, {
      canvas,
      img,
      config: breathConfig,
      kind,
      onFirstFrame: () => setCanvasReady(true),
    })
    return () => {
      detach()
      setCanvasReady(false)
    }
  }, [shouldRunCanvas, slotId, kind])

  // Keep config/image updates synced without detaching the active canvas
  useEffect(() => {
    if (!shouldRunCanvas) return
    getLivePortraitEngine().updateSlot(slotId, { img: imgRef.current, config: breathConfig })
  }, [shouldRunCanvas, slotId, breathConfig, c.image])

  // Bind desktop hover & subtle pointer parallax on the interactive container (.card / .hero / .preview-poster)
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap || typeof window === 'undefined') return
    const host = wrap.closest('.card, .hero, .preview-poster') || wrap
    const onMove = e => {
      if (e.pointerType !== 'mouse') return
      if (shouldRunCanvas) {
        const rect = host.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2
          const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2
          getLivePortraitEngine().setPointer(slotId, nx, ny)
        }
      }
    }
    const onEnter = e => {
      if (e.pointerType !== 'mouse') return
      if (pool && activeOverride === undefined) pool.setHovered(slotId, true)
    }
    const onLeave = () => {
      if (pool && activeOverride === undefined) pool.setHovered(slotId, false)
      if (shouldRunCanvas) getLivePortraitEngine().setPointer(slotId, 0, 0)
    }
    host.addEventListener('pointerenter', onEnter, { passive: true })
    host.addEventListener('pointermove', onMove, { passive: true })
    host.addEventListener('pointerleave', onLeave, { passive: true })
    return () => {
      host.removeEventListener('pointerenter', onEnter)
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
    }
  }, [slotId, pool, activeOverride, shouldRunCanvas])

  const isLive = (videoReady && shouldPlayVideo) || (canvasReady && shouldRunCanvas)

  useEffect(() => {
    onPlayingChange?.(isLive)
    return () => onPlayingChange?.(false)
  }, [isLive, onPlayingChange])

  return <span
    ref={wrapRef}
    className={`live-media ${isLive ? 'is-live' : ''} ${shouldRunCanvas ? 'has-canvas' : ''} ${canvasReady && shouldRunCanvas ? 'is-canvas-live' : ''} ${className}`.trim()}
  >
    <img
      ref={imgRef}
      className="live-poster"
      style={{ ...style, objectPosition }}
      src={c.image}
      loading={loading}
      alt=""
      draggable={false}
      onLoad={() => {
        if (shouldRunCanvas) getLivePortraitEngine().kickLoop()
      }}
    />
    {shouldRunCanvas && <canvas
      ref={canvasRef}
      className={`live-canvas ${canvasReady ? 'is-ready' : ''}`}
      aria-hidden="true"
    />}
    {shouldPlayVideo && <video
      ref={videoRef}
      className={`live-video ${videoReady ? 'is-ready' : ''}`}
      style={{ objectPosition }}
      src={src}
      muted
      loop
      playsInline
      autoPlay
      preload="metadata"
      disablePictureInPicture
      aria-hidden="true"
      onLoadedData={() => setVideoReady(true)}
      onPlaying={() => setVideoReady(true)}
      onError={() => { setVideoFailed(true); setVideoReady(false) }}
    />}
  </span>
}
