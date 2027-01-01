import { post,streamText,storePicture } from './storage.js'
import { saveServerArt } from './world-api.js'
import { plainMessageText, previewMessageText } from './message-format.js'
import {
  filterMemoriesForCharacter,
  filterMessagesVisibleToAll,
  formatDialogueTranscript,
  isAudienceAllowed,
  rankMemoriesForQuery,
  sanitizeHistoryForAudience,
  stripThoughts,
} from '../epistemic.mjs'

export const narrator={id:'narrator',name:'旁白'}
export function storyOf(t) {
  return {summary:'',through:0,notes:[],world:'',scene:'',relations:[],...t.story}
}

// Journal positions count messages. A manual edit can be newer than the
// messages covered by the current summary.
function storyAt(thread,before) {
  const story=storyOf(thread)
  if (before>=thread.messages.length) return story
  const summaryAt=story.summaryAt ?? (story.through || thread.messages.length)
  if (Math.max(story.through,summaryAt)>before) {
    story.summary=''; story.through=0; story.summaryAt=0
  }
  story.notes=story.notes.filter(n=>n.at<=before)
  story.relations=story.relations.filter(r=>r.at<=before)
  if ((story.sceneAt ?? thread.messages.length)>before) { story.scene=''; story.sceneAt=0 }
  return story
}

export function branchThread(thread,at) {
  const before=at+1
  const story=storyAt(thread,before)
  return {id:crypto.randomUUID(),time:Date.now(),group:thread.group,owner:thread.owner,story,
    branch:`分支 · 第 ${before} 条`,messages:thread.messages.slice(0,before)}
}

const short=(s,n)=>typeof s==='string'?s.trim().slice(0,n):''
const parse=s=>{
  try {return JSON.parse(s.slice(s.indexOf('{'),s.lastIndexOf('}')+1))}
  catch {throw Error('模型返回的格式不完整，请重试。')}
}
const lines=(messages,name,options={})=>messages.map(m=>{
  const text=plainMessageText(m.content,{includeThoughts:false,...options}).trim()
  return text ? `${m.role==='user'?'用户':m.speaker || name}：${text}` : ''
}).filter(Boolean).join('\n')
const task=(provider,task,source,signal,update)=>{
  if(!provider) throw Error('请先在个人设置中配置文本模型。')
  return streamText({provider,task,source},signal,update)
}

export function compressionRange(story,messages,settings,manual=false) {
  const pending=messages.length-story.through
  if (!manual && (!settings.autoMemory || pending < Math.max(settings.threshold||24,settings.memory+4))) return null
  const end=messages.length-(manual?1:settings.memory)
  if (end <= story.through) return null
  // Never split a message or mark unseen material as summarized.
  let stop=story.through, budget=32000
  while(stop<end && budget>=messages[stop].content.length+60) budget-=messages[stop++].content.length+60
  return stop>story.through ? [story.through,stop] : null
}

/**
 * Group main-channel messages into complete dialogue turns starting at `from`.
 * One user send + all resulting character replies, narrations, and multi-bubbles = 1 turn.
 * A trailing unanswered user message (in-flight) has `completed: false`.
 */
export function splitTurns(messages = [], from = 0) {
  const startAt = Math.max(0, Math.min(from, messages.length))
  const turns = []
  let current = null
  for (let i = startAt; i < messages.length; i++) {
    const m = messages[i]
    if (m?.role === 'user') {
      if (current) {
        current.completed = true
        turns.push(current)
      }
      current = { start: i, end: i + 1, turnId: m.turnId || '', completed: false }
    } else if (current) {
      current.end = i + 1
      current.completed = true
    }
  }
  if (current) turns.push(current)
  return turns
}

/**
 * Turn-based compression planner for Unified Worlds:
 * - Default: retain 16 complete turns, trigger at 24 unarchived complete turns,
 *   compress earliest 8 complete turns (leaving 16 complete turns + any in-flight user msg).
 * - Always excludes `scene.lastUndoableTurnId` so manual/auto compression never archives
 *   a turn that can still be undone.
 */
