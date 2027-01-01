import { reply } from './chat.mjs'
import { formatClock } from './world-clock.mjs'

export const DESTRUCTIVE_OPS = new Set([
  'delete_character',
  'delete_scene',
  'reset_world_story',
])

const ALLOWED_OPS = new Set([
  'update_world',
  'set_clock',
  'advance_clock',
  'upsert_character',
  'promote_npc',
  'delete_character',
  'upsert_relation',
  'delete_relation',
  'upsert_memory',
  'delete_memory',
  'create_scene',
  'update_scene',
  'delete_scene',
  'move_characters',
  'set_temp_direction',
  'set_long_direction',
  'reset_world_story',
])

/**
 * Builds a single-world omniscient dossier strictly scoped to `world`.
 * Never accesses or references any other world.
 */
export function buildWorldDossier(world, {
  nickname = '玩家',
  userMessage = '',
  recentMainCount = 24,
  recentDirectorCount = 10,
} = {}) {
  const charById = new Map((world.characters || []).map(c => [c.id, c]))
  const nameOf = id => {
    if (id === 'player') return nickname || '玩家'
    return charById.get(id)?.name || id
  }

  const activeScene = (world.scenes || []).find(s => s.id === world.activeSceneId) || world.scenes?.[0] || null
  const mainMsgs = activeScene ? (world.messagesByScene?.[activeScene.id] || []).slice(-recentMainCount) : []
  const dirMsgs = (world.directorMessages || []).slice(-recentDirectorCount)

  const lines = []
  lines.push(`【当前世界】${world.name}（类型：${world.genre || '自由世界'}）`)
  if (world.premise) lines.push(`世界背景：${world.premise}`)
  if (world.rules) lines.push(`运行规则：${world.rules}`)
  lines.push(`当前世界时间：${world.clock?.label || formatClock(world.clock)}（${world.clock?.year}-${String(world.clock?.month).padStart(2, '0')}-${String(world.clock?.day).padStart(2, '0')} ${String(world.clock?.hour).padStart(2, '0')}:${String(world.clock?.minute).padStart(2, '0')}）`)
  if (world.directorNotes) lines.push(`长期演出指引：${world.directorNotes}`)

  const pp = world.playerProfile || {}
  const ppText = [
    `称呼：${nickname}`,
    pp.identity && `身份：${pp.identity}`,
    pp.appearance && `外貌：${pp.appearance}`,
    pp.background && `背景：${pp.background}`,
    pp.abilities && `能力：${pp.abilities}`,
  ].filter(Boolean).join('；')
  lines.push(`【玩家资料】${ppText}`)

  lines.push('\n【世界人物志】')
  for (const c of (world.characters || [])) {
    const tag = c.kind === 'npc' ? 'NPC' : '主要角色'
    const cfg = c.config ? `长度:${c.config.replyLength}, 动作:${c.config.actionFreq}, 心声:${c.config.allowThoughts ? '开' : '关'}, 主动:${c.config.proactivity}${c.config.customPrompt ? `, 额外:${c.config.customPrompt}` : ''}` : ''
    lines.push(`- ${c.name}（id:${c.id}，${tag}${c.subtitle ? `，${c.subtitle}` : ''}）：${c.persona.slice(0, 260)}${c.activity ? `｜眼下在做：${c.activity}` : ''}${cfg ? `｜配置：${cfg}` : ''}`)
  }

  if (world.relations?.length) {
    lines.push('\n【人际关系】')
    for (const r of world.relations) {
      lines.push(`- ${nameOf(r.fromId)} → ${nameOf(r.toId)}（id:${r.id}）：${r.label ? `[${r.label}] ` : ''}${r.attitude || '无描述'}（好感 ${r.affinity}/100${r.locked ? '，已锁定' : ''}）`)
    }
  }

  lines.push('\n【场景列表】')
  for (const s of (world.scenes || [])) {
    const presentNames = (s.presentIds || []).map(nameOf).join('、') || '无人在场'
    const activeMark = s.id === activeScene?.id ? '【当前所在】' : ''
    lines.push(`- ${activeMark}${s.title}（id:${s.id}，${s.kind === 'fixed' ? '固定场景' : '动态场景'}，地点：${s.location || s.title}，在场：${presentNames}）：${s.description || '无描述'}${s.tempDirection ? `｜临时指引：${s.tempDirection}` : ''}`)
    if (s.summary) lines.push(`  场景摘要：${s.summary}`)
  }

  if (world.memories?.length) {
    lines.push('\n【世界记忆库（含客观事实、秘密与各角色不同理解）】')
    for (const m of world.memories.slice(0, 40)) {
      const knowers = m.knowers?.includes('*')
        ? '全员知晓'
        : (m.knowers?.length ? m.knowers.map(nameOf).join('、') : '暂无人知晓')
      const beliefs = m.beliefs && Object.keys(m.beliefs).length
        ? '｜各人看法：' + Object.entries(m.beliefs).map(([cid, text]) => `${nameOf(cid)}认为「${text}」`).join('；')
        : ''
      lines.push(`- [${m.scope}][id:${m.id}][知情:${knowers}${m.locked ? ',锁定' : ''}] ${m.content}${beliefs}`)
    }
  }

  if (mainMsgs.length) {
    lines.push(`\n【当前场景近期主剧情（含角色心声，仅上帝可见）】`)
    for (const m of mainMsgs) {
      const who = m.role === 'user' ? nickname : (m.speaker || nameOf(m.author) || '角色')
      const vis = Array.isArray(m.visibleTo) && m.visibleTo.length
        ? `[在场:${m.visibleTo.map(nameOf).join('、')}]`
        : ''
      lines.push(`${who}${vis}：${m.content.replace(/\n+/g, ' ').slice(0, 400)}`)
    }
  }

  if (dirMsgs.length) {
    lines.push('\n【此前上帝旁聊记录（仅玩家与上帝可见）】')
    for (const m of dirMsgs) {
      lines.push(`${m.role === 'user' ? '玩家' : '上帝助手'}：${m.content.replace(/\n+/g, ' ').slice(0, 400)}`)
    }
  }

  lines.push(`\n【玩家本轮对上帝说】\n${userMessage}`)
  return lines.join('\n').slice(0, 46000)
}

