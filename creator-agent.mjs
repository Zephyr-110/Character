import { randomUUID } from 'node:crypto'
import { reply } from './chat.mjs'
import { ChatError } from './connections.mjs'

const ALLOWED_ACTIONS = new Set([
  'create_character',
  'update_character',
  'create_world',
  'create_group',
])

const cleanStr = (v, max = 200, fallback = '') =>
  typeof v === 'string' ? v.trim().slice(0, max) : fallback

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

export function collectKnownImages(history = [], currentAttachments = []) {
  const list = []
  const seen = new Set()
  for (const m of history) {
    for (const a of (m?.attachments || [])) {
      if (a?.kind === 'image' && a.artId && !seen.has(a.artId)) {
        seen.add(a.artId)
        list.push(a)
      }
    }
  }
  for (const a of (Array.isArray(currentAttachments) ? currentAttachments : [])) {
    if (a?.kind === 'image' && a.artId && !seen.has(a.artId)) {
      seen.add(a.artId)
      list.push(a)
    }
  }
  return list
}

function makeImageLookup(knownImages = [], builtinRoster = [], customTemplates = []) {
  const byArtKey = new Map()
  for (const img of knownImages) {
    if (!img?.artId) continue
    if (img.ref) byArtKey.set(String(img.ref).trim().toLowerCase(), img)
    byArtKey.set(String(img.artId).trim().toLowerCase(), img)
    if (img.name) byArtKey.set(String(img.name).trim().toLowerCase(), img)
  }
  const roleByKey = new Map()
  for (const r of [...customTemplates, ...builtinRoster]) {
    if (!r?.image) continue
    if (r.id) roleByKey.set(String(r.id).trim().toLowerCase(), r.image)
    if (r.name) roleByKey.set(String(r.name).trim().toLowerCase(), r.image)
  }

  return {
    resolveImageUrl(ref) {
      const raw = String(ref || '').trim()
      if (!raw) return ''
      if (/^(?:\/api\/art\/[a-zA-Z0-9_-]+\/image|\/portraits\/[a-zA-Z0-9_.-]+|data:image\/(?:png|jpeg|webp);base64,)/.test(raw)) {
        return raw
      }
      const clean = raw.replace(/^\[|\]$/g, '').trim().toLowerCase()
      const hit = byArtKey.get(clean) || byArtKey.get(raw.toLowerCase())
      if (hit) return `/api/art/${hit.artId}/image`
      const roleImg = roleByKey.get(clean)
      if (roleImg) return roleImg
      return ''
    },
    resolveArtId(ref) {
      const raw = String(ref || '').trim()
      if (!raw) return ''
      const clean = raw.replace(/^\[|\]$/g, '').trim().toLowerCase()
      const hit = byArtKey.get(clean) || byArtKey.get(raw.toLowerCase())
      if (hit) return hit.artId
      const m = raw.match(/^\/api\/art\/([a-zA-Z0-9_-]+)\/image$/)
      return m ? m[1] : ''
    },
  }
}

export function buildCreatorDossier({
  nickname = '漫游者',
  customTemplates = [],
  builtinRoster = [],
  worlds = [],
  history = [],
  userMessage = '',
  attachments = [],
  recentHistoryCount = 16,
} = {}) {
  const lines = []
  lines.push(`【当前用户】${nickname}`)

  if (customTemplates.length) {
    lines.push('\n【用户自建角色库】')
    for (const c of customTemplates.slice(0, 30)) {
      lines.push(`- ${c.name}（id:${c.id}，${c.subtitle || '自定义角色'}，标签:${(c.tags || []).join('/')}）`)
    }
  } else {
    lines.push('\n【用户自建角色库】暂无')
  }

  if (builtinRoster.length) {
    lines.push('\n【内置角色库（可直接拉进新世界或群聊）】')
    lines.push(builtinRoster.map(r => `${r.name}(id:${r.id},${r.subtitle})`).join('；'))
  }

  if (worlds.length) {
    lines.push('\n【用户已有世界摘要】')
    for (const w of worlds.slice(0, 20)) {
      const castNames = (w.castPreview || []).map(c => c.name).join('、') || '暂无'
      lines.push(`- ${w.name}（${w.genre || '自由世界'}，人物:${castNames}）`)
    }
  }

  const knownImages = collectKnownImages(history, attachments)
  if (knownImages.length) {
    lines.push('\n【本次会话已上传的图片附件（创建角色时填 imageRef，创建世界/群聊首场壁纸时填 wallpaperRef）】')
    for (const img of knownImages) {
      lines.push(`- ${img.ref || img.artId}：${img.name || '图片'}（artId:${img.artId}${img.size ? `，尺寸:${img.size}` : ''}）`)
    }
  }

  const recent = history.slice(-recentHistoryCount)
  if (recent.length) {
    lines.push('\n【近期创作对话记录】')
    for (const m of recent) {
      const attNote = Array.isArray(m.attachments) && m.attachments.length
        ? ` [附件:${m.attachments.map(a => `${a.ref || a.name}(${a.kind === 'image' ? '图' : '文档'})`).join(', ')}]`
        : ''
      const propNote = Array.isArray(m.proposals) && m.proposals.length
        ? ` [已提议:${m.proposals.map(p => `${p.action}:${p.data?.name || p.summary}(${p.status})`).join('; ')}]`
        : ''
      lines.push(`${m.role === 'user' ? '用户' : '创作 Agent'}${attNote}${propNote}：${String(m.content || '').replace(/\n+/g, ' ').slice(0, 480)}`)
    }
  }

  const textFiles = (Array.isArray(attachments) ? attachments : []).filter(a => a?.kind === 'text' && a.content)
  if (textFiles.length) {
    lines.push('\n【用户本轮上传的设定/文本文档】')
    for (const f of textFiles) {
      lines.push(`--- ${f.ref || '文档'}：${f.name || '未命名文档'} ---\n${String(f.content).slice(0, 16000)}`)
    }
  }

  lines.push(`\n【用户本轮对总 Agent 说】\n${userMessage || '（请查看我上传的附件并给建议）'}`)
  return lines.join('\n').slice(0, 72000)
}

