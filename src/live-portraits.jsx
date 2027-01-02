import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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

const EMPTY_MANIFEST = { live: {}, layers: {} }
let cachedLivePromise = null

export function fetchLivePortraitMap() {
  if (typeof window === 'undefined') return Promise.resolve(EMPTY_MANIFEST)
  if (!cachedLivePromise) {
    cachedLivePromise = fetch('/api/portraits/live', { cache: 'no-store' })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then(data => ({
        live: data && typeof data.live === 'object' ? data.live : {},
        layers: data && typeof data.layers === 'object' ? data.layers : {},
      }))
      .catch(() => {
        // Never permanently poison the cache on 401 or transient network failures
        cachedLivePromise = null
        return EMPTY_MANIFEST
      })
  }
  return cachedLivePromise
}

export function useLivePortraitMap() {
  const [manifest, setManifest] = useState(EMPTY_MANIFEST)
  useEffect(() => {
    let active = true
    fetchLivePortraitMap().then(next => { if (active) setManifest(next) })
    return () => { active = false }
  }, [])
  return manifest
}

const LivePoolContext = createContext(null)

function setsEqual(a, b) {
  return a.size === b.size && [...a].every(id => b.has(id))
}

/**
 * Lightweight viewport scheduler:
 * - Caps optional MP4/WebM hardware video decoders at 4 (2 on low-end).
 * - Tracks Hero visibility (with generous 160px preload margin) so Hero's single
 *   direct WebGL canvas (when unsplit) pauses when scrolled far offscreen or behind modals.
 * - Character grid cards and 2.5D split-layer portraits run natively on the browser GPU
 *   compositor thread (zero WebGL/JS overhead), so they breathe immediately from frame 0.
 */
export function LivePortraitPool({ containerRef, paused = false, children }) {
  const slotsRef = useRef(new Map()) // slotId -> { el, kind, hasVideo, visible, ratio, hovered }
  const watchedRef = useRef(new Set()) // all mounted .live-media elements for zero-React offscreen pause
  const observerRef = useRef(null)
  const visObserverRef = useRef(null)
  const preloadObserverRef = useRef(null)
  const timerRef = useRef(0)
  const [activeVideoIds, setActiveVideoIds] = useState(() => new Set())
  const [activeHeroIds, setActiveHeroIds] = useState(() => new Set())
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const recompute = useCallback(() => {
    if (!slotsRef.current.size) {
      setActiveVideoIds(prev => (prev.size ? new Set() : prev))
      setActiveHeroIds(prev => (prev.size ? new Set() : prev))
      return
    }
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

    // Direct DOM toggle of data-offscreen (zero React re-renders!) with compact 60px pre-warm margin
    // so only visible/imminent cards animate (8-10 on desktop, 4-5 on mobile).
    const visIo = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (entry.isIntersecting) entry.target.removeAttribute('data-offscreen')
            else entry.target.setAttribute('data-offscreen', '')
          }
        }, { root: rootEl, rootMargin: '60px 0px', threshold: 0 })
      : null
    visObserverRef.current = visIo

    // Generous 750px (~2.5 rows) lookahead preloader: upgrades upcoming lazy <img>s to eager
    // before they enter the viewport without saturating initial above-the-fold bandwidth.
    const preloadIo = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue
            const imgs = entry.target.querySelectorAll('img[loading="lazy"]')
            for (const img of imgs) img.loading = 'eager'
            preloadIo.unobserve(entry.target)
          }
        }, { root: rootEl, rootMargin: '750px 0px', threshold: 0 })
      : null
    preloadObserverRef.current = preloadIo

    for (const slot of slotsRef.current.values()) {
      if (slot.el && io) io.observe(slot.el)
    }
    for (const el of watchedRef.current) {
      if (el && visIo) visIo.observe(el)
      if (el && preloadIo) preloadIo.observe(el)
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
      visIo?.disconnect()
      preloadIo?.disconnect()
      observerRef.current = null
      visObserverRef.current = null
      preloadObserverRef.current = null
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

  const watchVisibility = useCallback(el => {
    if (!el) return () => {}
    watchedRef.current.add(el)
    visObserverRef.current?.observe(el)
    preloadObserverRef.current?.observe(el)
    return () => {
      visObserverRef.current?.unobserve(el)
      preloadObserverRef.current?.unobserve(el)
      watchedRef.current.delete(el)
    }
  }, [])

  const ctx = useMemo(
    () => ({ activeIds: activeVideoIds, activeVideoIds, activeHeroIds, register, watchVisibility, setHovered }),
    [activeVideoIds, activeHeroIds, register, watchVisibility, setHovered],
  )
  return <LivePoolContext.Provider value={ctx}>{children}</LivePoolContext.Provider>
}

