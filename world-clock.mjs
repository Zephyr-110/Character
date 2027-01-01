const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function defaultClock() {
  return {
    era: '',
    year: 2026,
    month: 5,
    day: 12,
    hour: 19,
    minute: 30,
    autoAdvance: true,
  }
}

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

export function normalizeClock(raw = {}) {
  const base = defaultClock()
  if (!raw || typeof raw !== 'object') return base
  return {
    era: typeof raw.era === 'string' ? raw.era.trim().slice(0, 24) : base.era,
    year: clampInt(raw.year, 1, 9999, base.year),
    month: clampInt(raw.month, 1, 12, base.month),
    day: clampInt(raw.day, 1, 31, base.day),
    hour: clampInt(raw.hour, 0, 23, base.hour),
    minute: clampInt(raw.minute, 0, 59, base.minute),
    autoAdvance: raw.autoAdvance === undefined ? true : Boolean(raw.autoAdvance),
  }
}

export function weekdayOf(clock) {
  const c = normalizeClock(clock)
  const d = new Date(Date.UTC(c.year, c.month - 1, c.day))
  return WEEKDAYS[d.getUTCDay()] || '周一'
}

export function formatClock(raw) {
  const c = normalizeClock(raw)
  const hh = String(c.hour).padStart(2, '0')
  const mm = String(c.minute).padStart(2, '0')
  if (c.era) {
    return `${c.era} ${c.month}月${c.day}日 ${hh}:${mm}`
  }
  return `${c.year}年${c.month}月${c.day}日 ${weekdayOf(c)} ${hh}:${mm}`
}

export function advanceClock(raw, deltaMinutes = 0) {
  const c = normalizeClock(raw)
  const delta = Math.round(Number(deltaMinutes) || 0)
  if (!delta) return c
  const ms = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute) + delta * 60_000
  const next = new Date(ms)
  return {
    ...c,
    year: Math.max(1, next.getUTCFullYear()),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
    hour: next.getUTCHours(),
    minute: next.getUTCMinutes(),
  }
}

export function applyClockPreset(raw, preset) {
  const c = normalizeClock(raw)
  if (preset === 'next_morning') {
    const nextDay = advanceClock({ ...c, hour: 8, minute: 0 }, 24 * 60)
    return { ...nextDay, hour: 8, minute: 0 }
  }
  if (preset === 'noon') return { ...c, hour: 12, minute: 0 }
  if (preset === 'evening') return { ...c, hour: 19, minute: 0 }
  if (preset === 'night') return { ...c, hour: 22, minute: 30 }
  return c
}

/**
 * Deterministic low-cost baseline time progression for ordinary dialogue turns
 * (0 LLM calls). Explicit story jumps (meals, sleep, trips) come from scene
 * directives or manual/God-Agent clock adjustments.
 */
export function baselineTurnMinutes(userText = '', replyText = '') {
  const chars = String(userText).length + String(replyText).length
  if (chars < 40) return 1
  if (chars < 160) return 2
  return 3
}
