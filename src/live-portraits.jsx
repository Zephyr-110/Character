import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  breatheVars,
  detectLiveCanvasCap,
  detectLiveVideoCap,
  portraitBreathConfig,
  portraitCssVars,
  selectLiveSlots,
} from './live-portraits-core.js'
import { mountDirectLivePortrait } from './live-portrait-engine.js'

export {
  selectLiveSlots,
  breatheVars,
  detectLiveVideoCap,
  detectLiveCanvasCap,
  portraitBreathConfig,
  portraitCssVars,
}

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

function currentEnvShaderAllowed() {
  if (typeof window === 'undefined') return false
  return detectLiveCanvasCap({
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    hardwareConcurrency: navigator.hardwareConcurrency || 8,
    deviceMemory: navigator.deviceMemory || 8,
    viewportWidth: window.innerWidth || 1280,
  }) > 0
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

/**
 * Lightweight viewport scheduler:
 * - Caps optional MP4/WebM hardware video decoders at 4 (2 on low-end).
 * - Tracks Hero visibility (with generous 160px preload margin) so Hero's single
 *   direct WebGL canvas pauses when scrolled far offscreen or when modals open.
 * - Character grid cards run natively on the browser GPU compositor thread (zero
 *   WebGL/JS overhead), so they breathe immediately without waiting on this pool.
 */
export function LivePortraitPool({ containerRef, paused = false, children }) {
  const slotsRef = useRef(new Map()) // slotId -> { el, kind, hasVideo, visible, ratio, hovered }
  const observerRef = useRef(null)
  const timerRef = useRef(0)
  const [activeVideoIds, setActiveVideoIds] = useState(() => new Set())
  const [activeHeroIds, setActiveHeroIds] = useState(() => new Set())
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const recompute = useCallback(() => {
    if (pausedRef.current || document.hidden || document.querySelector('dialog[open]')) {
      setActiveVideoIds(prev => (prev.size ? new Set() : prev))
      setActiveHeroIds(prev => (prev.size ? new Set() : prev))
      return
    }
    const videoCap = currentEnvVideoCap()
    const shaderOk = currentEnvShaderAllowed()
    if (videoCap <= 0 && !shaderOk) {
      setActiveVideoIds(prev => (prev.size ? new Set() : prev))
      setActiveHeroIds(prev => (prev.size ? new Set() : prev))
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

    const nextHeroes = shaderOk
      ? selectLiveSlots(
          allCandidates.filter(c => c.kind === 'hero' && !nextVideos.has(c.id)),
          { maxTotal: 1, maxHero: 1 },
        )
      : new Set()

    setActiveVideoIds(prev => (setsEqual(prev, nextVideos) ? prev : nextVideos))
    setActiveHeroIds(prev => (setsEqual(prev, nextHeroes) ? prev : nextHeroes))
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
            slot.visible = entry.isIntersecting
            slot.ratio = entry.intersectionRatio
          }
          scheduleRecompute(60)
        }, { root: rootEl, rootMargin: '160px 0px', threshold: [0, 0.1, 0.5] })
      : null
    observerRef.current = io

    for (const slot of slotsRef.current.values()) {
      if (slot.el && io) io.observe(slot.el)
    }

    const onScroll = () => scheduleRecompute(140)
    const onVis = () => scheduleRecompute(0)
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const onMq = () => scheduleRecompute(0)

    rootEl?.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('visibilitychange', onVis)
    mq?.addEventListener?.('change', onMq)
    scheduleRecompute(0)

    return () => {
      clearTimeout(timerRef.current)
      io?.disconnect()
      observerRef.current = null
      rootEl?.removeEventListener('scroll', onScroll)
      document.removeEventListener('visibilitychange', onVis)
      mq?.removeEventListener?.('change', onMq)
    }
  }, [containerRef, scheduleRecompute])

  useEffect(() => {
    scheduleRecompute(paused ? 0 : 40)
  }, [paused, scheduleRecompute])

  const register = useCallback((id, el, kind, hasVideo = false) => {
    if (!id || !el) return () => {}
    el.dataset.liveSlotId = id
    const slot = { el, kind, hasVideo, visible: true, ratio: 1, hovered: false }
    slotsRef.current.set(id, slot)
    observerRef.current?.observe(el)
    scheduleRecompute(0)
    return () => {
      observerRef.current?.unobserve(el)
      slotsRef.current.delete(id)
      scheduleRecompute(40)
    }
  }, [scheduleRecompute])

  const setHovered = useCallback((id, hovered) => {
    const slot = slotsRef.current.get(id)
    if (!slot || slot.hovered === hovered) return
    slot.hovered = hovered
    scheduleRecompute(hovered ? 80 : 120)
  }, [scheduleRecompute])

  const ctx = useMemo(
    () => ({ activeIds: activeVideoIds, activeVideoIds, activeHeroIds, register, setHovered }),
    [activeVideoIds, activeHeroIds, register, setHovered],
  )
  return <LivePoolContext.Provider value={ctx}>{children}</LivePoolContext.Provider>
}