function extractJsonObject(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : s
  try { return JSON.parse(candidate) } catch { /* fall through */ }
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)) } catch { /* fall through */ }
  }
  return null
}

export function parseGodResponse(rawText) {
  const parsed = extractJsonObject(rawText)
  if (!parsed || typeof parsed !== 'object') {
    return {
      reply: String(rawText || '').trim() || '收到，但模型未返回有效回复。',
      safeOps: [],
      confirmOps: [],
      suggestRegenerate: false,
    }
  }
  const replyText = typeof parsed.reply === 'string' && parsed.reply.trim()
    ? parsed.reply.trim()
    : '已为你处理。'
  const rawOps = Array.isArray(parsed.ops) ? parsed.ops : []
  const safeOps = []
  const confirmOps = []

  for (const item of rawOps) {
    if (!item || typeof item !== 'object') continue
    const op = String(item.op || '').trim()
    if (!ALLOWED_OPS.has(op)) continue
    const normalized = {
      op,
      summary: typeof item.summary === 'string' && item.summary.trim() ? item.summary.trim().slice(0, 140) : op,
      confirm: Boolean(item.confirm) || DESTRUCTIVE_OPS.has(op),
      data: item.data && typeof item.data === 'object' ? item.data : {},
    }
    if (normalized.confirm) confirmOps.push(normalized)
    else safeOps.push(normalized)
  }

  return {
    reply: replyText,
    safeOps,
    confirmOps,
    suggestRegenerate: Boolean(parsed.suggestRegenerate),
  }
}

export async function runGodTurn({
  world,
  userMessage,
  nickname = '玩家',
  discussOnly = false,
  provider,
  signal,
  request = fetch,
}) {
  const instructionHint = discussOnly
    ? `${userMessage}\n（系统提示：玩家当前勾选了「仅讨论不改数据」，请只分析讨论，ops 必须返回 []。）`
    : userMessage
  const source = buildWorldDossier(world, { nickname, userMessage: instructionHint })
  let raw = ''
  for await (const chunk of reply({ task: 'god', source }, provider, signal, request)) {
    raw += chunk
  }
  const result = parseGodResponse(raw)
  if (discussOnly) {
    return {
      reply: result.reply,
      safeOps: [],
      confirmOps: [],
      suggestRegenerate: false,
    }
  }
  return result
}
