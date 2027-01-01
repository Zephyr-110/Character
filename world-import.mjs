import { defaultClock, normalizeClock } from './world-clock.mjs'

export const WORLD_IMPORT_PROMPT_TEMPLATE = `请按以下 Markdown 格式，为我生成一套可直接导入 Echo 的虚拟世界设定（不要输出多余解释）：

# 世界名称
例如：城南老院的一家人

## 题材
现代日常

## 背景设定
简要写清时代、地点、家庭或组织背景，以及生活氛围。

## 世界规则
写清不可违背的现实或奇幻规则（例如：普通现代社会、无超自然力量）。

## 初始时间
2026-05-12 19:20

## 玩家资料
- 身份：家里的老二，大二在读
- 外貌：中等个子，总穿深色卫衣
- 背景：放暑假刚回家
- 习惯：不吃香菜，熬夜爱喝冰美式

## 人物
### 姐姐 | 嘴硬心软的亲姐姐 | 主角
- 外貌：齐肩黑发，常戴银色耳钉
- 设定：25岁，刚工作两年，嘴上总嫌弃弟弟/妹妹拖延，其实每次出门都会顺手带吃的。有自己的工作压力和生活圈，不会事事围着玩家转。
- 口癖：行吧随你；又忘带钥匙了？
- 开场白：*她把钥匙往鞋柜上一丢，顺手踢掉运动鞋。* 回来得挺早啊，今晚想吃什么？

### 妈妈 | 细心爱操心的母亲 | 主角
- 外貌：短卷发，系着格子围裙
- 设定：50岁，做饭很拿手，最操心两个孩子的作息和工作。

## 关系
- 姐姐 -> 玩家 | 姐弟/姐妹 | 平时爱斗嘴，心里护短 | 72
- 妈妈 -> 姐姐 | 母女 | 觉得她最近工作太拼、压力太大 | 80

## 初始记忆
- [常识] (知情: 全部) 家里养了一只叫团子的橘猫。
- [偏好] (知情: 姐姐,妈妈) 玩家不吃香菜，点菜时会习惯性备注。
- [事件] (知情: 姐姐,妈妈) 上周姐姐加班到半夜发烧，是妈妈去送的药。
- [秘密] (知情: 姐姐) 姐姐正在偷偷准备跳槽面试，还没告诉父母。

## 场景
### 客厅 | 家里客厅 | 在场: 姐姐,妈妈
傍晚饭前，电视开着声音不大，厨房飘出炖汤的香味。`

const SCOPE_ALIAS = {
  常识: 'world_fact',
  世界常识: 'world_fact',
  世界事实: 'world_fact',
  world_fact: 'world_fact',
  事件: 'event',
  经历: 'event',
  event: 'event',
  印象: 'character_belief',
  传闻: 'character_belief',
  误解: 'character_belief',
  character_belief: 'character_belief',
  约定: 'promise',
  承诺: 'promise',
  promise: 'promise',
  偏好: 'user_pref',
  习惯: 'user_pref',
  user_pref: 'user_pref',
  秘密: 'secret',
  secret: 'secret',
}

function splitPipe(line) {
  return String(line || '').split(/[|｜]/).map(s => s.trim())
}

function parseDateTime(raw) {
  const s = String(raw || '').trim()
  const m = s.match(/(\d{1,4})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?(?:[\sT]+(\d{1,2})[:：](\d{1,2}))?/)
  if (!m) return defaultClock()
  return normalizeClock({
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: m[4] !== undefined ? Number(m[4]) : 19,
    minute: m[5] !== undefined ? Number(m[5]) : 0,
  })
}