export function worldCompressionRange(scene, messages = [], settings = {}, { manual = false } = {}) {
  const through = Math.max(0, Math.min(Math.floor(Number(scene?.summaryThrough || 0)), messages.length))
  const retainTurns = Math.max(4, Math.min(60, Math.floor(Number(settings?.memory || 16))))
  const thresholdTurns = Math.max(retainTurns + 2, Math.min(120, Math.floor(Number(settings?.threshold || 24))))

  const undoTurnId = scene?.lastUndoableTurnId || ''
  const undoIdx = undoTurnId ? messages.findIndex(m => m?.turnId === undoTurnId) : -1
  const eligibleEnd = undoIdx >= 0 ? undoIdx : messages.length

  if (manual) {
    const eligibleCompleted = splitTurns(messages.slice(0, eligibleEnd), through).filter(t => t.completed)
    if (!eligibleCompleted.length) return null
    const end = eligibleCompleted.at(-1).end
    return end > through ? [through, end] : null
  }

  if (!settings?.autoMemory) return null
  const completedAll = splitTurns(messages, through).filter(t => t.completed)
  const unarchivedMsgCount = messages.length - through
  // Guard against silently exceeding the 240-message server limit when a user configures
  // a large custom retainTurns/threshold (e.g. 40/48) in a dense multi-character group.
  const nearMessageCap = unarchivedMsgCount >= 220 && completedAll.length >= 2
  if (completedAll.length < thresholdTurns && !nearMessageCap) return null

  let compressCount = Math.max(0, completedAll.length - retainTurns)
  if (nearMessageCap) {
    // Archive enough earliest complete turns so remaining unarchived messages stay comfortably below 240
    while (compressCount < completedAll.length - 1) {
      const nextEnd = compressCount > 0 ? completedAll[compressCount - 1].end : through
      if (messages.length - nextEnd <= 200) break
      compressCount++
    }
  }
  if (compressCount <= 0) return null
  const targetEnd = completedAll[compressCount - 1].end
  const safeEnd = Math.min(targetEnd, eligibleEnd)
  return safeEnd > through ? [through, safeEnd] : null
}

export async function compress(story,range,messages,c,data,signal) {
  const [from,to]=range
  const at=Math.max(to,story.summary ? story.summaryAt ?? (story.through || messages.length) : 0)
  const known=story.relations.filter(r=>r.at<=to)
  const source=`上次摘要：${story.summary}\n已知关系：${JSON.stringify(known)}\n新片段：\n${lines(messages.slice(from,to),c.name)}`
  const report=parse(await task(data.memoryProvider || data.provider,'memory',source,signal))
  const summary=short(report.summary,1600)
  if(!summary) throw Error('摘要为空，已保留之前的记忆。')
  const notes=[...story.notes], relations=[...story.relations]
  for(const fact of Array.isArray(report.facts)?report.facts.slice(0,6):[]) {
    const text=short(fact,240)
    if(text && !notes.some(n=>n.text===text)) notes.push({id:crypto.randomUUID(),text,at})
  }
  for(const item of Array.isArray(report.relations)?report.relations.slice(0,8):[]) {
    const pair=short(item?.pair,65), state=short(item?.state,160)
    if (!pair || !state) continue
    const index=relations.findIndex(r=>r.pair===pair)
    if(relations[index]?.locked || relations[index]?.at>to) continue
    const value={pair,state,at,affinity:Math.round(Math.min(100,Math.max(0,Number(item.affinity??50)||0)))}
    if(index>=0) relations[index]=value
    else if(relations.length<12) relations.push(value)
  }
  return {...story,summary,summaryAt:at,through:to,notes,relations}
}

function terms(text) {
  const s=text.toLowerCase()
  return new Set([...(s.match(/[a-z0-9]{2,}/g)||[]),...Array.from(s.matchAll(/(?=([\p{Script=Han}]{2}))/gu),m=>m[1])])
}
export function rank(notes,query,scores,limit=5) {
  const keys=terms(query)
  return notes.map((note,i)=>({note,score:scores?.[i] ?? [...terms(note.text)].filter(k=>keys.has(k)).length,i}))
    .sort((a,b)=>b.score-a.score || b.note.at-a.note.at || b.i-a.i).slice(0,limit).map(it=>it.note)
}