/**
 * Zero-flicker, 60fps living portrait renderer:
 * - Hero & RolePreview: Direct single-context WebGL shader (localized chest/shoulder
 *   breathing, face-safe head float, hair breeze, smooth non-blinking bokeh, pointer depth).
 * - Character Grid Cards (all 33 built-in + custom roles): 100% pure GPU compositor layers
 *   (organic torso-anchored chest breathing + mood rim-light breath + seamless drifting dust).
 *   Zero JS/WebGL/canvas readback overhead -> instant start, zero flicker, locked 60fps scroll.
 * - Optional MP4/WebM clip in portraits/<id>.mp4 seamlessly overrides either track.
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
  const engineRef = useRef(null)
  const [videoReady, setVideoReady] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const [canvasReady, setCanvasReady] = useState(false)
  const [envState, setEnvState] = useState(() => ({
    video: currentEnvVideoCap() > 0 && (typeof document === 'undefined' || !document.hidden),
    shader: currentEnvShaderAllowed() && (typeof document === 'undefined' || !document.hidden),
  }))

  const isFeatured = kind === 'hero' || kind === 'preview'
  const src = (!videoFailed && (liveSrc || c?.motion)) || ''
  const objectPosition = style?.objectPosition || c?.position

  const breathConfig = useMemo(
    () => portraitBreathConfig(c, { positionStr: objectPosition }),
    [c, objectPosition],
  )

  const cssVars = useMemo(
    () => (isFeatured ? undefined : portraitCssVars(c, { positionStr: objectPosition })),
    [isFeatured, c, objectPosition],
  )

  const shouldPlayVideo = Boolean(src) && (
    activeOverride !== undefined
      ? Boolean(activeOverride && envState.video)
      : Boolean(pool?.activeVideoIds.has(slotId))
  )

  const shouldRunShader = isFeatured && !shouldPlayVideo && (
    activeOverride !== undefined
      ? Boolean(activeOverride && envState.shader)
      : Boolean(pool?.activeHeroIds.has(slotId))
  )

  // Listen to visibility/reduced-motion when running outside LivePortraitPool (e.g. RolePreview)
  useEffect(() => {
    if (activeOverride !== true || typeof window === 'undefined') return
    const sync = () => setEnvState({
      video: currentEnvVideoCap() > 0 && !document.hidden,
      shader: currentEnvShaderAllowed() && !document.hidden,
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

  // Only register slots that actually need pooling (Hero shader or portraits with MP4 video)
  useEffect(() => {
    if (!pool || !wrapRef.current || activeOverride !== undefined) return
    if (!isFeatured && !src) return
    return pool.register(slotId, wrapRef.current, kind, Boolean(src))
  }, [pool, slotId, kind, isFeatured, src, activeOverride])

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

  // Direct zero-readback WebGL lifecycle (Hero & RolePreview only)
  useEffect(() => {
    if (!shouldRunShader) {
      setCanvasReady(false)
      return
    }
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    const ctrl = mountDirectLivePortrait({
      canvas,
      img,
      config: breathConfig,
      onFirstFrame: () => setCanvasReady(true),
    })
    engineRef.current = ctrl
    return () => {
      ctrl?.destroy()
      engineRef.current = null
      setCanvasReady(false)
    }
  }, [shouldRunShader, slotId])

  useEffect(() => {
    engineRef.current?.update({ img: imgRef.current, config: breathConfig })
  }, [breathConfig, c.image])

  // Smooth desktop cursor parallax for Hero/Preview shader & hover video priority
  useEffect(() => {
    if (!shouldRunShader && !src) return
    const wrap = wrapRef.current
    if (!wrap || typeof window === 'undefined') return
    const host = wrap.closest('.card, .hero, .preview-poster') || wrap
    const onMove = e => {
      if (e.pointerType !== 'mouse' || !engineRef.current) return
      const rect = host.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2
        const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2
        engineRef.current.setPointer(nx, ny)
      }
    }
    const onEnter = e => {
      if (e.pointerType !== 'mouse') return
      if (src && pool && activeOverride === undefined) pool.setHovered(slotId, true)
    }
    const onLeave = () => {
      if (src && pool && activeOverride === undefined) pool.setHovered(slotId, false)
      engineRef.current?.setPointer(0, 0)
    }
    host.addEventListener('pointerenter', onEnter, { passive: true })
    host.addEventListener('pointermove', onMove, { passive: true })
    host.addEventListener('pointerleave', onLeave, { passive: true })
    return () => {
      host.removeEventListener('pointerenter', onEnter)
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
    }
  }, [slotId, pool, activeOverride, shouldRunShader, src])

  const isLive = (videoReady && shouldPlayVideo) || (canvasReady && shouldRunShader)

  useEffect(() => {
    onPlayingChange?.(isLive)
    return () => onPlayingChange?.(false)
  }, [isLive, onPlayingChange])

  return <span
    ref={wrapRef}
    style={cssVars}
    className={`live-media ${isLive ? 'is-live' : ''} ${shouldRunShader ? 'has-canvas' : ''} ${canvasReady && shouldRunShader ? 'is-canvas-live' : ''} ${className}`.trim()}
  >
    <img
      ref={imgRef}
      className="live-poster"
      style={{ ...style, objectPosition }}
      src={c.image}
      loading={loading}
      alt=""
      draggable={false}
      onLoad={() => engineRef.current?.kick()}
    />
    {!isFeatured && !shouldPlayVideo && <>
      <span className="live-light" aria-hidden="true"/>
      <span className="live-dust" aria-hidden="true"/>
    </>}
    {shouldRunShader && <canvas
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
