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
  const p = String(preset || '').trim()
  if (!p) return c
  const rel = p.match(/^\+?(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i)
  if (rel) {
    const n = Number(rel[1])
    const unit = rel[2].toLowerCase()
    const mins = unit.startsWith('d') ? n * 1440 : unit.startsWith('h') ? n * 60 : n
    return advanceClock(c, mins)
  }
  if (p === 'next_morning' || p === 'tomorrow_morning' || /次日早|次日清晨|明天早|第二天早|明早/.test(p)) {
    const nextDay = advanceClock({ ...c, hour: 8, minute: 0 }, 24 * 60)
    return { ...nextDay, hour: 8, minute: 0 }
  }
  if (p === 'morning' || /^(?:早上|清晨|上午)$/.test(p)) return { ...c, hour: 8, minute: 30 }
  if (p === 'noon' || /中午|正午/.test(p)) return { ...c, hour: 12, minute: 0 }
  if (p === 'afternoon' || /下午/.test(p)) return { ...c, hour: 15, minute: 0 }
  if (p === 'evening' || /傍晚|晚上/.test(p)) return { ...c, hour: 19, minute: 0 }
  if (p === 'night' || /深夜|夜里|午夜/.test(p)) return { ...c, hour: 22, minute: 30 }
  return c
}

function parseClockStrings(base, data = {}) {
  const merged = { ...base }
  let matched = false
  const dateSources = [data.datetime, data.iso, data.target, data.value, data.clock, data.date, data.label]
    .filter(v => typeof v === 'string' && v.trim())
  for (const s of dateSources) {
    const fullMatches = [...s.matchAll(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?(?:[\sT]+(\d{1,2})[:：](\d{1,2}))?/g)]
    const full = fullMatches.at(-1)
    if (full) {
      merged.year = Number(full[1])
      merged.month = Number(full[2])
      merged.day = Number(full[3])
      if (full[4] !== undefined) merged.hour = Number(full[4])
      if (full[5] !== undefined) merged.minute = Number(full[5])
      matched = true
      break
    }
    const mdMatches = [...s.matchAll(/(\d{1,2})[-/月](\d{1,2})[日号]?(?:[\sT]+(\d{1,2})[:：](\d{1,2}))?/g)]
    const md = mdMatches.at(-1)
    if (md) {
      merged.month = Number(md[1])
      merged.day = Number(md[2])
      if (md[3] !== undefined) merged.hour = Number(md[3])
      if (md[4] !== undefined) merged.minute = Number(md[4])
      matched = true
      break
    }
  }
  const timeSources = [data.time, data.datetime, data.iso, data.target, data.value, data.clock, data.label]
    .filter(v => typeof v === 'string' && v.trim())
  for (const s of timeSources) {
    const hmMatches = [...s.matchAll(/(?:^|[\sT早晚午夜上中下])(\d{1,2})[:：](\d{1,2})(?!\d)/g)]
    const hm = hmMatches.at(-1)
    if (hm) {
      merged.hour = Number(hm[1])
      merged.minute = Number(hm[2])
      matched = true
      break
    }
  }
  return { clock: normalizeClock(merged), matched }
}

/**
 * Forgiving clock updater shared by manual UI, God Agent, and turn deltas.
 * Accepts numeric fields, presets (English/Chinese/relative), string date/time,
 * and delta minutes/hours/days.
 */
export function resolveClockUpdate(curClock, op, data = {}, fallbackHint = '') {
  const cur = normalizeClock(curClock)
  const d = data && typeof data === 'object' ? data : {}

  if (typeof d.preset === 'string' && d.preset.trim()) {
    const next = applyClockPreset(cur, d.preset)
    return { clock: next, recognized: true }
  }

  const deltaMins =
    (Number.isFinite(Number(d.deltaMinutes)) ? Number(d.deltaMinutes) : 0)
    + (Number.isFinite(Number(d.minutes)) ? Number(d.minutes) : 0)
    + (Number.isFinite(Number(d.deltaHours)) ? Number(d.deltaHours) * 60 : 0)
    + (Number.isFinite(Number(d.hours)) ? Number(d.hours) * 60 : 0)
    + (Number.isFinite(Number(d.deltaDays)) ? Number(d.deltaDays) * 1440 : 0)
    + (Number.isFinite(Number(d.days)) ? Number(d.days) * 1440 : 0)

  if (deltaMins !== 0) {
    return { clock: advanceClock(cur, deltaMins), recognized: true }
  }

  const hasNumericField = ['year', 'month', 'day', 'hour', 'minute'].some(k => d[k] !== undefined && Number.isFinite(Number(d[k])))
    || typeof d.era === 'string'
    || typeof d.autoAdvance === 'boolean'
  if (hasNumericField) {
    return { clock: normalizeClock({ ...cur, ...d }), recognized: true }
  }

  const fromStr = parseClockStrings(cur, d)
  if (fromStr.matched) {
    return { clock: fromStr.clock, recognized: true }
  }

  // Fallback: check natural preset phrasing in `data.time`/`data.target`/`fallbackHint`
  for (const hint of [d.time, d.target, d.to, d.text, fallbackHint]) {
    if (typeof hint !== 'string' || !hint.trim()) continue
    const fromHintStr = parseClockStrings(cur, { label: hint })
    if (fromHintStr.matched) return { clock: fromHintStr.clock, recognized: true }
    const viaPreset = applyClockPreset(cur, hint)
    if (JSON.stringify(viaPreset) !== JSON.stringify(cur)) return { clock: viaPreset, recognized: true }
  }

  return { clock: cur, recognized: false }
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
