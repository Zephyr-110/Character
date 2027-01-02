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
  'set_character_image',
  'set_scene_wallpaper',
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
  attachments = [],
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
    lines.push(`\n【当前场景近期主剧情（含角色心声，仅世界 Agent 可见）】`)
    for (const m of mainMsgs) {
      const who = m.role === 'user' ? nickname : (m.speaker || nameOf(m.author) || '角色')
      const vis = Array.isArray(m.visibleTo) && m.visibleTo.length
        ? `[在场:${m.visibleTo.map(nameOf).join('、')}]`
        : ''
      lines.push(`${who}${vis}：${m.content.replace(/\n+/g, ' ').slice(0, 400)}`)
    }
  }

  if (dirMsgs.length) {
    lines.push('\n【此前世界 Agent 旁聊记录（仅玩家与 Agent 可见）】')
    for (const m of dirMsgs) {
      const attNote = Array.isArray(m.attachments) && m.attachments.length
        ? ` [附件:${m.attachments.map(a => `${a.ref || a.name}(${a.kind === 'image' ? `图,artId=${a.artId}` : '文档'})`).join(', ')}]`
        : ''
      lines.push(`${m.role === 'user' ? '玩家' : '世界 Agent'}${attNote}：${m.content.replace(/\n+/g, ' ').slice(0, 400)}`)
    }
  }

  // Collect recently uploaded image references from history + current turn so user can refer to "图1" across turns
  const knownImages = []
  const seenArt = new Set()
  for (const m of dirMsgs) {
    for (const a of (m.attachments || [])) {
      if (a?.kind === 'image' && a.artId && !seenArt.has(a.artId)) {
        seenArt.add(a.artId)
        knownImages.push(a)
      }
    }
  }
  for (const a of (Array.isArray(attachments) ? attachments : [])) {
    if (a?.kind === 'image' && a.artId && !seenArt.has(a.artId)) {
      seenArt.add(a.artId)
      knownImages.push(a)
    }
  }
  if (knownImages.length) {
    lines.push('\n【当前可用上传图片附件（可在 set_character_image / upsert_character 的 imageRef，或 set_scene_wallpaper 的 wallpaperRef 中引用）】')
    for (const img of knownImages) {
      lines.push(`- ${img.ref || img.artId}：${img.name || '图片'}（artId:${img.artId}${img.size ? `，尺寸:${img.size}` : ''}）`)
    }
  }

  const textFiles = (Array.isArray(attachments) ? attachments : []).filter(a => a?.kind === 'text' && a.content)
  if (textFiles.length) {
    lines.push('\n【玩家本轮上传的文本文档】')
    for (const f of textFiles) {
      lines.push(`--- ${f.ref || '文档'}：${f.name || '未命名文档'} ---\n${String(f.content).slice(0, 12000)}`)
    }
  }

  lines.push(`\n【玩家本轮对世界 Agent 说】\n${userMessage || '（请查看我上传的附件）'}`)
  return lines.join('\n').slice(0, 56000)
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

export function resolveWorldOpAttachments(ops, knownImages = []) {
  const byKey = new Map()
  for (const img of knownImages) {
    if (!img?.artId) continue
    if (img.ref) byKey.set(String(img.ref).trim().toLowerCase(), img)
    byKey.set(String(img.artId).trim().toLowerCase(), img)
    if (img.name) byKey.set(String(img.name).trim().toLowerCase(), img)
  }
  const lookup = ref => {
    const raw = String(ref || '').trim()
    if (!raw) return null
    const clean = raw.replace(/^\[|\]$/g, '').trim().toLowerCase()
    return byKey.get(clean) || byKey.get(raw.toLowerCase()) || null
  }
  return ops.map(op => {
    const data = { ...(op.data || {}) }
    if ((op.op === 'upsert_character' || op.op === 'set_character_image') && (data.imageRef || data.image)) {
      const hit = lookup(data.imageRef || data.image)
      if (hit) data.image = `/api/art/${hit.artId}/image`
      delete data.imageRef
    }
    if ((op.op === 'set_scene_wallpaper' || op.op === 'update_scene') && (data.wallpaperRef || data.wallpaperId)) {
      const hit = lookup(data.wallpaperRef || data.wallpaperId)
      if (hit) data.wallpaperId = hit.artId
      delete data.wallpaperRef
    }
    return { ...op, data }
  })
}

export async function runGodTurn({
  world,
  userMessage,
  attachments = [],
  visionImages = [],
  nickname = '玩家',
  discussOnly = false,
  provider,
  signal,
  request = fetch,
}) {
  const instructionHint = discussOnly
    ? `${userMessage}\n（系统提示：玩家当前勾选了「仅讨论不改数据」，请只分析讨论，ops 必须返回 []。）`
    : userMessage
  const source = buildWorldDossier(world, { nickname, userMessage: instructionHint, attachments })
  let raw = ''
  for await (const chunk of reply({ task: 'god', source, images: visionImages }, provider, signal, request)) {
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
  const knownImages = []
  for (const m of (world.directorMessages || [])) {
    for (const a of (m.attachments || [])) if (a?.kind === 'image' && a.artId) knownImages.push(a)
  }
  for (const a of (Array.isArray(attachments) ? attachments : [])) {
    if (a?.kind === 'image' && a.artId) knownImages.push(a)
  }
  return {
    ...result,
    safeOps: resolveWorldOpAttachments(result.safeOps, knownImages),
    confirmOps: resolveWorldOpAttachments(result.confirmOps, knownImages),
  }
}