/**
 * Multi-tier zero-flicker living portrait renderer:
 * 1. Optional MP4/WebM clip (`portraits/<id>.mp4`) if provided -> hardware video crossfade.
 * 2. Automatic 2.5D Split Layers (`portraits/<id>.fg.webp` + `.bg.webp`) if present ->
 *    stationary crisp background + sandwiched midground backlight/dust BEHIND silhouette +
 *    independent foreground character breathing & 2.5D hover/mouse parallax (100% pure GPU CSS!).
 * 3. Hero & RolePreview fallback (when unsplit) -> direct zero-readback WebGL shader.
 * 4. Card fallback (when unsplit, including all custom user roles) -> GPU-composited living layers.
 */
export function LivePortraitMedia({
  c,
  liveSrc,
  layer,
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
  const bgRef = useRef(null)
  const fgRef = useRef(null)
  const canvasRef = useRef(null)
  const videoRef = useRef(null)
  const engineRef = useRef(null)
  const [videoReady, setVideoReady] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const [canvasReady, setCanvasReady] = useState(false)
  const bgReadyRef = useRef(false)
  const fgReadyRef = useRef(false)
  const [layersReady, setLayersReady] = useState(false)
  const [layerFailed, setLayerFailed] = useState(false)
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
    () => portraitCssVars(c, { positionStr: objectPosition }),
    [c, objectPosition],
  )

  const shouldPlayVideo = Boolean(src) && (
    activeOverride !== undefined
      ? Boolean(activeOverride && envState.video)
      : Boolean(pool?.activeVideoIds.has(slotId))
  )

  const hasLayerAssets = Boolean(layer?.fg && layer?.bg) && !layerFailed && !shouldPlayVideo && activeOverride !== false
  const effectiveLayersReady = hasLayerAssets && layersReady

  const shouldRunShader = isFeatured && !shouldPlayVideo && !hasLayerAssets && (
    activeOverride !== undefined
      ? Boolean(activeOverride && envState.shader)
      : Boolean(pool?.activeHeroIds.has(slotId))
  )

  // Reset layer decode flags when character layer URLs or mount state change, and sync cached images immediately (single state update)
  useLayoutEffect(() => {
    setLayerFailed(false)
    if (!hasLayerAssets) {
      bgReadyRef.current = false
      fgReadyRef.current = false
      setLayersReady(false)
      return
    }
    const bgEl = bgRef.current
    const fgEl = fgRef.current
    bgReadyRef.current = Boolean(bgEl && bgEl.complete && bgEl.naturalWidth > 0)
    fgReadyRef.current = Boolean(fgEl && fgEl.complete && fgEl.naturalWidth > 0)
    bgEl?.classList.toggle('is-ready', bgReadyRef.current)
    setLayersReady(bgReadyRef.current && fgReadyRef.current)
  }, [layer?.bg, layer?.fg, hasLayerAssets])

  const markBgLoaded = useCallback(() => {
    bgReadyRef.current = true
    // Reveal background immediately on public networks (zero React re-render) while fg finishes decoding
    bgRef.current?.classList.add('is-ready')
    if (fgReadyRef.current) setLayersReady(true)
  }, [])

  const markFgLoaded = useCallback(() => {
    fgReadyRef.current = true
    if (bgReadyRef.current) setLayersReady(true)
  }, [])

  // Pause CSS animations on cards scrolled >240px outside the viewport (zero React re-renders)
  useEffect(() => {
    if (!pool?.watchVisibility || !wrapRef.current || activeOverride !== undefined) return
    return pool.watchVisibility(wrapRef.current)
  }, [pool, activeOverride])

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

  // Only register slots that actually need pooling (unsplit Hero shader or portraits with MP4 video)
  useEffect(() => {
    if (!pool || !wrapRef.current || activeOverride !== undefined) return
    if ((!isFeatured || hasLayerAssets) && !src) return
    return pool.register(slotId, wrapRef.current, kind, Boolean(src))
  }, [pool, slotId, kind, isFeatured, hasLayerAssets, src, activeOverride])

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

  // Direct zero-readback WebGL lifecycle (unsplit Hero & RolePreview only)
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

  // rAF-throttled desktop cursor 2.5D parallax ONLY on featured Hero/Preview (cached rect, zero layout thrash).
  // Grid cards use zero-JS pure-CSS hover 2.5D pop-out so sweeping the mouse across 33 cards does 0 layout/style work.
  useEffect(() => {
    if (!shouldRunShader && !(isFeatured && hasLayerAssets) && !src) return
    const wrap = wrapRef.current
    if (!wrap || typeof window === 'undefined') return
    const host = wrap.closest('.card, .hero, .preview-poster') || wrap
    let cachedRect = null
    let raf = 0
    let lastX = 0, lastY = 0
    let prevNx = 0, prevNy = 0
    const flush = () => {
      raf = 0
      if (!cachedRect || !(cachedRect.width > 0 && cachedRect.height > 0)) return
      const nx = ((lastX - cachedRect.left) / cachedRect.width - 0.5) * 2
      const ny = ((lastY - cachedRect.top) / cachedRect.height - 0.5) * 2
      if (Math.abs(nx - prevNx) < 0.015 && Math.abs(ny - prevNy) < 0.015) return
      prevNx = nx
      prevNy = ny
      if (engineRef.current) engineRef.current.setPointer(nx, ny)
      if (isFeatured && hasLayerAssets && wrapRef.current) {
        wrapRef.current.style.setProperty('--px', nx.toFixed(3))
        wrapRef.current.style.setProperty('--py', ny.toFixed(3))
      }
    }
    const onEnter = e => {
      if (e.pointerType !== 'mouse') return
      cachedRect = host.getBoundingClientRect()
      if (src && pool && activeOverride === undefined) pool.setHovered(slotId, true)
    }
    const onMove = e => {
      if (e.pointerType !== 'mouse') return
      if (!cachedRect) cachedRect = host.getBoundingClientRect()
      lastX = e.clientX
      lastY = e.clientY
      if (!raf) raf = requestAnimationFrame(flush)
    }
    const onLeave = () => {
      cachedRect = null
      prevNx = 0
      prevNy = 0
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      if (src && pool && activeOverride === undefined) pool.setHovered(slotId, false)
      engineRef.current?.setPointer(0, 0)
      if (wrapRef.current) {
        wrapRef.current.style.setProperty('--px', '0')
        wrapRef.current.style.setProperty('--py', '0')
      }
    }
    host.addEventListener('pointerenter', onEnter, { passive: true })
    host.addEventListener('pointermove', onMove, { passive: true })
    host.addEventListener('pointerleave', onLeave, { passive: true })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      host.removeEventListener('pointerenter', onEnter)
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
    }
  }, [slotId, pool, activeOverride, isFeatured, shouldRunShader, hasLayerAssets, src])

  const isLive = (videoReady && shouldPlayVideo) || (canvasReady && shouldRunShader) || effectiveLayersReady

  useEffect(() => {
    onPlayingChange?.(isLive)
    return () => onPlayingChange?.(false)
  }, [isLive, onPlayingChange])

  // On 2.5D split grid cards, skip decoding a 3rd redundant base poster image (only keep it for Hero/Preview or fallback).
  const renderBasePoster = !hasLayerAssets || isFeatured

  return <span
    ref={wrapRef}
    style={cssVars}
    className={`live-media ${isLive ? 'is-live' : ''} ${effectiveLayersReady ? 'is-layered' : ''} ${shouldRunShader ? 'has-canvas' : ''} ${canvasReady && shouldRunShader ? 'is-canvas-live' : ''} ${className}`.trim()}
  >
    {renderBasePoster && <img
      ref={imgRef}
      className="live-poster"
      style={{ ...style, objectPosition }}
      src={c.image}
      loading={loading}
      decoding="async"
      alt=""
      draggable={false}
      onLoad={() => engineRef.current?.kick()}
    />}
    {hasLayerAssets && <img
      ref={bgRef}
      className="live-bg"
      style={{ ...style, objectPosition }}
      src={layer.bg}
      loading={loading}
      decoding="async"
      alt=""
      draggable={false}
      aria-hidden="true"
      onLoad={markBgLoaded}
      onError={() => setLayerFailed(true)}
    />}
    {((!isFeatured || hasLayerAssets) && !shouldPlayVideo) && <>
      <span className="live-light" aria-hidden="true"/>
      {isFeatured && <span className="live-dust" aria-hidden="true"/>}
    </>}
    {hasLayerAssets && <img
      ref={fgRef}
      className="live-fg"
      style={{ ...style, objectPosition }}
      src={layer.fg}
      loading={loading}
      decoding="async"
      alt=""
      draggable={false}
      aria-hidden="true"
      onLoad={markFgLoaded}
      onError={() => setLayerFailed(true)}
    />}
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
