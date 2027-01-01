const NO_LINE_START = /[，。！？；：、」』）】》…—,.!?;:)]/

function safeSliceEnd(text, index) {
  if (index >= text.length) return text.length
  if (index <= 0) return 0
  let end = index
  const code = text.charCodeAt(end - 1)
  // Avoid splitting UTF-16 surrogate pairs (emoji / supplementary CJK).
  if (code >= 0xd800 && code <= 0xdbff && end < text.length) end++
  // Avoid stopping right before non-line-start punctuation (CJK kinsoku),
  // which would otherwise place a char on line N and yank it to line N+1 next frame.
  while (end < text.length && NO_LINE_START.test(text[end])) end++
  return end
}

/**
 * Adaptive 60fps stream pacer that smooths bursty LLM chunks into a steady,
 * natural cadence without ever lagging behind or dropping characters on abort.
 */
export function createStreamPacer({
  onFrame,
  reducedMotion = false,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  schedule = fn => requestAnimationFrame(fn),
  cancel = id => cancelAnimationFrame(id),
} = {}) {
  let target = ''
  let shownLen = 0
  let carry = 0
  let frame = null
  let lastTime = 0
  let finishing = false
  let finishDeadline = 0
  let doneResolve = null

  function stopLoop() {
    if (frame !== null) {
      cancel(frame)
      frame = null
    }
    lastTime = 0
  }

  function resolveFinish() {
    if (doneResolve) {
      const resolve = doneResolve
      doneResolve = null
      resolve()
    }
  }

  function emitNow() {
    onFrame?.(target.slice(0, shownLen))
  }

  function step(ts) {
    frame = null
    const current = typeof ts === 'number' ? ts : now()
    const dt = lastTime ? Math.max(4, Math.min(48, current - lastTime)) : 16
    lastTime = current

    const remaining = target.length - shownLen
    if (remaining <= 0) {
      carry = 0
      if (finishing) resolveFinish()
      return
    }

    let advance
    if (reducedMotion || (finishing && current >= finishDeadline)) {
      advance = remaining
    } else if (finishing) {
      const leftMs = Math.max(16, finishDeadline - current)
      const rate = Math.max(remaining / (leftMs / 1000), 140)
      carry += (rate * dt) / 1000
      advance = Math.min(remaining, Math.max(1, Math.floor(carry)))
    } else {
      // Gentle reading cadence for tiny buffers, proportional catch-up for bursts.
      const rate = 28 + remaining * 9.5
      carry += (rate * dt) / 1000
      advance = Math.min(remaining, Math.floor(carry))
      if (advance === 0 && remaining > 0 && dt >= 28) advance = 1
    }

    if (advance > 0) {
      carry = Math.max(0, carry - advance)
      shownLen = safeSliceEnd(target, shownLen + advance)
      emitNow()
    }

    if (shownLen < target.length) {
      frame = schedule(step)
    } else if (finishing) {
      resolveFinish()
    }
  }

  function ensureRunning() {
    if (frame !== null || shownLen >= target.length) return
    lastTime = now()
    frame = schedule(step)
  }

  return {
    push(nextText) {
      const text = String(nextText ?? '')
      if (text.length < shownLen || !text.startsWith(target.slice(0, shownLen))) {
        shownLen = 0
        carry = 0
      }
      target = text
      if (reducedMotion) {
        shownLen = target.length
        emitNow()
        return
      }
      ensureRunning()
    },

    finish(maxDrainMs = 200) {
      finishing = true
      const remaining = target.length - shownLen
      if (reducedMotion || remaining <= 0 || maxDrainMs <= 0) {
        stopLoop()
        if (shownLen < target.length) {
          shownLen = target.length
          emitNow()
        }
        return Promise.resolve()
      }
      const drainMs = Math.min(maxDrainMs, Math.max(48, remaining * 12))
      finishDeadline = now() + drainMs
      ensureRunning()
      return new Promise(resolve => { doneResolve = resolve })
    },

    flush() {
      stopLoop()
      finishing = false
      carry = 0
      if (shownLen !== target.length) {
        shownLen = target.length
        emitNow()
      }
      resolveFinish()
    },

    stop() {
      stopLoop()
      finishing = false
      carry = 0
      resolveFinish()
    },

    get shown() {
      return target.slice(0, shownLen)
    },
  }
}