function resolveProposalMedia(proposal, lookup) {
  const data = { ...(proposal.data || {}) }
  if (proposal.action === 'create_character' || proposal.action === 'update_character') {
    const resolved = lookup.resolveImageUrl(data.imageRef || data.image)
    if (resolved) data.image = resolved
    delete data.imageRef
  } else if (proposal.action === 'create_world' || proposal.action === 'create_group') {
    if (Array.isArray(data.characters)) {
      data.characters = data.characters.map(ch => {
        if (!ch || typeof ch !== 'object') return ch
        const copy = { ...ch }
        const resolved = lookup.resolveImageUrl(copy.imageRef || copy.image)
        if (resolved) copy.image = resolved
        delete copy.imageRef
        return copy
      })
    }
    if (Array.isArray(data.scenes)) {
      data.scenes = data.scenes.map(sc => {
        if (!sc || typeof sc !== 'object') return sc
        const copy = { ...sc }
        const artId = lookup.resolveArtId(copy.wallpaperRef || copy.wallpaperId)
        if (artId) copy.wallpaperId = artId
        delete copy.wallpaperRef
        return copy
      })
    }
    if (data.wallpaperRef) {
      const artId = lookup.resolveArtId(data.wallpaperRef)
      if (artId) data.wallpaperId = artId
      delete data.wallpaperRef
    }
  }
  return { ...proposal, data }
}

export function parseCreatorResponse(rawText, { knownImages = [], builtinRoster = [], customTemplates = [] } = {}) {
  const parsed = extractJsonObject(rawText)
  if (!parsed || typeof parsed !== 'object') {
    return {
      reply: String(rawText || '').trim() || '收到，但模型未返回有效回复，请重试。',
      proposals: [],
    }
  }
  const replyText = typeof parsed.reply === 'string' && parsed.reply.trim()
    ? parsed.reply.trim()
    : '已为你整理好创作方案，确认无误后点击下方卡片即可正式创建。'

  const rawList = Array.isArray(parsed.proposals) ? parsed.proposals : []
  const lookup = makeImageLookup(knownImages, builtinRoster, customTemplates)
  const proposals = []

  for (const item of rawList.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue
    const action = String(item.action || '').trim()
    if (!ALLOWED_ACTIONS.has(action)) continue
    const data = item.data && typeof item.data === 'object' ? item.data : {}
    if ((action === 'create_character' || action === 'update_character') && !cleanStr(data.name, 30)) continue
    if ((action === 'create_world' || action === 'create_group') && !cleanStr(data.name, 60)) continue
    const summary = typeof item.summary === 'string' && item.summary.trim()
      ? item.summary.trim().slice(0, 160)
      : action === 'create_character' ? `创建角色「${data.name}」`
      : action === 'update_character' ? `更新角色「${data.name}」`
      : action === 'create_group' ? `创建群聊「${data.name}」`
      : `创建世界「${data.name}」`
    proposals.push(resolveProposalMedia({
      id: randomUUID(),
      action,
      summary,
      status: 'pending',
      data,
    }, lookup))
  }

  return { reply: replyText, proposals }
}