function normalizeJsonPack(obj) {
  if (!obj || typeof obj !== 'object') throw Error('世界包格式无效。')
  const w = obj.world && typeof obj.world === 'object' ? obj.world : obj
  const name = String(w.name || obj.name || '').trim()
  if (!name) throw Error('世界包缺少世界名称（name）。')

  const player = obj.player || obj.playerProfile || w.playerProfile || {}
  const clock = typeof (obj.clock || w.clock) === 'string'
    ? parseDateTime(obj.clock || w.clock)
    : normalizeClock(obj.clock || w.clock || defaultClock())

  const characters = (Array.isArray(obj.characters) ? obj.characters : [])
    .filter(c => c && typeof c.name === 'string' && c.name.trim())
    .map(c => ({
      name: c.name.trim().slice(0, 30),
      subtitle: String(c.subtitle || '').trim().slice(0, 48),
      kind: c.kind === 'npc' ? 'npc' : 'main',
      appearance: String(c.appearance || '').trim().slice(0, 200),
      persona: String(c.persona || '').trim().slice(0, 2400) || `${c.name.trim()}，${c.subtitle || '世界中的居民'}。`,
      greeting: String(c.greeting || '').trim().slice(0, 1000),
      voiceSamples: Array.isArray(c.voiceSamples) ? c.voiceSamples.map(v => String(v).trim()).filter(Boolean).slice(0, 4) : [],
      activity: String(c.activity || '').trim().slice(0, 140),
      config: c.config && typeof c.config === 'object' ? c.config : {},
    }))

  const relations = (Array.isArray(obj.relations) ? obj.relations : [])
    .filter(r => r && (r.from || r.fromName) && (r.to || r.toName))
    .map(r => ({
      from: String(r.from || r.fromName).trim(),
      to: String(r.to || r.toName).trim(),
      label: String(r.label || '').trim().slice(0, 30),
      attitude: String(r.attitude || r.state || '').trim().slice(0, 200),
      affinity: Math.max(0, Math.min(100, Number(r.affinity ?? 50) || 50)),
      locked: Boolean(r.locked),
    }))

  const memories = (Array.isArray(obj.memories) ? obj.memories : [])
    .filter(m => m && typeof m.content === 'string' && m.content.trim())
    .map(m => ({
      scope: SCOPE_ALIAS[String(m.scope || 'event').trim().toLowerCase()] || 'event',
      knowers: Array.isArray(m.knowers) ? m.knowers.map(k => String(k).trim()).filter(Boolean) : ['*'],
      beliefs: m.beliefs && typeof m.beliefs === 'object' ? m.beliefs : {},
      content: m.content.trim().slice(0, 300),
      locked: Boolean(m.locked),
    }))

  const scenes = (Array.isArray(obj.scenes) ? obj.scenes : [])
    .filter(s => s && typeof s.title === 'string' && s.title.trim())
    .map(s => ({
      title: s.title.trim().slice(0, 40),
      location: String(s.location || s.title).trim().slice(0, 60),
      description: String(s.description || '').trim().slice(0, 600),
      kind: s.kind === 'dynamic' ? 'dynamic' : 'fixed',
      present: Array.isArray(s.present) ? s.present.map(p => String(p).trim()).filter(Boolean) : [],
      settings: s.settings && typeof s.settings === 'object' ? s.settings : {},
    }))

  return {
    world: {
      name: name.slice(0, 60),
      genre: String(w.genre || obj.genre || '自由世界').trim().slice(0, 24),
      premise: String(w.premise || obj.premise || '').trim().slice(0, 3000),
      rules: String(w.rules || obj.rules || '').trim().slice(0, 2000),
      playerProfile: {
        identity: String(player.identity || '').trim().slice(0, 200),
        appearance: String(player.appearance || '').trim().slice(0, 200),
        background: String(player.background || '').trim().slice(0, 500),
        abilities: String(player.abilities || '').trim().slice(0, 300),
      },
      clock,
    },
    characters,
    relations,
    memories,
    scenes,
  }
}