export async function recall(story,messages,data,signal,warn) {
  const query=messages.slice(-3).map(m=>previewMessageText(m.content,{includeThoughts:false})).join(' ').slice(-1000)
  const candidates=story.notes.filter(n=>!n.locked)
  const preselected=rank(candidates,query,undefined,64)
  let selected=preselected.slice(0,5)
  if(data.vectorProvider && candidates.length>5 && query.trim()) {
    try {
      const {scores}=await post('vectors',{provider:data.vectorProvider,inputs:[query,...preselected.map(n=>n.text)]},signal)
      selected=rank(preselected,query,scores)
    } catch(e) {
      if(signal.aborted) throw e
      warn('向量检索失败，已切换到本地关键词检索。')
    }
  }
  const facts=[...story.notes.filter(n=>n.locked),...selected].map(n=>n.text)
  return [story.world && `世界书：${story.world}`,story.scene && `当前场景：${story.scene}`,
    story.summary && `前情提要：${story.summary}`,facts.length && `相关记忆：${facts.join('；')}`,
    story.relations.length && `人物关系：${story.relations.map(r=>`${r.pair}：${r.state}，好感${r.affinity}/100`).join('；')}`]
    .filter(Boolean).join('\n').slice(0,18000)
}

export async function direct(c,messages,context,data,signal,maxSpeakers=2,presentIds=null) {
  const filtered = Array.isArray(presentIds) && presentIds.length
    ? filterMessagesVisibleToAll(messages, presentIds)
    : messages
  const source=`可供选择的群成员：${c.members.map(m=>m.name+'（'+m.subtitle+'）').join('、')}\n最多选择 ${maxSpeakers} 位最适合接话的角色。\n${context}\n${lines(filtered.slice(-16),c.name).slice(-12000)}`
  const result=parse(await task(data.provider,'director',source,signal))
  const limit=Math.max(1,Math.min(6,Number(maxSpeakers)||2))
  const picks=Array.isArray(result.speakers) ? [...new Set(result.speakers)].map(n=>c.members.find(m=>m.name===n)).filter(Boolean).slice(0,limit) : []
  if (!picks.length) throw Error('没有选出发言者，请切回全员或点名。')
  const turnTargets = {}
  if (Array.isArray(result.turns)) {
    for (const item of result.turns) {
      if (item?.speaker && item?.target) turnTargets[item.speaker] = String(item.target).trim().slice(0, 30)
    }
  }
  Object.defineProperty(picks, 'turnTargets', { value: turnTargets, enumerable: false })
  return picks
}

export async function recallPublicMemories(memories, presentIds, visibleMessages, data, signal, warn = () => {}) {
  const ids = Array.isArray(presentIds) ? presentIds.filter(Boolean) : []
  const authorized = (Array.isArray(memories) ? memories : []).filter(m => {
    if (!m || m.status === 'retracted') return false
    if (m.scope === 'secret') return false
    if (m.beliefs && typeof m.beliefs === 'object' && Object.keys(m.beliefs).length > 0) return false
    return ids.every(id => isAudienceAllowed(m.knowers, id))
  })
  if (!authorized.length) return []
  const query = visibleMessages.slice(-3).map(m => stripThoughts(m.content || '')).join(' ').slice(-1000)
  const locked = authorized.filter(m => m.locked)
  const unlocked = authorized.filter(m => !m.locked)
  if (!unlocked.length) return locked

  const preselected = rankMemoriesForQuery(unlocked, query, { limit: 64 })
  let selected = preselected.slice(0, 24)
  if (data?.vectorProvider && unlocked.length > 8 && query.trim()) {
    try {
      const inputs = [query, ...preselected.map(m => m.content)]
      const { scores } = await post('vectors', { provider: data.vectorProvider, inputs }, signal)
      selected = rankMemoriesForQuery(preselected, query, { scores, limit: 24 })
    } catch (e) {
      if (signal?.aborted) throw e
      warn('向量检索失败，已切换到本地关键词检索。')
    }
  }
  return [...locked, ...selected]
}

