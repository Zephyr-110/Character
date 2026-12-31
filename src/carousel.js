import { useLayoutEffect, useRef } from 'react'

export const wrap = (i, count) => (i % count + count) % count

// A short flick counts, but a pause or a reversal before release should not
// turn a small drag into a page change. Never skip more than one poster.
export function swipeStep(dx, velocity, width) {
  const far = Math.abs(dx) >= Math.min(96, width * .22)
  const flick = Math.abs(dx) >= 18 && Math.sign(dx) * velocity >= .45
  return far || flick ? -Math.sign(dx) : 0
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const translate = x => `translate3d(${x}px,0,0)`
function stopTrack(el) {
  const offset = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41
  el.getAnimations().forEach(a => a.cancel())
  el.style.transform = ''
  return offset
}

// Recycle three keyed panels. Only the track moves during a drag; React
// commits the selection once rather than on every pointer event.
export function useCarousel(index, count, setIndex) {
  const hero = useRef(null)
  const track = useRef(null)
  const drag = useRef(null)
  const previous = useRef(index)
  const slide = step => setIndex(i => wrap(i + step, count))

  // Chromium can treat the swipe as an unconsumed fling and eat the next
  // tap. Cancel only a horizontal, single-touch drag on this poster; keep
  // vertical scrolling and pinch zoom in the browser's hands.
  useLayoutEffect(() => {
    const el = hero.current
    function consume(e) {
      if (drag.current?.locked && e.touches.length === 1 && e.cancelable) e.preventDefault()
    }
    el.addEventListener('touchmove', consume, {passive:false})
    return () => el.removeEventListener('touchmove', consume)
  }, [])

  function settle(step) {
    const el = track.current
    const offset = stopTrack(el)
    if (reduced()) return
    const width = el.offsetWidth
    // The old center is now the adjacent slide. Rebase before the next paint,
    // including unfinished motion when the user grabs it mid-transition.
    const start = Math.max(-width, Math.min(width, offset + step * width))
    if (Math.abs(step) > 1) {
      el.animate([{opacity:.45}, {opacity:1}], {duration:190, easing:'ease-out'})
    } else if (start) {
      el.animate([{transform:translate(start)}, {transform:translate(0)}],
        {duration:step ? 310 : 205, easing:'cubic-bezier(.18,.76,.22,1)'})
    }
  }
  useLayoutEffect(() => {
    const delta = wrap(index - previous.current, count)
    previous.current = index
    if (!delta) return
    drag.current = null
    settle(delta > count / 2 ? delta - count : delta)
  }, [index, count])

  function cancel() {
    if (drag.current?.locked) settle(0)
    drag.current = null
  }
  function down(e) {
    if (!e.isPrimary) return cancel()
    if (e.button !== 0) return
    drag.current = { id:e.pointerId, x:e.clientX, y:e.clientY, sampleX:e.clientX,
      sampleTime:e.timeStamp, lastX:e.clientX, lastTime:e.timeStamp }
    if (e.pointerType === 'mouse' && !e.target.closest('button')) e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    const el = track.current
    if (!d.locked) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return
      if (Math.abs(dx) < Math.abs(dy) * 1.25) return cancel()
      d.locked = true
      d.width = el.offsetWidth
      d.offset = stopTrack(el)
      d.reduced = reduced()
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    if (e.timeStamp - d.sampleTime > 80) {
      d.sampleTime = d.lastTime
      d.sampleX = d.lastX
    }
    d.lastX = e.clientX
    d.lastTime = e.timeStamp
    if (!d.reduced) el.style.transform = translate(Math.max(-d.width, Math.min(d.width, d.offset + dx)))
  }
  function up(e) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!d.locked) return
    const elapsed = e.timeStamp - d.sampleTime
    const velocity = elapsed > 0 && elapsed < 130 ? (e.clientX - d.sampleX) / elapsed : 0
    const step = swipeStep(e.clientX - d.x, velocity, d.width)
    if (step) slide(step)
    else settle(0)
  }
  return { track, slide, handlers:{ ref:hero, onPointerDown:down, onPointerMove:move, onPointerUp:up,
    onPointerCancel:cancel, onLostPointerCapture:e => { if (e.target === e.currentTarget) cancel() } } }
}