function parseMarkdownPack(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n')
  const pack = {
    world: { name: '', genre: '自由世界', premise: '', rules: '', playerProfile: {}, clock: defaultClock() },
    characters: [],
    relations: [],
    memories: [],
    scenes: [],
  }

  let section = ''
  let currentChar = null
  let currentScene = null

  const flushSub = () => {
    if (currentChar) { pack.characters.push(currentChar); currentChar = null }
    if (currentScene) { pack.scenes.push(currentScene); currentScene = null }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('# ') && !line.startsWith('## ')) {
      flushSub()
      const title = line.slice(2).trim().replace(/^世界(?:名称)?[:：]\s*/, '')
      if (title && title !== '世界名称') pack.world.name = title
      else section = 'title'
      continue
    }
    if (line.startsWith('## ')) {
      flushSub()
      section = line.slice(3).trim()
      continue
    }
    if (line.startsWith('### ')) {
      flushSub()
      const header = line.slice(4).trim()
      if (/人物|角色/.test(section)) {
        const [name, subtitle = '', roleKind = ''] = splitPipe(header)
        currentChar = {
          name,
          subtitle,
          kind: /npc/i.test(roleKind) ? 'npc' : 'main',
          appearance: '',
          persona: '',
          greeting: '',
          voiceSamples: [],
          activity: '',
        }
      } else if (/场景/.test(section)) {
        const [title, location = '', presentPart = ''] = splitPipe(header)
        const presentRaw = presentPart.replace(/^在场[:：]\s*/, '')
        const present = presentRaw ? presentRaw.split(/[,，、]/).map(s => s.trim()).filter(Boolean) : []
        currentScene = { title, location: location || title, description: '', kind: 'fixed', present }
      }
      continue
    }

    if (!section) {
      const kv = line.replace(/^[-*•]\s*/, '').match(/^([^:：]+)[:：]\s*(.+)$/)
      if (kv) {
        const [, k, v] = kv
        if (/题材|分类|类型/.test(k)) pack.world.genre = v
        else if (/时间|时钟/.test(k)) pack.world.clock = parseDateTime(v)
        else if (/背景|世界观|简介/.test(k)) pack.world.premise = pack.world.premise ? `${pack.world.premise}\n${v}` : v
        else if (/规则/.test(k)) pack.world.rules = pack.world.rules ? `${pack.world.rules}\n${v}` : v
      }
      continue
    }
    if (section === 'title' && !pack.world.name) {
      pack.world.name = line
      continue
    }
    if (/题材|分类/.test(section)) {
      pack.world.genre = line
    } else if (/背景|世界观|简介/.test(section)) {
      pack.world.premise = pack.world.premise ? `${pack.world.premise}\n${line}` : line
    } else if (/规则/.test(section)) {
      pack.world.rules = pack.world.rules ? `${pack.world.rules}\n${line}` : line
    } else if (/时间|时钟/.test(section)) {
      pack.world.clock = parseDateTime(line)
    } else if (/玩家/.test(section)) {
      const cleaned = line.replace(/^[-*•]\s*/, '')
      const kv = cleaned.match(/^([^:：]+)[:：]\s*(.+)$/)
      if (kv) {
        const [, k, v] = kv
        if (/身份|称呼/.test(k)) pack.world.playerProfile.identity = v
        else if (/外貌|外观/.test(k)) pack.world.playerProfile.appearance = v
        else if (/能力|特长|习惯|偏好/.test(k)) pack.world.playerProfile.abilities = pack.world.playerProfile.abilities ? `${pack.world.playerProfile.abilities}；${v}` : v
        else pack.world.playerProfile.background = pack.world.playerProfile.background ? `${pack.world.playerProfile.background}；${v}` : v
      } else {
        pack.world.playerProfile.background = pack.world.playerProfile.background ? `${pack.world.playerProfile.background}\n${cleaned}` : cleaned
      }
    } else if (/人物|角色/.test(section) && currentChar) {
      const cleaned = line.replace(/^[-*•]\s*/, '')
      const kv = cleaned.match(/^([^:：]+)[:：]\s*(.+)$/)
      if (kv) {
        const [, k, v] = kv
        if (/身份|简介|头衔/.test(k)) currentChar.subtitle = v
        else if (/类型/.test(k)) currentChar.kind = /npc/i.test(v) ? 'npc' : 'main'
        else if (/外貌|外观/.test(k)) currentChar.appearance = v
        else if (/开场/.test(k)) currentChar.greeting = v
        else if (/口癖|范例|语癖/.test(k)) currentChar.voiceSamples = v.split(/[;；]/).map(s => s.trim()).filter(Boolean)
        else if (/状态|正在做/.test(k)) currentChar.activity = v
        else if (/设定|性格|背景/.test(k)) currentChar.persona = currentChar.persona ? `${currentChar.persona}\n${v}` : v
        else currentChar.persona = currentChar.persona ? `${currentChar.persona}\n${cleaned}` : cleaned
      } else {
        currentChar.persona = currentChar.persona ? `${currentChar.persona}\n${cleaned}` : cleaned
      }
    } else if (/关系/.test(section)) {
      const cleaned = line.replace(/^[-*•]\s*/, '')
      const parts = splitPipe(cleaned)
      const pairMatch = parts[0]?.match(/^(.+?)(?:->|→|对|与)(.+)$/)
      if (pairMatch) {
        const affMatch = parts[3] !== undefined ? String(parts[3]).match(/-?\d+/) : null
        pack.relations.push({
          from: pairMatch[1].trim(),
          to: pairMatch[2].trim(),
          label: parts[1] || '',
          attitude: parts[2] || parts[1] || '',
          affinity: affMatch ? Number(affMatch[0]) : 50,
        })
      }
    } else if (/记忆/.test(section)) {
      const cleaned = line.replace(/^[-*•]\s*/, '')
      const [mainPart, ...beliefParts] = splitPipe(cleaned)
      let rest = mainPart
      let scope = 'event'
      let knowers = ['*']
      const scopeMatch = rest.match(/^\[([^\]]+)\]\s*(.*)$/)
      if (scopeMatch) {
        scope = SCOPE_ALIAS[scopeMatch[1].trim().toLowerCase()] || SCOPE_ALIAS[scopeMatch[1].trim()] || 'event'
        rest = scopeMatch[2]
      }
      const knowerMatch = rest.match(/^[（(\[](?:知情[:：]\s*)?([^)）\]]+)[)）\]]\s*(.*)$/)
      if (knowerMatch) {
        const rawKnowers = knowerMatch[1].trim()
        knowers = /^(?:全部|所有人|\*|all)$/i.test(rawKnowers)
          ? ['*']
          : rawKnowers.split(/[,，、]/).map(s => s.trim()).filter(Boolean)
        rest = knowerMatch[2]
      }
      const beliefs = {}
      for (const bp of beliefParts) {
        for (const item of bp.split(/[;；]/)) {
          const kv = item.trim().match(/^([^:：]+)[:：]\s*(.+)$/)
          if (kv) beliefs[kv[1].trim()] = kv[2].trim()
        }
      }
      if (rest.trim()) {
        pack.memories.push({ scope, knowers, content: rest.trim(), beliefs })
      }
    } else if (/场景/.test(section) && currentScene) {
      const cleaned = line.replace(/^[-*•]\s*/, '')
      const kv = cleaned.match(/^([^:：]+)[:：]\s*(.+)$/)
      if (kv) {
        const [, k, v] = kv
        if (/类型/.test(k)) currentScene.kind = /动态|dynamic/i.test(v) ? 'dynamic' : 'fixed'
        else if (/地点/.test(k)) currentScene.location = v
        else if (/在场/.test(k)) currentScene.present = v.split(/[,，、]/).map(s => s.trim()).filter(Boolean)
        else if (/描述|背景/.test(k)) currentScene.description = currentScene.description ? `${currentScene.description}\n${v}` : v
        else currentScene.description = currentScene.description ? `${currentScene.description}\n${cleaned}` : cleaned
      } else {
        currentScene.description = currentScene.description ? `${currentScene.description}\n${cleaned}` : cleaned
      }
    }
  }
  flushSub()
  return normalizeJsonPack(pack)
}

/**
 * Parse either a structured JSON world pack or a human-friendly Markdown pack
 * (easily generated by external AI tools using WORLD_IMPORT_PROMPT_TEMPLATE).
 */
export function parseWorldPack(input) {
  if (input && typeof input === 'object') return normalizeJsonPack(input)
  const raw = String(input || '').trim()
  if (!raw) throw Error('请粘贴世界设定内容（支持 JSON 或 Markdown 模板）。')
  if (raw.startsWith('{')) {
    try {
      return normalizeJsonPack(JSON.parse(raw))
    } catch (e) {
      throw Error('JSON 解析失败：' + e.message)
    }
  }
  // Support fenced JSON block pasted from an external AI tool
  const jsonFence = raw.match(/```json\s*([\s\S]*?)```/i)
  if (jsonFence) {
    try {
      return normalizeJsonPack(JSON.parse(jsonFence[1]))
    } catch (e) {
      throw Error('JSON 代码块解析失败：' + e.message)
    }
  }
  return parseMarkdownPack(raw)
}