export async function runCreatorTurn({
  nickname = '漫游者',
  customTemplates = [],
  builtinRoster = [],
  worlds = [],
  history = [],
  userMessage = '',
  attachments = [],
  visionImages = [],
  discussOnly = false,
  provider,
  signal,
  request = fetch,
}) {
  const hint = discussOnly
    ? `${userMessage}\n（系统提示：用户当前开启了「仅讨论」，请专注沟通完善方案，proposals 必须返回 []。）`
    : userMessage
  const source = buildCreatorDossier({
    nickname,
    customTemplates,
    builtinRoster,
    worlds,
    history,
    userMessage: hint,
    attachments,
  })
  let raw = ''
  for await (const chunk of reply({ task: 'agent', source, images: visionImages }, provider, signal, request)) {
    raw += chunk
  }
  const knownImages = collectKnownImages(history, attachments)
  const parsed = parseCreatorResponse(raw, { knownImages, builtinRoster, customTemplates })
  if (discussOnly) {
    return { reply: parsed.reply, proposals: [] }
  }
  return parsed
}

/**
 * Executes a single user-confirmed Global Agent proposal against `worldStore`.
 * Supports create_character, update_character, create_world, and create_group.
 */
export function executeCreatorProposal({
  store,
  user,
  proposal,
  builtinRoster = [],
  saveCharactersToLibrary = false,
}) {
  if (!proposal || typeof proposal !== 'object') throw new ChatError('无效的创建方案。', 400)
  const { action, data = {} } = proposal
  const customTemplates = store.listTemplates(user)
  const allRoles = [...customTemplates, ...builtinRoster]

  const findExistingRole = ref => {
    const key = String(ref || '').trim()
    if (!key) return null
    const lower = key.toLowerCase()
    return allRoles.find(r => r.id?.toLowerCase() === lower || r.name?.trim().toLowerCase() === lower) || null
  }

  if (action === 'create_character' || action === 'update_character') {
    const existing = action === 'update_character'
      ? customTemplates.find(t => (data.id && t.id === data.id) || (data.name && t.name === data.name.trim()))
      : null
    const saved = store.upsertTemplate(user, {
      ...(existing || {}),
      name: cleanStr(data.name, 30) || existing?.name,
      subtitle: data.subtitle !== undefined ? cleanStr(data.subtitle, 48) : (existing?.subtitle || ''),
      appearance: data.appearance !== undefined ? cleanStr(data.appearance, 200) : (existing?.appearance || ''),
      persona: cleanStr(data.persona, 2400) || existing?.persona || `${cleanStr(data.name, 30)}，原创角色。`,
      greeting: data.greeting !== undefined ? cleanStr(data.greeting, 1000) : (existing?.greeting || ''),
      tags: Array.isArray(data.tags) && data.tags.length ? data.tags : (existing?.tags || ['日常陪伴']),
      image: cleanStr(data.image, 600000) || existing?.image || '/portraits/mio.webp',
      position: cleanStr(data.position, 32) || existing?.position || '50% 30%',
      voiceSamples: Array.isArray(data.voiceSamples) ? data.voiceSamples : (existing?.voiceSamples || []),
    })
    return {
      result: { kind: 'character', id: saved.id, name: saved.name, image: saved.image },
      template: saved,
    }
  }

  if (action === 'create_world' || action === 'create_group') {
    const rawChars = Array.isArray(data.characters) ? data.characters : []
    const resolvedChars = []
    const createdTemplates = []
    const shouldSaveToLibrary = Boolean(saveCharactersToLibrary || data.saveCharacters)

    for (const item of rawChars.slice(0, 12)) {
      if (typeof item === 'string') {
        const found = findExistingRole(item)
        if (found) {
          resolvedChars.push({
            templateId: found.id,
            name: found.name,
            kind: 'main',
            subtitle: found.subtitle || '',
            image: found.image || '/portraits/mio.webp',
            position: found.position || '50% 30%',
            appearance: found.appearance || '',
            persona: found.persona || '',
            greeting: found.greeting || '',
            voiceSamples: found.voiceSamples || [],
          })
        }
        continue
      }
      if (!item || typeof item !== 'object') continue
      const existingRef = item.useExisting || (!item.persona ? item.name : '')
      const matched = existingRef ? findExistingRole(existingRef) : null
      if (matched && !item.persona) {
        resolvedChars.push({
          templateId: matched.id,
          name: matched.name,
          kind: item.kind === 'npc' ? 'npc' : 'main',
          subtitle: item.subtitle || matched.subtitle || '',
          image: cleanStr(item.image, 600000) || matched.image || '/portraits/mio.webp',
          position: item.position || matched.position || '50% 30%',
          appearance: item.appearance || matched.appearance || '',
          persona: matched.persona || '',
          greeting: item.greeting || matched.greeting || '',
          voiceSamples: matched.voiceSamples || [],
          activity: item.activity || '',
        })
        continue
      }
      const name = cleanStr(item.name, 30)
      if (!name) continue
      let templateId = matched?.id || ''
      const charPayload = {
        name,
        kind: item.kind === 'npc' ? 'npc' : 'main',
        subtitle: cleanStr(item.subtitle, 48),
        image: cleanStr(item.image, 600000) || matched?.image || '/portraits/mio.webp',
        position: cleanStr(item.position, 32, '50% 30%'),
        appearance: cleanStr(item.appearance, 200),
        persona: cleanStr(item.persona, 2400) || matched?.persona || `${name}，世界中的角色。`,
        greeting: cleanStr(item.greeting, 1000),
        tags: Array.isArray(item.tags) && item.tags.length ? item.tags : ['日常陪伴'],
        activity: cleanStr(item.activity, 140),
      }
      if (shouldSaveToLibrary && !matched && charPayload.kind === 'main') {
        const savedTpl = store.upsertTemplate(user, charPayload)
        templateId = savedTpl.id
        createdTemplates.push(savedTpl)
      }
      resolvedChars.push({ ...charPayload, templateId })
    }

    if (!resolvedChars.length) {
      throw new ChatError('方案里还没有有效角色，请让 Agent 补充至少一位角色。', 400)
    }
    if (action === 'create_group' && resolvedChars.length < 2) {
      throw new ChatError('群聊方案至少需要 2 位角色。', 400)
    }

    const rawScenes = Array.isArray(data.scenes) && data.scenes.length
      ? data.scenes
      : [{
          title: cleanStr(data.sceneTitle || data.name, 40) || '初始场景',
          location: cleanStr(data.location, 60),
          description: cleanStr(data.sceneDescription || data.premise, 600),
          present: resolvedChars.map(c => c.name),
          wallpaperId: cleanStr(data.wallpaperId, 64),
          opening: Array.isArray(data.opening) ? data.opening : [],
        }]

    const scenes = rawScenes.slice(0, 6).map((s, idx) => {
      const openingList = Array.isArray(s.opening) ? s.opening : Array.isArray(s.messages) ? s.messages : []
      let messages = openingList
        .filter(m => m && cleanStr(m.content, 2000))
        .map(m => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          author: cleanStr(m.speaker || m.author, 40),
          speaker: cleanStr(m.speaker || m.author, 40),
          content: cleanStr(m.content, 2000),
          opening: true,
        }))
      if (!messages.length && idx === 0 && resolvedChars.length === 1 && resolvedChars[0].greeting) {
        messages = [{
          role: 'assistant',
          author: resolvedChars[0].name,
          speaker: resolvedChars[0].name,
          content: resolvedChars[0].greeting,
          opening: true,
        }]
      }
      return {
        title: cleanStr(s.title, 40) || (idx === 0 ? cleanStr(data.name, 40) : `场景 ${idx + 1}`),
        location: cleanStr(s.location, 60),
        description: cleanStr(s.description, 600),
        kind: s.kind === 'fixed' ? 'fixed' : 'dynamic',
        present: Array.isArray(s.present) && s.present.length ? s.present : resolvedChars.map(c => c.name),
        wallpaperId: cleanStr(s.wallpaperId || (idx === 0 ? data.wallpaperId : ''), 64),
        messages,
      }
    })

    const createdWorld = store.createWorld(user, {
      name: cleanStr(data.name, 60) || (action === 'create_group' ? '新建群聊' : '未命名世界'),
      genre: cleanStr(data.genre, 24) || (action === 'create_group' ? '群聊世界' : '自由世界'),
      premise: cleanStr(data.premise, 3000),
      rules: cleanStr(data.rules, 2000),
      clock: data.clock,
      characters: resolvedChars,
      relations: Array.isArray(data.relations) ? data.relations : [],
      memories: Array.isArray(data.memories) ? data.memories : [],
      scenes,
    })

    return {
      result: {
        kind: 'world',
        id: createdWorld.id,
        name: createdWorld.name,
        characterCount: createdWorld.characters.length,
        savedTemplateCount: createdTemplates.length,
      },
      world: createdWorld,
      templates: createdTemplates,
    }
  }

  throw new ChatError(`不支持的创建动作：${action}`, 400)
}