export function buildEnsembleSource({
  world,
  scene,
  members = [],
  messages = [],
  data = {},
  publicMemories = [],
  relations = [],
  availableCast = [],
  maxSpeakers = 2,
  context = '',
}) {
  const presentIds = members.map(m => m.id).filter(Boolean)
  const nickname = data.nickname || '玩家'
  const blocks = []

  if (world) {
    const wBits = [
      world.name && `世界：${world.name}`,
      world.premise && `背景：${world.premise}`,
      world.rules && `世界规则：${world.rules}`,
    ].filter(Boolean)
    if (wBits.length) blocks.push(wBits.join('\n'))
    if (world.clock?.label) blocks.push(`当前世界时间：${world.clock.label}`)
    const pp = world.playerProfile
    if (pp && typeof pp === 'object') {
      const pText = [pp.identity, pp.appearance, pp.background, pp.abilities].filter(Boolean).join('；')
      if (pText) blocks.push(`玩家「${nickname}」公开资料：${pText}`)
    }
  }

  if (scene) {
    const sLine = [scene.title, scene.location && scene.location !== scene.title ? scene.location : '', scene.description].filter(Boolean).join(' · ')
    if (sLine) blocks.push(`当前场景：${sLine}`)
    if (scene.settings?.extraPrompt) blocks.push(`当前场景补充要求：${scene.settings.extraPrompt}`)
    const summaryOk = Boolean(scene.summary) && presentIds.every(id => isAudienceAllowed(scene.summaryKnowers, id))
    if (summaryOk) blocks.push(`前情提要：${scene.summary}`)
  } else if (context) {
    blocks.push(context)
  }

  if (world?.directorNotes) blocks.push(`长期演出指引：${world.directorNotes}`)
  if (scene?.tempDirection) blocks.push(`本场临时指引：${scene.tempDirection}`)

  if (publicMemories.length) {
    const byScope = { world_fact: [], event: [], promise: [], user_pref: [], character_belief: [] }
    for (const m of publicMemories) {
      if (m.scope === 'secret') continue
      if (!presentIds.every(id => isAudienceAllowed(m.knowers, id))) continue
      const key = Object.hasOwn(byScope, m.scope) ? m.scope : 'event'
      byScope[key].push(m.content)
    }
    if (byScope.world_fact.length) blocks.push(`世界常识：${byScope.world_fact.slice(0, 12).join('；')}`)
    if (byScope.event.length) blocks.push(`全员共知经历：${byScope.event.slice(0, 12).join('；')}`)
    if (byScope.character_belief.length) blocks.push(`全员共知印象与传闻：${byScope.character_belief.slice(0, 8).join('；')}`)
    if (byScope.promise.length) blocks.push(`待办与约定：${byScope.promise.slice(0, 8).join('；')}`)
    if (byScope.user_pref.length) blocks.push(`玩家公开习惯偏好：${byScope.user_pref.slice(0, 8).join('；')}`)
  }

  if (relations.length) {
    const relLines = relations.slice(0, 12).map(r => {
      const pair = r.pair || `${r.fromName || r.fromId} → ${r.toName || r.toId}`
      const att = r.attitude || r.state || ''
      const label = r.label ? `[${r.label}] ` : ''
      return `${pair}：${label}${att}${Number.isFinite(r.affinity) ? `（好感 ${r.affinity}/100）` : ''}`
    })
    if (relLines.length) blocks.push(`人物关系：${relLines.join('；')}`)
  }

  const castLines = members.map(m => {
    const cfg = m.config || {}
    const extras = [
      m.activity && `眼下正在：${m.activity}`,
      cfg.replyLength === 'short' && '回复偏简短',
      cfg.replyLength === 'long' && '可展开细节',
      cfg.actionFreq === 'none' && '不写动作',
      cfg.allowThoughts === false && '不写心声',
      cfg.customPrompt && `扮演要求：${cfg.customPrompt}`,
      Array.isArray(m.voiceSamples) && m.voiceSamples.length && `口癖参考：${m.voiceSamples.slice(0, 3).join('；')}`,
    ].filter(Boolean).join('；')
    return `- ${m.name}（${m.subtitle || '角色'}）：${(m.persona || '').slice(0, 320)}${extras ? `｜${extras}` : ''}`
  })
  blocks.push(`在场人物（除玩家「${nickname}」外）：\n${castLines.join('\n')}`)

  const sc = scene?.settings || {}
  const stateHints = []
  if (sc.autoAdvance) stateHints.push('"timeDeltaMin":数字（仅明显时间流逝时）')
  if (sc.allowEntryLeave && !sc.soloMode) {
    stateHints.push(`"enter":["角色名"],"leave":["角色名"]${availableCast.length ? `（可进场：${availableCast.slice(0, 10).join('、')}）` : ''}`)
  }
  if (sc.allowNpcSpawn && !sc.soloMode) stateHints.push('"spawnNpc":{"name":"名字","subtitle":"身份","persona":"简短性格"}')
  if (stateHints.length) {
    blocks.push(`如确有剧情推进变化，可在 JSON 的 stateDelta 字段填写 {${stateHints.join(', ')}}；普通对话填 null。`)
  }

  // Strictly include ONLY messages witnessed by EVERY present character, thoughts stripped!
  const visiblePublicMsgs = filterMessagesVisibleToAll(messages, presentIds)
  const transcript = formatDialogueTranscript(visiblePublicMsgs, { nickname, fallbackName: members[0]?.name || '角色' })
  blocks.push(`【近期公开对话（已过滤未在场私聊与私人心声）】\n${transcript || '（暂无公开对话）'}`)
  blocks.push(`请只选最自然的 1 至 ${Math.max(1, Math.min(4, maxSpeakers))} 位在场人物发言，保持风格鲜明且彼此不同，严格遵守上述世界规则与演出指引。`)
  return blocks.join('\n\n')
}

export async function ensembleReply(membersOrOpts, messages, context, data, signal, maxSpeakers = 2) {
  const isOpts = membersOrOpts && !Array.isArray(membersOrOpts)
  const opts = isOpts
    ? membersOrOpts
    : { members: membersOrOpts, messages, context, data, maxSpeakers }
  const activeSignal = isOpts ? messages : signal
  const members = opts.members || []
  const source = buildEnsembleSource(opts)
  const result = parse(await task(opts.data?.provider, 'ensemble', source, activeSignal))
  const turns = Array.isArray(result.turns) ? result.turns : []
  const resolved = []
  for (const t of turns.slice(0, Math.max(1, Math.min(4, opts.maxSpeakers || 2)))) {
    const speaker = members.find(m => m.name === t?.speaker)
    const content = short(t?.content, 4000)
    if (speaker && content) resolved.push({ character: speaker, content })
  }
  if (!resolved.length) throw Error('同屏生成未能解析角色发言，已建议改用分角色模式。')
  if (result.stateDelta && typeof result.stateDelta === 'object') {
    Object.defineProperty(resolved, 'stateDelta', { value: result.stateDelta, enumerable: false })
  }
  return resolved
}

export async function recallWorldMemories(memories, charId, messages, data, signal, warn = () => {}) {
  const authorized = filterMemoriesForCharacter(memories, charId)
  if (!authorized.length) return []
  const visibleMsgs = sanitizeHistoryForAudience(messages.slice(-8), { kind: 'character', charId })
  const query = visibleMsgs.slice(-3).map(m => stripThoughts(m.content || '')).join(' ').slice(-1000)
  const locked = authorized.filter(m => m.locked)
  const unlocked = authorized.filter(m => !m.locked)
  if (!unlocked.length) return locked

  const preselected = rankMemoriesForQuery(unlocked, query, { limit: 64 })
  let selected = preselected.slice(0, 24)
  if (data?.vectorProvider && unlocked.length > 8 && query.trim()) {
    try {
      const inputs = [query, ...preselected.map(m => `${m.content}${m.personalView ? ' ' + m.personalView : ''}`)]
      const { scores } = await post('vectors', { provider: data.vectorProvider, inputs }, signal)
      selected = rankMemoriesForQuery(preselected, query, { scores, limit: 24 })
    } catch (e) {
      if (signal?.aborted) throw e
      warn('向量检索失败，已切换到本地关键词检索。')
    }
  }
  return [...locked, ...selected]
}

function intersectKnowers(a, b) {
  if (!Array.isArray(a) || a.includes('*')) return Array.isArray(b) ? [...new Set(b)] : ['*']
  if (!Array.isArray(b) || b.includes('*')) return [...new Set(a)]
  const setB = new Set(b)
  return [...new Set(a.filter(id => setB.has(id)))]
}

function normalizeVisKey(visibleTo) {
  if (!Array.isArray(visibleTo) || !visibleTo.length || visibleTo.includes('*')) return '*'
  return [...new Set(visibleTo)].sort().join(',')
}

function splitVisibilitySegments(messages, from, to) {
  const segments = []
  for (let i = from; i < to; i++) {
    const m = messages[i]
    const key = normalizeVisKey(m?.visibleTo)
    const vis = key === '*' ? ['*'] : key.split(',')
    const prev = segments.at(-1)
    if (prev && prev.key === key) {
      prev.end = i + 1
      prev.items.push(m)
    } else {
      segments.push({ key, vis, start: i, end: i + 1, items: [m] })
    }
  }
  return segments
}

export async function compressWorld(world, scene, range, messages, data, signal) {
  const [from, to] = range
  const charById = new Map((world.characters || []).map(c => [c.id, c]))
  const idByName = new Map()
  for (const c of (world.characters || [])) {
    idByName.set(c.id, c.id)
    idByName.set(c.name, c.id)
    const base = c.name.split(/[（(]/)[0].trim()
    if (base && !idByName.has(base)) idByName.set(base, c.id)
  }
  const playerNick = short(data?.nickname, 30)
  const playerNickLower = playerNick.toLowerCase()
  const resolveCharId = ref => {
    const key = String(ref || '').trim()
    if (!key) return ''
    if (idByName.has(key)) return idByName.get(key)
    const stripped = key.split(/[（(]/)[0].trim()
    if (stripped && idByName.has(stripped)) return idByName.get(stripped)
    if (/^(?:玩家|我|用户|player|user)$/i.test(key) || (stripped && /^(?:玩家|我|用户|player|user)$/i.test(stripped))) {
      return 'player'
    }
    if (playerNick && (key.toLowerCase() === playerNickLower || stripped.toLowerCase() === playerNickLower)) {
      return 'player'
    }
    return ''
  }

  const isLockedRelationPair = (idA, idB) => {
    if (!idA || !idB) return false
    return (world.relations || []).some(r =>
      r.locked && ((r.fromId === idA && r.toId === idB) || (r.fromId === idB && r.toId === idA)),
    )
  }

  // Split visibility segments, and also chunk any unusually large segment (>30k chars)
  // so long multi-turn compressions never truncate context silently.
  const rawSegments = splitVisibilitySegments(messages, from, to)
  const segments = []
  for (const seg of rawSegments) {
    let chunk = []
    let chars = 0
    for (let idx = 0; idx < seg.items.length; idx++) {
      const m = seg.items[idx]
      const len = (m?.content?.length || 0) + 60
      if (chunk.length && chars + len > 30000) {
        segments.push({ key: seg.key, vis: seg.vis, end: seg.start + idx, items: chunk })
        chunk = []
        chars = 0
      }
      chunk.push(m)
      chars += len
    }
    if (chunk.length) segments.push({ key: seg.key, vis: seg.vis, end: seg.end, items: chunk })
  }
  const ops = []
  let runningSummary = scene.summary || ''
  let runningSummaryKnowers = scene.summary && Array.isArray(scene.summaryKnowers)
    ? [...scene.summaryKnowers]
    : ['*']

  for (const seg of segments) {
    const segIsAll = seg.key === '*'
    const segSet = new Set(seg.vis)
    const segLines = []
    for (const m of seg.items) {
      const text = plainMessageText(m.content, { includeThoughts: false }).trim()
      if (!text) continue
      const who = m.role === 'user' ? (data.nickname || '玩家') : (m.speaker || charById.get(m.author)?.name || '角色')
      const visLabel = segIsAll
        ? '[当时在场:全员]'
        : `[当时在场:${seg.vis.map(id => charById.get(id)?.name || id).join('、')}]`
      segLines.push(`${visLabel} ${who}：${text}`)
    }
    if (!segLines.length) continue

    // Only feed prior runningSummary into this segment if EVERY witness of this segment
    // was allowed to see prior runningSummary — preventing cross-segment secret leakage!
    const priorVisibleToSeg = Boolean(runningSummary) && (
      runningSummaryKnowers.includes('*')
      || (!segIsAll && seg.vis.every(id => runningSummaryKnowers.includes(id)))
    )
    const segRels = (world.relations || [])
      .filter(r => segIsAll || (r.fromId === 'player' || segSet.has(r.fromId)) && (r.toId === 'player' || segSet.has(r.toId)))
      .map(r => ({
        pair: `${r.fromId === 'player' ? (data.nickname || '玩家') : (charById.get(r.fromId)?.name || r.fromId)}与${r.toId === 'player' ? (data.nickname || '玩家') : (charById.get(r.toId)?.name || r.toId)}`,
        state: r.attitude,
        affinity: r.affinity,
      }))

    const source = `场景：${scene.title}\n上次摘要：${priorVisibleToSeg ? runningSummary : '无'}\n已知关系：${JSON.stringify(segRels)}\n新片段（已去除私人心声，严格按每条消息的 [当时在场] 决定知情者）：\n${segLines.join('\n')}`
    const report = parse(await task(data.memoryProvider || data.provider, 'memory', source, signal))
    const segSummary = short(report.summary, 1600)
    if (!segSummary) throw Error('摘要为空，已保留之前的记忆。')

    // Track cumulative summary and narrow summaryKnowers strictly to witnesses present for all summarized text
    runningSummary = priorVisibleToSeg
      ? segSummary
      : [runningSummary, segSummary].filter(Boolean).join('\n').slice(0, 1600)
    runningSummaryKnowers = segIsAll
      ? runningSummaryKnowers
      : intersectKnowers(runningSummaryKnowers, seg.vis)

    // Hard programmatic clamp: NO character absent from this segment can ever be placed in knowers!
    // Strictly distinguish three cases:
    // 1. Omitted field (undefined/null): default to this segment's witnesses (`['*']` or `[...seg.vis]`).
    // 2. Wildcard (`includes('*')`): clamp to this segment's witnesses (`['*']` or `[...seg.vis]`).
    // 3. Explicit array without '*': preserve explicit `[]` as `[]` (nobody knows), and NEVER widen
    //    unresolvable or out-of-segment names back to all present characters!
    const clampSegKnowers = rawList => {
      if (rawList === undefined || rawList === null) {
        return segIsAll ? ['*'] : [...seg.vis]
      }
      if (!Array.isArray(rawList)) return []
      if (rawList.includes('*')) {
        return segIsAll ? ['*'] : [...seg.vis]
      }
      if (rawList.length === 0) return []
      if (segIsAll) {
        return [...new Set(rawList.map(resolveCharId).filter(id => id && id !== 'player'))]
      }
      return [...new Set(rawList.map(resolveCharId).filter(id => id && id !== 'player' && segSet.has(id)))]
    }

    const events = Array.isArray(report.events) ? report.events.slice(0, 8) : []
    if (events.length) {
      for (const ev of events) {
        const content = short(ev?.content, 240)
        if (!content) continue
        const knowers = clampSegKnowers(ev.knowers)
        const beliefs = {}
        if (ev.beliefs && typeof ev.beliefs === 'object') {
          for (const [k, v] of Object.entries(ev.beliefs)) {
            const cid = resolveCharId(k)
            if (cid && (segIsAll || segSet.has(cid)) && short(v, 180)) {
              beliefs[cid] = short(v, 180)
            }
          }
        }
        ops.push({
          op: 'upsert_memory',
          summary: `归档记忆：${content.slice(0, 20)}`,
          data: {
            scope: ev.scope || 'event',
            origin: 'compressed',
            content,
            knowers,
            beliefs,
            sourceSceneId: scene.id,
            sourceSeq: seg.end,
          },
        })
      }
    } else {
      for (const fact of (Array.isArray(report.facts) ? report.facts.slice(0, 6) : [])) {
        const content = short(fact, 240)
        if (!content) continue
        ops.push({
          op: 'upsert_memory',
          summary: `归档记忆：${content.slice(0, 20)}`,
          data: {
            scope: 'event',
            origin: 'compressed',
            content,
            knowers: segIsAll ? ['*'] : [...seg.vis],
            sourceSceneId: scene.id,
            sourceSeq: seg.end,
          },
        })
      }
    }
    for (const item of (Array.isArray(report.relations) ? report.relations.slice(0, 6) : [])) {
      const pair = short(item?.pair, 65)
      const state = short(item?.state, 160)
      if (!pair || !state) continue
      const parts = pair.split(/[与和、\-→]+/).map(s => s.trim()).filter(Boolean)
      if (parts.length < 2) continue
      const fromResolved = resolveCharId(parts[0])
      const toResolved = resolveCharId(parts[1])
      if (!fromResolved || !toResolved || fromResolved === toResolved) continue
      if (isLockedRelationPair(fromResolved, toResolved)) continue
      const nonPlayerIds = [fromResolved, toResolved].filter(id => id && id !== 'player')
      if (!segIsAll && nonPlayerIds.some(id => !segSet.has(id))) continue
      ops.push({
        op: 'upsert_relation',
        source: 'compressed',
        summary: `更新关系：${pair}`,
        data: {
          fromId: fromResolved,
          toId: toResolved,
          from: fromResolved,
          to: toResolved,
          attitude: state,
          affinity: Math.round(Math.min(100, Math.max(0, Number(item.affinity ?? 50) || 50))),
          source: 'compressed',
          respectLock: true,
        },
      })
    }
  }

  ops.unshift({
    op: 'update_scene',
    summary: '更新场景剧情摘要',
    data: { sceneId: scene.id, summary: runningSummary, summaryThrough: to, summaryKnowers: runningSummaryKnowers },
  })
  return ops
}
export function narrate(c,messages,context,data,signal,update,presentIds=null) {
  const visible = Array.isArray(presentIds) && presentIds.length
    ? filterMessagesVisibleToAll(messages, presentIds)
    : messages
  return task(data.provider,'narration',`${context}\n${lines(visible.slice(-16),c.name).slice(-14000)}`,signal,update)
}

export function changeOfScene(messages) {
  return /次日|翌日|第二天|转眼间|数日后|几天后|夜幕降临|天亮了|镜头切换|场景切换|来到(?:了)?|抵达(?:了)?|走进(?:了)?|推开.{0,8}门/.test(messages.map(m=>plainMessageText(m.content,{includeThoughts:false})).join(' '))
}
export function scenePrompt(thread,c,at,data) {
  const cast=c.members || [c]
  const story=storyAt(thread,at+1)
  return [`${data.artStyle || '日系动画，细腻光影，电影感构图'}。用单幅插画描绘最后一幕，不要文字或字幕。`,
    `可出场角色：${cast.map(m=>`${m.name}（${m.appearance || m.subtitle}）`).join('、')}`,
    thread.group?.scene,story.scene,lines(thread.messages.slice(Math.max(0,at-5),at+1),c.name,{includeThoughts:false}).slice(-1800)].filter(Boolean).join('\n')
}
export const refine=(data,prompt,signal)=>task(data.promptProvider||data.provider,'prompt',prompt,signal)

async function reference(src,signal) {
  if (src.startsWith('data:image/')) return src.split(',')[1]
  if (!src.startsWith('/portraits/') && !src.startsWith('/api/art/')) throw Error('参考图无效。')
  const r=await fetch(src,{signal})
  if(!r.ok) throw Error('无法加载参考图。')
  const blob=await r.blob()
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
export async function generate({data,thread,worldId,sceneId,at,prompt,size='1536x1024',cast=[],extra},signal) {
  if(!data.imageProvider) throw Error('请先在个人设置中添加绘图接口。')
  const refs=await Promise.all([...cast.map(m=>m.image),...(extra?[extra]:[])].map(src=>reference(src,signal)))
  const direction=cast.length?`\n按参考图顺序保持这些角色的外观：${cast.map(m=>m.name).join('、')}。`:''
  const {image}=await post('image',{provider:data.imageProvider,prompt:prompt+direction,size,refs},signal)
  signal.throwIfAborted()
  if (worldId) {
    const saved = await saveServerArt({
      worldId,
      sceneId: sceneId || thread?.id || '',
      ownerId: thread?.owner || worldId,
      atSeq: at,
      prompt,
      size,
      dataUrl: image,
    })
    return { ...saved, thread: sceneId || thread?.id || '' }
  }
  const picture={id:crypto.randomUUID(),image,prompt,size,at,time:Date.now(),thread:thread.id,owner:thread.owner || thread.id}
  await storePicture(picture)
  return picture
}
