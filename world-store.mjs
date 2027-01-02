import { randomUUID } from 'node:crypto'
import { mkdirSync, unlinkSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ChatError } from './connections.mjs'
import { defaultClock, normalizeClock, advanceClock, applyClockPreset, formatClock, resolveClockUpdate } from './world-clock.mjs'
import { parseWorldPack } from './world-import.mjs'

const parseJson = (raw, fallback) => {
  if (!raw || typeof raw !== 'string') return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

const cleanStr = (v, max = 200, fallback = '') =>
  typeof v === 'string' ? v.trim().slice(0, max) : fallback

const DEFAULT_CHAR_CONFIG = {
  replyLength: 'medium',
  actionFreq: 'normal',
  allowThoughts: true,
  proactivity: 'medium',
  improv: 'medium',
  multiBubble: false,
  customPrompt: '',
}

const DEFAULT_SCENE_CONFIG = {
  autoAdvance: true,
  allowEntryLeave: true,
  allowNpcSpawn: false,
  speechMode: 'smart', // 'smart' | 'all' | 'ensemble'
  maxSpeakers: 2,
  soloMode: false,
  extraPrompt: '',
}

export function normalizeCharConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {}
  return {
    replyLength: ['short', 'medium', 'long'].includes(c.replyLength) ? c.replyLength : DEFAULT_CHAR_CONFIG.replyLength,
    actionFreq: ['none', 'rare', 'normal', 'rich'].includes(c.actionFreq) ? c.actionFreq : DEFAULT_CHAR_CONFIG.actionFreq,
    allowThoughts: c.allowThoughts === undefined ? true : Boolean(c.allowThoughts),
    proactivity: ['low', 'medium', 'high'].includes(c.proactivity) ? c.proactivity : DEFAULT_CHAR_CONFIG.proactivity,
    improv: ['low', 'medium', 'high'].includes(c.improv) ? c.improv : DEFAULT_CHAR_CONFIG.improv,
    multiBubble: Boolean(c.multiBubble),
    customPrompt: cleanStr(c.customPrompt, 600),
  }
}

export function normalizeSceneConfig(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const maxSpeakers = Math.max(1, Math.min(6, Math.floor(Number(s.maxSpeakers) || 2)))
  return {
    autoAdvance: s.autoAdvance === undefined ? true : Boolean(s.autoAdvance),
    allowEntryLeave: s.allowEntryLeave === undefined ? true : Boolean(s.allowEntryLeave),
    allowNpcSpawn: Boolean(s.allowNpcSpawn),
    speechMode: ['smart', 'all', 'ensemble'].includes(s.speechMode) ? s.speechMode : DEFAULT_SCENE_CONFIG.speechMode,
    maxSpeakers,
    soloMode: Boolean(s.soloMode),
    extraPrompt: cleanStr(s.extraPrompt, 500),
  }
}

function parseQuotaMB(explicit, envName, fallbackMB) {
  const raw = explicit !== undefined ? explicit : process.env[envName]
  if (raw === undefined || raw === null || raw === '') return fallbackMB > 0 ? fallbackMB * 1024 * 1024 : 0
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n * 1024 * 1024)
}

function parseQuotaCount(explicit, envName, fallbackCount) {
  const raw = explicit !== undefined ? explicit : process.env[envName]
  if (raw === undefined || raw === null || raw === '') return Math.max(0, fallbackCount)
  const n = Math.floor(Number(raw))
  if (!Number.isFinite(n) || n <= 0) return 0
  return n
}

export function openWorldStore(directory, options = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const artRoot = join(directory, 'art')
  mkdirSync(artRoot, { recursive: true, mode: 0o700 })

  const now = options.now || (() => Date.now())
  const db = new DatabaseSync(join(directory, 'echo.db'))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS user_prefs (
      user_id TEXT PRIMARY KEY,
      nickname TEXT NOT NULL DEFAULT '漫游者',
      provider TEXT NOT NULL DEFAULT '',
      memory_window INTEGER NOT NULL DEFAULT 16,
      prefs_json TEXT NOT NULL DEFAULT '{}',
      favorites_json TEXT NOT NULL DEFAULT '[]',
      reading_json TEXT NOT NULL DEFAULT '{}',
      huideng_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_templates (
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (id, user_id)
    );

    CREATE TABLE IF NOT EXISTS worlds (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      genre TEXT NOT NULL DEFAULT '自由世界',
      premise TEXT NOT NULL DEFAULT '',
      rules TEXT NOT NULL DEFAULT '',
      player_profile_json TEXT NOT NULL DEFAULT '{}',
      clock_json TEXT NOT NULL DEFAULT '{}',
      settings_json TEXT NOT NULL DEFAULT '{}',
      active_scene_id TEXT NOT NULL DEFAULT '',
      director_notes TEXT NOT NULL DEFAULT '',
      legacy_source_id TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_worlds_user ON worlds(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS world_characters (
      id TEXT NOT NULL,
      world_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'main',
      template_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      position TEXT NOT NULL DEFAULT '50% 30%',
      appearance TEXT NOT NULL DEFAULT '',
      persona TEXT NOT NULL DEFAULT '',
      greeting TEXT NOT NULL DEFAULT '',
      voice_samples_json TEXT NOT NULL DEFAULT '[]',
      activity TEXT NOT NULL DEFAULT '',
      config_json TEXT NOT NULL DEFAULT '{}',
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (id, world_id),
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chars_world ON world_characters(world_id, user_id);

    CREATE TABLE IF NOT EXISTS world_relations (
      id TEXT NOT NULL,
      world_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      attitude TEXT NOT NULL DEFAULT '',
      affinity INTEGER NOT NULL DEFAULT 50,
      notes TEXT NOT NULL DEFAULT '',
      locked INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (id, world_id),
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_rels_world ON world_relations(world_id, user_id);

    CREATE TABLE IF NOT EXISTS scenes (
      id TEXT NOT NULL,
      world_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'dynamic',
      title TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      present_ids_json TEXT NOT NULL DEFAULT '[]',
      settings_json TEXT NOT NULL DEFAULT '{}',
      wallpaper_id TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      summary_through INTEGER NOT NULL DEFAULT 0,
      summary_knowers_json TEXT NOT NULL DEFAULT '["*"]',
      temp_direction TEXT NOT NULL DEFAULT '',
      last_undoable_turn_id TEXT NOT NULL DEFAULT '',
      legacy_branch TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (id, world_id),
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_scenes_world ON scenes(world_id, user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      scene_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'main',
      seq INTEGER NOT NULL,
      turn_id TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      author_id TEXT NOT NULL DEFAULT '',
      speaker TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      visible_to_json TEXT NOT NULL DEFAULT '[]',
      world_time_json TEXT NOT NULL DEFAULT '{}',
      versions_json TEXT NOT NULL DEFAULT '[]',
      state_delta_json TEXT NOT NULL DEFAULT '',
      meta_json TEXT NOT NULL DEFAULT '{}',
      interrupted INTEGER NOT NULL DEFAULT 0,
      opening INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_msgs_scene_chan ON messages(world_id, scene_id, channel, seq);
    CREATE INDEX IF NOT EXISTS idx_msgs_turn ON messages(world_id, scene_id, turn_id);

    CREATE TABLE IF NOT EXISTS world_memories (
      id TEXT NOT NULL,
      world_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'event',
      origin TEXT NOT NULL DEFAULT 'manual',
      knowers_json TEXT NOT NULL DEFAULT '["*"]',
      beliefs_json TEXT NOT NULL DEFAULT '{}',
      content TEXT NOT NULL,
      source_scene_id TEXT NOT NULL DEFAULT '',
      source_seq INTEGER NOT NULL DEFAULT 0,
      source_turn_id TEXT NOT NULL DEFAULT '',
      world_time_json TEXT NOT NULL DEFAULT '{}',
      locked INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (id, world_id),
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_mems_world ON world_memories(world_id, user_id, status);

    CREATE TABLE IF NOT EXISTS art_assets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      world_id TEXT NOT NULL DEFAULT '',
      scene_id TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL DEFAULT '',
      at_seq INTEGER NOT NULL DEFAULT 0,
      prompt TEXT NOT NULL DEFAULT '',
      size TEXT NOT NULL DEFAULT '1536x1024',
      star INTEGER NOT NULL DEFAULT 0,
      mime TEXT NOT NULL DEFAULT 'image/webp',
      file_name TEXT NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_art_user ON art_assets(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_art_scene ON art_assets(user_id, scene_id);

    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      proposals_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_msgs_user ON agent_messages(user_id, seq);
  `)

  // Safe schema migrations for existing SQLite databases
  const sceneCols = db.prepare('PRAGMA table_info(scenes)').all()
  if (!sceneCols.some(col => col.name === 'summary_knowers_json')) {
    db.exec(`ALTER TABLE scenes ADD COLUMN summary_knowers_json TEXT NOT NULL DEFAULT '["*"]'`)
  }
  const msgCols = db.prepare('PRAGMA table_info(messages)').all()
  if (!msgCols.some(col => col.name === 'meta_json')) {
    db.exec(`ALTER TABLE messages ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'`)
  }

  function quotasFor(user) {
    if (user?.role === 'owner') {
      return {
        textBytes: parseQuotaMB(options.ownerTextQuotaMB, 'ECHO_OWNER_TEXT_MB', 0),
        artLimit: parseQuotaCount(options.ownerArtLimit, 'ECHO_OWNER_ART_LIMIT', 0),
      }
    }
    return {
      textBytes: parseQuotaMB(options.memberTextQuotaMB, 'ECHO_MEMBER_TEXT_MB', 32),
      artLimit: parseQuotaCount(options.memberArtLimit, 'ECHO_MEMBER_ART_LIMIT', 60),
    }
  }

  function usageFor(userId) {
    const msgBytes = db.prepare('SELECT COALESCE(SUM(LENGTH(content) + LENGTH(versions_json)), 0) AS n FROM messages WHERE user_id = ?').get(userId)?.n || 0
    const memBytes = db.prepare('SELECT COALESCE(SUM(LENGTH(content) + LENGTH(beliefs_json)), 0) AS n FROM world_memories WHERE user_id = ?').get(userId)?.n || 0
    const worldBytes = db.prepare('SELECT COALESCE(SUM(LENGTH(premise) + LENGTH(rules) + LENGTH(player_profile_json)), 0) AS n FROM worlds WHERE user_id = ?').get(userId)?.n || 0
    const charBytes = db.prepare('SELECT COALESCE(SUM(LENGTH(persona) + LENGTH(greeting)), 0) AS n FROM world_characters WHERE user_id = ?').get(userId)?.n || 0
    const artRow = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM art_assets WHERE user_id = ?').get(userId)
    return {
      textBytes: Number(msgBytes) + Number(memBytes) + Number(worldBytes) + Number(charBytes),
      artCount: Number(artRow?.count || 0),
      artBytes: Number(artRow?.bytes || 0),
    }
  }

  function assertTextQuota(user, addedBytes = 0) {
    const { textBytes: limit } = quotasFor(user)
    if (!limit) return
    const { textBytes: used } = usageFor(user.userId)
    if (used + addedBytes > limit) {
      const mb = (limit / (1024 * 1024)).toFixed(1)
      throw new ChatError(`账号文本存储已达配额上限（${mb} MB），请清理旧世界或联系站主调整限额。`, 413)
    }
  }

  function assertArtQuota(user, adding = 1) {
    const { artLimit } = quotasFor(user)
    if (!artLimit) return
    const { artCount } = usageFor(user.userId)
    if (artCount + adding > artLimit) {
      throw new ChatError(`账号画室图片数量已达配额上限（${artLimit} 张），请清理旧图或联系站主调整限额。`, 413)
    }
  }

  let txDepth = 0
  function tx(fn) {
    const outer = txDepth === 0
    const sp = outer ? null : `sp_${txDepth}`
    db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`)
    txDepth++
    try {
      const result = fn()
      txDepth--
      db.exec(outer ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`)
      return result
    } catch (err) {
      txDepth--
      try {
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`)
      } catch { /* ignore */ }
      throw err
    }
  }

  function ensurePrefsRow(user) {
    let row = db.prepare('SELECT * FROM user_prefs WHERE user_id = ?').get(user.userId)
    if (!row) {
      const ts = now()
      const defaultNick = user.role === 'owner' ? '漫游者' : cleanStr(user.username, 24, '漫游者')
      db.prepare(`
        INSERT INTO user_prefs (user_id, nickname, provider, memory_window, prefs_json, favorites_json, reading_json, huideng_json, revision, updated_at)
        VALUES (?, ?, '', 16, '{}', '[]', '{}', '{}', 1, ?)
      `).run(user.userId, defaultNick, ts)
      row = db.prepare('SELECT * FROM user_prefs WHERE user_id = ?').get(user.userId)
    }
    return row
  }

  function formatPrefs(row) {
    const extra = parseJson(row.prefs_json, {})
    return {
      nickname: row.nickname,
      provider: row.provider,
      memory: row.memory_window,
      memoryProvider: extra.memoryProvider || '',
      promptProvider: extra.promptProvider || '',
      imageProvider: extra.imageProvider || '',
      vectorProvider: extra.vectorProvider || '',
      autoMemory: Boolean(extra.autoMemory),
      autoArt: Boolean(extra.autoArt),
      artStyle: extra.artStyle || '日系动画，细腻光影，电影感构图',
      threshold: Number(extra.threshold || 24),
      favorites: parseJson(row.favorites_json, []),
      reading: parseJson(row.reading_json, {}),
      huideng: parseJson(row.huideng_json, null),
      revision: row.revision,
      updatedAt: row.updated_at,
    }
  }

  function getPrefs(user) {
    return formatPrefs(ensurePrefsRow(user))
  }

  function savePrefs(user, patch = {}, { expectedRevision } = {}) {
    return tx(() => {
      const row = ensurePrefsRow(user)
      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== row.revision) {
        throw new ChatError('个人设置已在另一台设备更新，请同步后再试。', 409)
      }
      const cur = formatPrefs(row)
      const nickname = patch.nickname !== undefined ? cleanStr(patch.nickname, 24) || cur.nickname : cur.nickname
      const provider = patch.provider !== undefined ? cleanStr(patch.provider, 64) : cur.provider
      const memory = patch.memory !== undefined ? Math.max(4, Math.min(60, Math.floor(Number(patch.memory) || 16))) : cur.memory
      const nextExtra = {
        memoryProvider: patch.memoryProvider !== undefined ? cleanStr(patch.memoryProvider, 64) : cur.memoryProvider,
        promptProvider: patch.promptProvider !== undefined ? cleanStr(patch.promptProvider, 64) : cur.promptProvider,
        imageProvider: patch.imageProvider !== undefined ? cleanStr(patch.imageProvider, 64) : cur.imageProvider,
        vectorProvider: patch.vectorProvider !== undefined ? cleanStr(patch.vectorProvider, 64) : cur.vectorProvider,
        autoMemory: patch.autoMemory !== undefined ? Boolean(patch.autoMemory) : cur.autoMemory,
        autoArt: patch.autoArt !== undefined ? Boolean(patch.autoArt) : cur.autoArt,
        artStyle: patch.artStyle !== undefined ? cleanStr(patch.artStyle, 160) : cur.artStyle,
        threshold: patch.threshold !== undefined ? Math.max(memory + 2, Math.min(120, Math.floor(Number(patch.threshold) || 24))) : Math.max(memory + 2, cur.threshold),
      }
      const favorites = Array.isArray(patch.favorites) ? patch.favorites.map(v => cleanStr(v, 64)).filter(Boolean) : cur.favorites
      const reading = patch.reading && typeof patch.reading === 'object' ? patch.reading : cur.reading
      const huideng = patch.huideng !== undefined ? patch.huideng : cur.huideng
      const ts = now()
      const rev = row.revision + 1
      db.prepare(`
        UPDATE user_prefs
        SET nickname = ?, provider = ?, memory_window = ?, prefs_json = ?, favorites_json = ?, reading_json = ?, huideng_json = ?, revision = ?, updated_at = ?
        WHERE user_id = ?
      `).run(
        nickname, provider, memory,
        JSON.stringify(nextExtra), JSON.stringify(favorites), JSON.stringify(reading),
        JSON.stringify(huideng ?? {}), rev, ts, user.userId,
      )
      return getPrefs(user)
    })
  }

  function listTemplates(user) {
    return db.prepare('SELECT data_json FROM custom_templates WHERE user_id = ? ORDER BY updated_at DESC')
      .all(user.userId)
      .map(r => parseJson(r.data_json, null))
      .filter(Boolean)
  }

  function upsertTemplate(user, tpl) {
    if (!tpl || typeof tpl !== 'object') throw new ChatError('无效的角色模板。')
    const id = cleanStr(tpl.id, 64) || randomUUID()
    const clean = {
      id,
      name: cleanStr(tpl.name, 30),
      subtitle: cleanStr(tpl.subtitle, 48),
      appearance: cleanStr(tpl.appearance, 200),
      persona: cleanStr(tpl.persona, 2400),
      greeting: cleanStr(tpl.greeting, 1000),
      tags: Array.isArray(tpl.tags) && tpl.tags.length ? tpl.tags.slice(0, 4).map(t => cleanStr(t, 20)) : ['日常陪伴'],
      image: cleanStr(tpl.image, 600000),
      position: cleanStr(tpl.position, 32, '50% 30%'),
      voiceSamples: Array.isArray(tpl.voiceSamples) ? tpl.voiceSamples.map(v => cleanStr(v, 140)).filter(Boolean).slice(0, 4) : [],
    }
    if (!clean.name || !clean.persona) throw new ChatError('角色模板需要名称与设定。')
    const serialized = JSON.stringify(clean)
    assertTextQuota(user, serialized.length)
    db.prepare(`
      INSERT INTO custom_templates (id, user_id, data_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id, user_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
    `).run(id, user.userId, serialized, now())
    return clean
  }

  function deleteTemplate(user, templateId) {
    db.prepare('DELETE FROM custom_templates WHERE id = ? AND user_id = ?').run(templateId, user.userId)
    return { ok: true }
  }

  function mapCharacterRow(r) {
    return {
      id: r.id,
      worldId: r.world_id,
      kind: r.kind === 'npc' ? 'npc' : 'main',
      templateId: r.template_id || '',
      name: r.name,
      subtitle: r.subtitle,
      image: r.avatar || '/portraits/mio.webp',
      position: r.position || '50% 30%',
      appearance: r.appearance,
      persona: r.persona,
      greeting: r.greeting,
      voiceSamples: parseJson(r.voice_samples_json, []),
      activity: r.activity || '',
      config: normalizeCharConfig(parseJson(r.config_json, {})),
      archived: Boolean(r.archived),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }
  }

  function mapRelationRow(r) {
    return {
      id: r.id,
      worldId: r.world_id,
      fromId: r.from_id,
      toId: r.to_id,
      label: r.label,
      attitude: r.attitude,
      affinity: r.affinity,
      notes: r.notes,
      locked: Boolean(r.locked),
      updatedAt: r.updated_at,
    }
  }

  function mapSceneRow(r) {
    return {
      id: r.id,
      worldId: r.world_id,
      kind: r.kind === 'fixed' ? 'fixed' : 'dynamic',
      title: r.title,
      location: r.location,
      description: r.description,
      presentIds: parseJson(r.present_ids_json, []),
      settings: normalizeSceneConfig(parseJson(r.settings_json, {})),
      wallpaperId: r.wallpaper_id || '',
      summary: r.summary || '',
      summaryThrough: r.summary_through || 0,
      summaryKnowers: parseJson(r.summary_knowers_json, ['*']),
      tempDirection: r.temp_direction || '',
      lastUndoableTurnId: r.last_undoable_turn_id || '',
      legacyBranch: r.legacy_branch || '',
      revision: r.revision,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }
  }

  function mapMessageRow(r) {
    const msg = {
      id: r.id,
      sceneId: r.scene_id,
      channel: r.channel,
      seq: r.seq,
      turnId: r.turn_id || '',
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }
    if (r.author_id) msg.author = r.author_id
    if (r.speaker) msg.speaker = r.speaker
    const vis = parseJson(r.visible_to_json, [])
    if (vis.length) msg.visibleTo = vis
    const wt = parseJson(r.world_time_json, null)
    if (wt && Object.keys(wt).length) msg.worldTime = wt
    const versions = parseJson(r.versions_json, [])
    if (versions.length) msg.versions = versions
    const meta = parseJson(r.meta_json, null)
    if (meta && typeof meta === 'object') {
      if (meta.target) msg.target = meta.target
      if (meta.speechMode) msg.speechMode = meta.speechMode
      if (Array.isArray(meta.attachments) && meta.attachments.length) msg.attachments = meta.attachments
    }
    const sd = parseJson(r.state_delta_json, null)
    if (sd && typeof sd === 'object') {
      msg.hasStateDelta = true
      if (sd.appliedDelta?.timeDeltaMin || sd.appliedDelta?.setTime) {
        msg.hasTimeDelta = true
      } else if (sd.beforeClock && wt && (
        sd.beforeClock.year !== wt.year || sd.beforeClock.month !== wt.month
        || sd.beforeClock.day !== wt.day || sd.beforeClock.hour !== wt.hour || sd.beforeClock.minute !== wt.minute
      )) {
        msg.hasTimeDelta = true
      }
    }
    if (r.interrupted) msg.interrupted = true
    if (r.opening) msg.opening = true
    return msg
  }

  function mapMemoryRow(r) {
    return {
      id: r.id,
      worldId: r.world_id,
      scope: r.scope,
      origin: r.origin,
      knowers: parseJson(r.knowers_json, ['*']),
      beliefs: parseJson(r.beliefs_json, {}),
      content: r.content,
      sourceSceneId: r.source_scene_id || '',
      sourceSeq: r.source_seq || 0,
      worldTime: parseJson(r.world_time_json, null),
      locked: Boolean(r.locked),
      status: r.status || 'active',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }
  }

  function requireWorldRow(user, worldId) {
    const row = db.prepare('SELECT * FROM worlds WHERE id = ? AND user_id = ?').get(worldId, user.userId)
    if (!row) throw new ChatError('未找到该世界或无权访问。', 404)
    return row
  }

  function bumpWorld(worldId, userId, ts = now()) {
    db.prepare('UPDATE worlds SET revision = revision + 1, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(ts, worldId, userId)
  }

  function getWorld(user, worldId) {
    const w = requireWorldRow(user, worldId)
    const characters = db.prepare('SELECT * FROM world_characters WHERE world_id = ? AND user_id = ? AND archived = 0 ORDER BY kind ASC, created_at ASC')
      .all(worldId, user.userId).map(mapCharacterRow)
    const relations = db.prepare('SELECT * FROM world_relations WHERE world_id = ? AND user_id = ? ORDER BY updated_at DESC')
      .all(worldId, user.userId).map(mapRelationRow)
    const scenes = db.prepare('SELECT * FROM scenes WHERE world_id = ? AND user_id = ? ORDER BY created_at ASC')
      .all(worldId, user.userId).map(mapSceneRow)
    const memories = db.prepare("SELECT * FROM world_memories WHERE world_id = ? AND user_id = ? AND status != 'retracted' ORDER BY locked DESC, updated_at DESC")
      .all(worldId, user.userId).map(mapMemoryRow)
    const allMessages = db.prepare('SELECT * FROM messages WHERE world_id = ? AND user_id = ? ORDER BY seq ASC')
      .all(worldId, user.userId).map(mapMessageRow)

    const messagesByScene = {}
    const directorMessages = []
    for (const scene of scenes) messagesByScene[scene.id] = []
    for (const msg of allMessages) {
      if (msg.channel === 'director') directorMessages.push(msg)
      else {
        if (!messagesByScene[msg.sceneId]) messagesByScene[msg.sceneId] = []
        messagesByScene[msg.sceneId].push(msg)
      }
    }

    const clock = normalizeClock(parseJson(w.clock_json, defaultClock()))
    return {
      id: w.id,
      name: w.name,
      genre: w.genre,
      premise: w.premise,
      rules: w.rules,
      playerProfile: parseJson(w.player_profile_json, {}),
      clock: { ...clock, label: formatClock(clock) },
      settings: parseJson(w.settings_json, {}),
      activeSceneId: w.active_scene_id || scenes[0]?.id || '',
      directorNotes: w.director_notes || '',
      legacySourceId: w.legacy_source_id || '',
      revision: w.revision,
      createdAt: w.created_at,
      updatedAt: w.updated_at,
      characters,
      relations,
      scenes,
      memories,
      messagesByScene,
      directorMessages,
    }
  }

  function listWorldSummaries(user) {
    const rows = db.prepare('SELECT * FROM worlds WHERE user_id = ? ORDER BY updated_at DESC').all(user.userId)
    const charStmt = db.prepare('SELECT id, name, avatar, position, kind, template_id FROM world_characters WHERE world_id = ? AND user_id = ? AND archived = 0 ORDER BY kind ASC, created_at ASC')
    const sceneStmt = db.prepare('SELECT id, title, present_ids_json, legacy_branch FROM scenes WHERE world_id = ? AND user_id = ? ORDER BY updated_at DESC')
    const lastMsgStmt = db.prepare("SELECT content, speaker, created_at FROM messages WHERE world_id = ? AND user_id = ? AND channel = 'main' ORDER BY created_at DESC, seq DESC LIMIT 1")
    const countMsgStmt = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE world_id = ? AND user_id = ? AND channel = 'main'")

    return rows.map(w => {
      const chars = charStmt.all(w.id, user.userId)
      const scenes = sceneStmt.all(w.id, user.userId)
      const last = lastMsgStmt.get(w.id, user.userId)
      const msgCount = countMsgStmt.get(w.id, user.userId)?.n || 0
      const clock = normalizeClock(parseJson(w.clock_json, defaultClock()))
      return {
        id: w.id,
        name: w.name,
        genre: w.genre,
        premise: w.premise.slice(0, 140),
        clock: { ...clock, label: formatClock(clock) },
        activeSceneId: w.active_scene_id || scenes[0]?.id || '',
        characterCount: chars.length,
        sceneCount: scenes.length,
        messageCount: Number(msgCount),
        castPreview: chars.slice(0, 4).map(c => ({
          id: c.id, name: c.name, image: c.avatar || '/portraits/mio.webp', position: c.position, kind: c.kind, templateId: c.template_id,
        })),
        lastMessage: last ? { content: last.content, speaker: last.speaker, createdAt: last.created_at } : null,
        legacyBranch: scenes[0]?.legacy_branch || '',
        legacySourceId: w.legacy_source_id || '',
        revision: w.revision,
        createdAt: w.created_at,
        updatedAt: w.updated_at,
      }
    })
  }

  function insertCharacterInternal(worldId, userId, c, ts) {
    const id = cleanStr(c.id, 64) || randomUUID()
    const name = cleanStr(c.name, 30)
    if (!name) throw new ChatError('人物名称不能为空。')
    db.prepare(`
      INSERT INTO world_characters
        (id, world_id, user_id, kind, template_id, name, subtitle, avatar, position, appearance, persona, greeting, voice_samples_json, activity, config_json, archived, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(id, world_id) DO UPDATE SET
        kind = excluded.kind,
        name = excluded.name,
        subtitle = excluded.subtitle,
        avatar = excluded.avatar,
        position = excluded.position,
        appearance = excluded.appearance,
        persona = excluded.persona,
        greeting = excluded.greeting,
        voice_samples_json = excluded.voice_samples_json,
        activity = excluded.activity,
        config_json = excluded.config_json,
        archived = 0,
        updated_at = excluded.updated_at
    `).run(
      id, worldId, userId,
      c.kind === 'npc' ? 'npc' : 'main',
      cleanStr(c.templateId, 64),
      name,
      cleanStr(c.subtitle, 48),
      cleanStr(c.image || c.avatar, 600000, '/portraits/mio.webp'),
      cleanStr(c.position, 32, '50% 30%'),
      cleanStr(c.appearance, 200),
      cleanStr(c.persona, 2400) || `${name}，世界中的居民。`,
      cleanStr(c.greeting, 1000),
      JSON.stringify(Array.isArray(c.voiceSamples) ? c.voiceSamples.map(v => cleanStr(v, 140)).filter(Boolean).slice(0, 4) : []),
      cleanStr(c.activity, 140),
      JSON.stringify(normalizeCharConfig(c.config)),
      ts, ts,
    )
    return id
  }

  function createWorld(user, input = {}) {
    assertTextQuota(user, JSON.stringify(input).length)
    return tx(() => {
      const ts = now()
      const worldId = cleanStr(input.id, 64) || randomUUID()
      const name = cleanStr(input.name, 60) || '未命名世界'
      const genre = cleanStr(input.genre, 24) || '自由世界'
      const premise = cleanStr(input.premise, 3000)
      const rules = cleanStr(input.rules, 2000)
      const playerProfile = input.playerProfile && typeof input.playerProfile === 'object' ? input.playerProfile : {}
      const clock = normalizeClock(input.clock || defaultClock())
      const settings = input.settings && typeof input.settings === 'object' ? input.settings : {}
      const legacySourceId = cleanStr(input.legacySourceId, 80)

      db.prepare(`
        INSERT INTO worlds
          (id, user_id, name, genre, premise, rules, player_profile_json, clock_json, settings_json, active_scene_id, director_notes, legacy_source_id, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 1, ?, ?)
      `).run(
        worldId, user.userId, name, genre, premise, rules,
        JSON.stringify(playerProfile), JSON.stringify(clock), JSON.stringify(settings),
        cleanStr(input.directorNotes, 800), legacySourceId, ts, ts,
      )

      const nameToId = new Map()
      const charIds = []
      for (const ch of (Array.isArray(input.characters) ? input.characters : [])) {
        const cid = insertCharacterInternal(worldId, user.userId, ch, ts)
        charIds.push(cid)
        const trimmed = ch.name.trim()
        nameToId.set(trimmed, cid)
        const baseName = trimmed.split(/[（(]/)[0].trim()
        if (baseName && !nameToId.has(baseName)) nameToId.set(baseName, cid)
        if (ch.templateId) nameToId.set(ch.templateId, cid)
      }

      const resolveParty = ref => {
        const key = String(ref || '').trim()
        if (!key) return ''
        if (/^(?:玩家|我|用户|player|user)$/i.test(key)) return 'player'
        return nameToId.get(key) || (charIds.includes(key) ? key : '')
      }

      for (const rel of (Array.isArray(input.relations) ? input.relations : [])) {
        const fromId = resolveParty(rel.fromId || rel.from)
        const toId = resolveParty(rel.toId || rel.to)
        if (!fromId || !toId || fromId === toId) continue
        db.prepare(`
          INSERT INTO world_relations (id, world_id, user_id, from_id, to_id, label, attitude, affinity, notes, locked, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          cleanStr(rel.id, 64) || randomUUID(), worldId, user.userId,
          fromId, toId, cleanStr(rel.label, 30), cleanStr(rel.attitude || rel.state, 200),
          Math.max(0, Math.min(100, Math.round(Number(rel.affinity ?? 50) || 50))),
          cleanStr(rel.notes, 240), rel.locked ? 1 : 0, ts,
        )
      }

      for (const mem of (Array.isArray(input.memories) ? input.memories : [])) {
        const content = cleanStr(mem.content, 300)
        if (!content) continue
        const rawKnowers = Array.isArray(mem.knowers) ? mem.knowers : ['*']
        const knowers = rawKnowers.includes('*')
          ? ['*']
          : [...new Set(rawKnowers.map(k => resolveParty(k)).filter(k => k && k !== 'player'))]
        const beliefs = {}
        if (mem.beliefs && typeof mem.beliefs === 'object') {
          for (const [k, v] of Object.entries(mem.beliefs)) {
            const resolved = resolveParty(k)
            if (resolved && resolved !== 'player' && cleanStr(v, 180)) beliefs[resolved] = cleanStr(v, 180)
          }
        }
        db.prepare(`
          INSERT INTO world_memories
            (id, world_id, user_id, scope, origin, knowers_json, beliefs_json, content, source_scene_id, source_seq, source_turn_id, world_time_json, locked, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'active', ?, ?)
        `).run(
          cleanStr(mem.id, 64) || randomUUID(), worldId, user.userId,
          cleanStr(mem.scope, 24, 'event'),
          cleanStr(mem.origin, 16, 'initial'),
          JSON.stringify(knowers),
          JSON.stringify(beliefs),
          content,
          cleanStr(mem.sourceSceneId, 64),
          Math.max(0, Math.floor(Number(mem.sourceSeq) || 0)),
          JSON.stringify(clock), mem.locked ? 1 : 0, ts, ts,
        )
      }

      const rawScenes = Array.isArray(input.scenes) && input.scenes.length
        ? input.scenes
        : [{
            title: charIds.length > 1 ? name : (input.characters?.[0]?.name || '主场景'),
            location: cleanStr(input.defaultLocation, 60) || '',
            description: cleanStr(input.defaultScene, 600) || '',
            kind: 'dynamic',
            presentIds: charIds,
            settings: { soloMode: charIds.length === 1 && !input.allowGroup },
            messages: input.initialMessages || [],
          }]

      let firstSceneId = ''
      for (const s of rawScenes) {
        const sceneId = cleanStr(s.id, 64) || randomUUID()
        if (!firstSceneId) firstSceneId = sceneId
        const presentIds = Array.isArray(s.presentIds)
          ? s.presentIds.filter(id => charIds.includes(id))
          : Array.isArray(s.present)
            ? [...new Set(s.present.map(p => resolveParty(p)).filter(id => id && id !== 'player'))]
            : charIds
        const effectivePresent = presentIds.length ? presentIds : charIds.slice(0, 1)
        const hasExplicitSummaryKnowers = Array.isArray(s.summaryKnowers)
        const summaryKnowers = !hasExplicitSummaryKnowers
          ? ['*']
          : s.summaryKnowers.includes('*')
            ? ['*']
            : [...new Set(s.summaryKnowers.map(k => resolveParty(k)).filter(k => k && k !== 'player'))]
        db.prepare(`
          INSERT INTO scenes
            (id, world_id, user_id, kind, title, location, description, present_ids_json, settings_json, wallpaper_id, summary, summary_through, summary_knowers_json, temp_direction, last_undoable_turn_id, legacy_branch, revision, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 1, ?, ?)
        `).run(
          sceneId, worldId, user.userId,
          s.kind === 'fixed' ? 'fixed' : 'dynamic',
          cleanStr(s.title, 40) || '当前场景',
          cleanStr(s.location, 60),
          cleanStr(s.description, 600),
          JSON.stringify(effectivePresent),
          JSON.stringify(normalizeSceneConfig(s.settings)),
          cleanStr(s.wallpaperId, 64),
          cleanStr(s.summary, 1600),
          Math.max(0, Math.floor(Number(s.summaryThrough) || 0)),
          JSON.stringify(summaryKnowers),
          cleanStr(s.tempDirection, 400),
          cleanStr(s.legacyBranch, 60),
          ts, ts,
        )

        const seedMsgs = Array.isArray(s.messages) ? s.messages : []
        let seq = 1
        for (const m of seedMsgs) {
          const content = cleanStr(m.content, 10000)
          if (!content) continue
          const authorId = m.author ? (nameToId.get(m.author) || m.author) : ''
          const visibleTo = Array.isArray(m.visibleTo) && m.visibleTo.length ? m.visibleTo : effectivePresent
          db.prepare(`
            INSERT INTO messages
              (id, world_id, scene_id, user_id, channel, seq, turn_id, role, author_id, speaker, content, visible_to_json, world_time_json, versions_json, state_delta_json, interrupted, opening, created_at)
            VALUES (?, ?, ?, ?, 'main', ?, '', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
          `).run(
            cleanStr(m.id, 64) || randomUUID(), worldId, sceneId, user.userId, seq++,
            m.role === 'user' ? 'user' : 'assistant',
            authorId, cleanStr(m.speaker, 40), content,
            JSON.stringify(visibleTo), JSON.stringify(m.worldTime || clock),
            JSON.stringify(Array.isArray(m.versions) ? m.versions.slice(-5) : []),
            m.interrupted ? 1 : 0, m.opening ? 1 : 0,
            Number(m.createdAt) || ts,
          )
        }
      }

      db.prepare('UPDATE worlds SET active_scene_id = ? WHERE id = ? AND user_id = ?').run(firstSceneId, worldId, user.userId)
      return getWorld(user, worldId)
    })
  }

  function importWorldPack(user, rawPack) {
    const pack = parseWorldPack(rawPack)
    const matchesPresent = (c, list) => {
      const base = c.name.split(/[（(]/)[0].trim()
      return list.includes(c.name) || (base && list.includes(base))
    }
    const scenes = pack.scenes.map((s, idx) => {
      if (idx === 0 && !s.messages?.length) {
        const presentNames = s.present.length ? s.present : pack.characters.slice(0, 1).map(c => c.name)
        const openingMsgs = pack.characters
          .filter(c => matchesPresent(c, presentNames) && c.greeting)
          .map(c => ({ role: 'assistant', author: c.name, speaker: c.name, content: c.greeting, opening: true }))
        return { ...s, messages: openingMsgs }
      }
      return s
    })
    return createWorld(user, {
      ...pack.world,
      characters: pack.characters,
      relations: pack.relations,
      memories: pack.memories,
      scenes: scenes.length ? scenes : undefined,
      initialMessages: !scenes.length && pack.characters[0]?.greeting
        ? [{ role: 'assistant', author: pack.characters[0].name, speaker: pack.characters[0].name, content: pack.characters[0].greeting, opening: true }]
        : [],
    })
  }

  function deleteWorld(user, worldId) {
    const artFiles = db.prepare('SELECT file_name FROM art_assets WHERE user_id = ? AND world_id = ?').all(user.userId, worldId)
    tx(() => {
      requireWorldRow(user, worldId)
      db.prepare('DELETE FROM art_assets WHERE user_id = ? AND world_id = ?').run(user.userId, worldId)
      db.prepare('DELETE FROM worlds WHERE id = ? AND user_id = ?').run(worldId, user.userId)
    })
    for (const row of artFiles) {
      try { unlinkSync(join(artRoot, row.file_name)) } catch { /* ignore */ }
    }
    return { ok: true }
  }

  function resolveCharRef(worldId, userId, ref) {
    const key = String(ref || '').trim()
    if (!key) return ''
    if (/^(?:玩家|我|用户|player|user)$/i.test(key)) return 'player'
    const byId = db.prepare('SELECT id FROM world_characters WHERE world_id = ? AND user_id = ? AND id = ?').get(worldId, userId, key)
    if (byId) return byId.id
    const byName = db.prepare('SELECT id FROM world_characters WHERE world_id = ? AND user_id = ? AND name = ? AND archived = 0').get(worldId, userId, key)
    return byName?.id || ''
  }

  /**
   * Shared transactional mutation engine used by BOTH Player manual CRUD UI
   * AND the per-world God Management Agent.
   */
  function applyWorldOps(user, worldId, ops = [], { expectedRevision } = {}) {
    if (!Array.isArray(ops) || !ops.length) throw new ChatError('没有可执行的修改操作。')
    assertTextQuota(user, JSON.stringify(ops).length)

    return tx(() => {
      const w = requireWorldRow(user, worldId)
      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== w.revision) {
        throw new ChatError('当前世界已在另一台设备更新，请刷新同步后再操作。', 409)
      }
      const ts = now()
      const applied = []
      let timelineMutated = false
      const isPureSceneNav = ops.length === 1
        && ops[0]?.op === 'update_world'
        && (() => {
          const d = ops[0].data && typeof ops[0].data === 'object' ? ops[0].data : ops[0]
          const keys = Object.keys(d).filter(k => k !== 'op' && k !== 'summary' && d[k] !== undefined)
          return keys.length === 1 && keys[0] === 'activeSceneId'
        })()
      const TIMELINE_OPS = new Set([
        'set_clock', 'advance_clock', 'upsert_character', 'promote_npc',
        'delete_character', 'move_characters', 'delete_scene', 'reset_world_story',
      ])

      for (const rawOp of ops) {
        if (!rawOp || typeof rawOp !== 'object') continue
        const op = String(rawOp.op || '').trim()
        const data = rawOp.data && typeof rawOp.data === 'object' ? rawOp.data : rawOp
        if (TIMELINE_OPS.has(op)) timelineMutated = true

        if (op === 'update_world') {
          const cur = db.prepare('SELECT * FROM worlds WHERE id = ? AND user_id = ?').get(worldId, user.userId)
          const curProfile = parseJson(cur.player_profile_json, {})
          const nextProfile = data.playerProfile ? { ...curProfile, ...data.playerProfile } : curProfile
          const curSettings = parseJson(cur.settings_json, {})
          const nextSettings = data.settings ? { ...curSettings, ...data.settings } : curSettings
          db.prepare(`
            UPDATE worlds
            SET name = ?, genre = ?, premise = ?, rules = ?, player_profile_json = ?, settings_json = ?, active_scene_id = ?, director_notes = ?
            WHERE id = ? AND user_id = ?
          `).run(
            data.name !== undefined ? cleanStr(data.name, 60) || cur.name : cur.name,
            data.genre !== undefined ? cleanStr(data.genre, 24) || cur.genre : cur.genre,
            data.premise !== undefined ? cleanStr(data.premise, 3000) : cur.premise,
            data.rules !== undefined ? cleanStr(data.rules, 2000) : cur.rules,
            JSON.stringify(nextProfile),
            JSON.stringify(nextSettings),
            data.activeSceneId !== undefined ? cleanStr(data.activeSceneId, 64) : cur.active_scene_id,
            data.directorNotes !== undefined ? cleanStr(data.directorNotes, 800) : cur.director_notes,
            worldId, user.userId,
          )
          applied.push(rawOp.summary || '更新世界资料')
        } else if (op === 'set_clock' || op === 'advance_clock') {
          const cur = db.prepare('SELECT clock_json FROM worlds WHERE id = ? AND user_id = ?').get(worldId, user.userId)
          const curClock = normalizeClock(parseJson(cur.clock_json, defaultClock()))
          const { clock: nextClock, recognized } = resolveClockUpdate(curClock, op, data, rawOp.summary)
          if (!recognized) {
            throw new ChatError('未能识别目标时间格式，请重新指定具体时间或推进时长。', 400)
          }
          db.prepare('UPDATE worlds SET clock_json = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(nextClock), worldId, user.userId)
          applied.push(`世界时间调整为 ${formatClock(nextClock)}`)
        } else if (op === 'upsert_character') {
          const existingId = data.id ? resolveCharRef(worldId, user.userId, data.id)
            : data.name ? resolveCharRef(worldId, user.userId, data.name) : ''
          const existingRow = existingId
            ? db.prepare('SELECT * FROM world_characters WHERE id = ? AND world_id = ? AND user_id = ?').get(existingId, worldId, user.userId)
            : null
          const base = existingRow ? mapCharacterRow(existingRow) : {}
          const merged = {
            ...base,
            ...data,
            id: existingId || cleanStr(data.id, 64) || randomUUID(),
            config: { ...(base.config || {}), ...(data.config || {}) },
          }
          const cid = insertCharacterInternal(worldId, user.userId, merged, ts)
          if (data.addToSceneId) {
            const sc = db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(data.addToSceneId, worldId, user.userId)
            if (sc) {
              const list = [...new Set([...parseJson(sc.present_ids_json, []), cid])]
              db.prepare('UPDATE scenes SET present_ids_json = ?, updated_at = ? WHERE id = ? AND world_id = ?').run(JSON.stringify(list), ts, data.addToSceneId, worldId)
            }
          }
          applied.push(rawOp.summary || `${existingRow ? '更新' : '新增'}人物「${merged.name}」`)
        } else if (op === 'set_character_image') {
          const cid = resolveCharRef(worldId, user.userId, data.id || data.characterId || data.name)
          if (!cid || cid === 'player') throw new ChatError('未找到要更换立绘的人物。', 404)
          const imgUrl = cleanStr(data.image || data.avatar, 600000)
          if (!imgUrl || !/^(?:\/api\/art\/[a-zA-Z0-9_-]+\/image|\/portraits\/[a-zA-Z0-9_.-]+|data:image\/(?:png|jpeg|webp);base64,)/.test(imgUrl)) {
            throw new ChatError('无效的人物立绘地址。', 400)
          }
          const pos = data.position ? cleanStr(data.position, 32) : null
          if (pos) {
            db.prepare('UPDATE world_characters SET avatar = ?, position = ?, updated_at = ? WHERE id = ? AND world_id = ? AND user_id = ?')
              .run(imgUrl, pos, ts, cid, worldId, user.userId)
          } else {
            db.prepare('UPDATE world_characters SET avatar = ?, updated_at = ? WHERE id = ? AND world_id = ? AND user_id = ?')
              .run(imgUrl, ts, cid, worldId, user.userId)
          }
          applied.push(rawOp.summary || '更新人物立绘')
        } else if (op === 'set_scene_wallpaper') {
          const sid = cleanStr(data.sceneId || data.id, 64) || w.active_scene_id
          const cur = db.prepare('SELECT id FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sid, worldId, user.userId)
          if (!cur) throw new ChatError('未找到目标场景。', 404)
          const wid = cleanStr(data.wallpaperId || data.artId, 64)
          if (wid) {
            const artRow = db.prepare('SELECT id FROM art_assets WHERE id = ? AND user_id = ?').get(wid, user.userId)
            if (!artRow) throw new ChatError('未找到要绑定的背景图片。', 404)
          }
          db.prepare('UPDATE scenes SET wallpaper_id = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND world_id = ? AND user_id = ?')
            .run(wid, ts, sid, worldId, user.userId)
          applied.push(rawOp.summary || (wid ? '更新场景背景图' : '清除场景背景图'))
        } else if (op === 'promote_npc') {
          const cid = resolveCharRef(worldId, user.userId, data.id || data.characterId || data.name)
          if (!cid || cid === 'player') throw new ChatError('未找到要升格的 NPC。', 404)
          db.prepare("UPDATE world_characters SET kind = 'main', updated_at = ? WHERE id = ? AND world_id = ? AND user_id = ?").run(ts, cid, worldId, user.userId)
          applied.push(rawOp.summary || '将 NPC 升格为主要角色')
        } else if (op === 'delete_character') {
          const cid = resolveCharRef(worldId, user.userId, data.id || data.characterId || data.name)
          if (!cid || cid === 'player') throw new ChatError('未找到要删除的人物。', 404)
          db.prepare('DELETE FROM world_characters WHERE id = ? AND world_id = ? AND user_id = ?').run(cid, worldId, user.userId)
          db.prepare('DELETE FROM world_relations WHERE world_id = ? AND user_id = ? AND (from_id = ? OR to_id = ?)').run(worldId, user.userId, cid, cid)
          const scenes = db.prepare('SELECT id, present_ids_json FROM scenes WHERE world_id = ? AND user_id = ?').all(worldId, user.userId)
          for (const sc of scenes) {
            const nextList = parseJson(sc.present_ids_json, []).filter(x => x !== cid)
            db.prepare('UPDATE scenes SET present_ids_json = ?, updated_at = ? WHERE id = ? AND world_id = ?').run(JSON.stringify(nextList), ts, sc.id, worldId)
          }
          applied.push(rawOp.summary || '移除人物')
        } else if (op === 'upsert_relation') {
          const fromId = resolveCharRef(worldId, user.userId, data.fromId || data.from)
          const toId = resolveCharRef(worldId, user.userId, data.toId || data.to)
          const respectLock = Boolean(data.respectLock || ['compressed', 'auto'].includes(data.source || rawOp.source))
          if (!fromId || !toId || fromId === toId) {
            if (respectLock) continue
            throw new ChatError('请指定有效的人物关系双方。')
          }
          const existing = data.id
            ? db.prepare('SELECT * FROM world_relations WHERE id = ? AND world_id = ? AND user_id = ?').get(data.id, worldId, user.userId)
            : db.prepare('SELECT * FROM world_relations WHERE world_id = ? AND user_id = ? AND from_id = ? AND to_id = ?').get(worldId, user.userId, fromId, toId)
          if (respectLock) {
            const lockedMatch = (existing && existing.locked)
              ? existing
              : db.prepare('SELECT id FROM world_relations WHERE world_id = ? AND user_id = ? AND locked = 1 AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)) LIMIT 1')
                  .get(worldId, user.userId, fromId, toId, toId, fromId)
            if (lockedMatch) {
              continue
            }
          }
          const rid = existing?.id || cleanStr(data.id, 64) || randomUUID()
          db.prepare(`
            INSERT INTO world_relations (id, world_id, user_id, from_id, to_id, label, attitude, affinity, notes, locked, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id, world_id) DO UPDATE SET
              label = excluded.label, attitude = excluded.attitude, affinity = excluded.affinity,
              notes = excluded.notes, locked = excluded.locked, updated_at = excluded.updated_at
          `).run(
            rid, worldId, user.userId, fromId, toId,
            data.label !== undefined ? cleanStr(data.label, 30) : (existing?.label || ''),
            data.attitude !== undefined || data.state !== undefined ? cleanStr(data.attitude ?? data.state, 200) : (existing?.attitude || ''),
            data.affinity !== undefined ? Math.max(0, Math.min(100, Math.round(Number(data.affinity) || 50))) : (existing?.affinity ?? 50),
            data.notes !== undefined ? cleanStr(data.notes, 240) : (existing?.notes || ''),
            data.locked !== undefined ? (data.locked ? 1 : 0) : (existing?.locked ?? 0),
            ts,
          )
          applied.push(rawOp.summary || '更新人物关系')
        } else if (op === 'delete_relation') {
          db.prepare('DELETE FROM world_relations WHERE id = ? AND world_id = ? AND user_id = ?').run(cleanStr(data.id, 64), worldId, user.userId)
          applied.push(rawOp.summary || '删除人物关系')
        } else if (op === 'upsert_memory') {
          const content = cleanStr(data.content, 300)
          if (!content) throw new ChatError('记忆内容不能为空。')
          const mid = cleanStr(data.id, 64) || randomUUID()
          const rawKnowers = Array.isArray(data.knowers) ? data.knowers : ['*']
          const knowers = rawKnowers.includes('*')
            ? ['*']
            : [...new Set(rawKnowers.map(k => resolveCharRef(worldId, user.userId, k)).filter(k => k && k !== 'player'))]
          const beliefs = {}
          if (data.beliefs && typeof data.beliefs === 'object') {
            for (const [k, v] of Object.entries(data.beliefs)) {
              const cid = resolveCharRef(worldId, user.userId, k)
              if (cid && cid !== 'player' && cleanStr(v, 180)) beliefs[cid] = cleanStr(v, 180)
            }
          }
          const curClock = parseJson(db.prepare('SELECT clock_json FROM worlds WHERE id = ?').get(worldId).clock_json, defaultClock())
          db.prepare(`
            INSERT INTO world_memories
              (id, world_id, user_id, scope, origin, knowers_json, beliefs_json, content, source_scene_id, source_seq, source_turn_id, world_time_json, locked, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
            ON CONFLICT(id, world_id) DO UPDATE SET
              scope = excluded.scope, knowers_json = excluded.knowers_json, beliefs_json = excluded.beliefs_json,
              content = excluded.content, locked = excluded.locked, status = excluded.status, updated_at = excluded.updated_at
          `).run(
            mid, worldId, user.userId,
            ['world_fact', 'event', 'character_belief', 'promise', 'user_pref', 'secret'].includes(data.scope) ? data.scope : 'event',
            ['initial', 'manual', 'compressed', 'director'].includes(data.origin) ? data.origin : 'manual',
            JSON.stringify(knowers),
            JSON.stringify(beliefs),
            content,
            cleanStr(data.sourceSceneId, 64),
            Math.max(0, Math.floor(Number(data.sourceSeq) || 0)),
            JSON.stringify(curClock),
            data.locked ? 1 : 0,
            ['active', 'resolved', 'retracted'].includes(data.status) ? data.status : 'active',
            ts, ts,
          )
          applied.push(rawOp.summary || '写入世界记忆')
        } else if (op === 'delete_memory') {
          db.prepare('DELETE FROM world_memories WHERE id = ? AND world_id = ? AND user_id = ?').run(cleanStr(data.id, 64), worldId, user.userId)
          applied.push(rawOp.summary || '删除记忆条目')
        } else if (op === 'create_scene') {
          const sid = cleanStr(data.id, 64) || randomUUID()
          const title = cleanStr(data.title, 40) || '新场景'
          const rawPresent = Array.isArray(data.presentIds) ? data.presentIds : Array.isArray(data.present) ? data.present : []
          const presentIds = [...new Set(rawPresent.map(p => resolveCharRef(worldId, user.userId, p)).filter(id => id && id !== 'player'))]
          db.prepare(`
            INSERT INTO scenes
              (id, world_id, user_id, kind, title, location, description, present_ids_json, settings_json, wallpaper_id, summary, summary_through, temp_direction, last_undoable_turn_id, legacy_branch, revision, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 0, '', '', '', 1, ?, ?)
          `).run(
            sid, worldId, user.userId,
            data.kind === 'dynamic' ? 'dynamic' : 'fixed',
            title, cleanStr(data.location, 60) || title, cleanStr(data.description, 600),
            JSON.stringify(presentIds), JSON.stringify(normalizeSceneConfig(data.settings)),
            ts, ts,
          )
          if (data.activate !== false) {
            db.prepare('UPDATE worlds SET active_scene_id = ? WHERE id = ? AND user_id = ?').run(sid, worldId, user.userId)
          }
          applied.push(rawOp.summary || `创建场景「${title}」`)
        } else if (op === 'update_scene') {
          const sid = cleanStr(data.sceneId || data.id, 64) || w.active_scene_id
          const cur = db.prepare('SELECT * FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sid, worldId, user.userId)
          if (!cur) throw new ChatError('未找到目标场景。', 404)
          const curSettings = normalizeSceneConfig(parseJson(cur.settings_json, {}))
          const nextSettings = data.settings ? normalizeSceneConfig({ ...curSettings, ...data.settings }) : curSettings
          const nextPresent = Array.isArray(data.presentIds)
            ? [...new Set(data.presentIds.map(p => resolveCharRef(worldId, user.userId, p)).filter(id => id && id !== 'player'))]
            : parseJson(cur.present_ids_json, [])
          if (Array.isArray(data.presentIds)) timelineMutated = true
          const nextSummaryKnowers = Array.isArray(data.summaryKnowers)
            ? (data.summaryKnowers.includes('*')
                ? ['*']
                : [...new Set(data.summaryKnowers.map(k => resolveCharRef(worldId, user.userId, k)).filter(id => id && id !== 'player'))])
            : parseJson(cur.summary_knowers_json, ['*'])
          const nextThrough = data.summaryThrough !== undefined
            ? Math.max(0, Math.floor(Number(data.summaryThrough) || 0))
            : cur.summary_through
          if (data.summaryThrough !== undefined && cur.last_undoable_turn_id) {
            const firstUndoSeq = db.prepare("SELECT MIN(seq) AS s FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND turn_id = ?")
              .get(worldId, sid, user.userId, cur.last_undoable_turn_id)?.s
            if (firstUndoSeq) {
              const safeCount = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND seq < ?")
                .get(worldId, sid, user.userId, firstUndoSeq)?.n || 0
              if (nextThrough > safeCount) {
                throw new ChatError('最新一轮对话仍可撤回，不能纳入记忆压缩，请先跳过最新一轮。', 400)
              }
            }
          }
          db.prepare(`
            UPDATE scenes
            SET title = ?, location = ?, description = ?, present_ids_json = ?, settings_json = ?, wallpaper_id = ?, summary = ?, summary_through = ?, summary_knowers_json = ?, temp_direction = ?, revision = revision + 1, updated_at = ?
            WHERE id = ? AND world_id = ? AND user_id = ?
          `).run(
            data.title !== undefined ? cleanStr(data.title, 40) || cur.title : cur.title,
            data.location !== undefined ? cleanStr(data.location, 60) : cur.location,
            data.description !== undefined ? cleanStr(data.description, 600) : cur.description,
            JSON.stringify(nextPresent),
            JSON.stringify(nextSettings),
            data.wallpaperId !== undefined ? cleanStr(data.wallpaperId, 64) : cur.wallpaper_id,
            data.summary !== undefined ? cleanStr(data.summary, 1600) : cur.summary,
            nextThrough,
            JSON.stringify(nextSummaryKnowers),
            data.tempDirection !== undefined ? cleanStr(data.tempDirection, 400) : cur.temp_direction,
            ts, sid, worldId, user.userId,
          )
          applied.push(rawOp.summary || '更新场景配置')
        } else if (op === 'delete_scene') {
          const sid = cleanStr(data.sceneId || data.id, 64)
          const allScenes = db.prepare('SELECT id FROM scenes WHERE world_id = ? AND user_id = ?').all(worldId, user.userId)
          if (allScenes.length <= 1) throw new ChatError('每个世界至少保留一个场景。', 400)
          db.prepare('DELETE FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ?').run(worldId, sid, user.userId)
          db.prepare('DELETE FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').run(sid, worldId, user.userId)
          const fallback = allScenes.find(x => x.id !== sid)?.id || ''
          if (w.active_scene_id === sid) {
            db.prepare('UPDATE worlds SET active_scene_id = ? WHERE id = ? AND user_id = ?').run(fallback, worldId, user.userId)
          }
          applied.push(rawOp.summary || '删除场景')
        } else if (op === 'move_characters') {
          const sid = cleanStr(data.sceneId, 64) || w.active_scene_id
          const cur = db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sid, worldId, user.userId)
          if (!cur) throw new ChatError('未找到目标场景。', 404)
          const set = new Set(parseJson(cur.present_ids_json, []))
          for (const ref of (Array.isArray(data.enter) ? data.enter : [])) {
            const cid = resolveCharRef(worldId, user.userId, ref)
            if (cid && cid !== 'player') set.add(cid)
          }
          for (const ref of (Array.isArray(data.leave) ? data.leave : [])) {
            const cid = resolveCharRef(worldId, user.userId, ref)
            if (cid) set.delete(cid)
          }
          db.prepare('UPDATE scenes SET present_ids_json = ?, updated_at = ? WHERE id = ? AND world_id = ?').run(JSON.stringify([...set]), ts, sid, worldId)
          applied.push(rawOp.summary || '调整在场人物')
        } else if (op === 'set_temp_direction') {
          const sid = cleanStr(data.sceneId, 64) || w.active_scene_id
          db.prepare('UPDATE scenes SET temp_direction = ?, updated_at = ? WHERE id = ? AND world_id = ? AND user_id = ?')
            .run(cleanStr(data.text, 400), ts, sid, worldId, user.userId)
          applied.push(rawOp.summary || '更新本场临时指引')
        } else if (op === 'set_long_direction') {
          db.prepare('UPDATE worlds SET director_notes = ? WHERE id = ? AND user_id = ?')
            .run(cleanStr(data.text, 800), worldId, user.userId)
          applied.push(rawOp.summary || '更新长期演出指引')
        } else if (op === 'reset_world_story') {
          db.prepare("DELETE FROM messages WHERE world_id = ? AND user_id = ? AND channel = 'main'").run(worldId, user.userId)
          db.prepare("DELETE FROM world_memories WHERE world_id = ? AND user_id = ? AND origin = 'compressed'").run(worldId, user.userId)
          db.prepare(`UPDATE scenes SET summary = '', summary_through = 0, summary_knowers_json = '["*"]', temp_direction = '', last_undoable_turn_id = '', updated_at = ? WHERE world_id = ? AND user_id = ?`)
            .run(ts, worldId, user.userId)
          applied.push(rawOp.summary || '已重置世界剧情（保留设定、人物与初始记忆）')
        } else {
          throw new ChatError(`不支持的世界操作：${op}`, 400)
        }
      }

      if (timelineMutated) {
        db.prepare("UPDATE scenes SET last_undoable_turn_id = '' WHERE world_id = ? AND user_id = ?").run(worldId, user.userId)
      }
      if (!isPureSceneNav) {
        bumpWorld(worldId, user.userId, ts)
      }
      return { world: getWorld(user, worldId), applied }
    })
  }

  function applyTurnStateDelta(worldId, userId, sceneId, delta, ts) {
    if (!delta || typeof delta !== 'object') return null
    const wRow = db.prepare('SELECT clock_json FROM worlds WHERE id = ? AND user_id = ?').get(worldId, userId)
    const sRow = db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, userId)
    const beforeClock = normalizeClock(parseJson(wRow.clock_json, defaultClock()))
    const beforePresent = parseJson(sRow.present_ids_json, [])
    const spawnedCharIds = []
    let changed = false

    let nextClock = beforeClock
    if (delta.setTime && typeof delta.setTime === 'string') {
      nextClock = applyClockPreset(beforeClock, delta.setTime)
      changed = true
    } else if (Number.isFinite(Number(delta.timeDeltaMin)) && Number(delta.timeDeltaMin) !== 0) {
      nextClock = advanceClock(beforeClock, Math.max(-720, Math.min(43200, Number(delta.timeDeltaMin))))
      changed = true
    }
    if (changed) {
      db.prepare('UPDATE worlds SET clock_json = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(nextClock), worldId, userId)
    }

    const presentSet = new Set(beforePresent)
    let castChanged = false
    if (delta.spawnNpc && typeof delta.spawnNpc === 'object' && cleanStr(delta.spawnNpc.name, 30)) {
      const existing = resolveCharRef(worldId, userId, delta.spawnNpc.name)
      if (existing && existing !== 'player') {
        presentSet.add(existing)
        castChanged = true
      } else {
        const npcId = insertCharacterInternal(worldId, userId, {
          kind: 'npc',
          name: delta.spawnNpc.name,
          subtitle: delta.spawnNpc.subtitle || '临时出场人物',
          persona: delta.spawnNpc.persona || `${delta.spawnNpc.name}，刚刚进入当前剧情的人物。`,
          image: '/portraits/lin.webp',
        }, ts)
        spawnedCharIds.push(npcId)
        presentSet.add(npcId)
        castChanged = true
      }
    }
    for (const ref of (Array.isArray(delta.enter) ? delta.enter : [])) {
      const cid = resolveCharRef(worldId, userId, ref)
      if (cid && cid !== 'player' && !presentSet.has(cid)) { presentSet.add(cid); castChanged = true }
    }
    for (const ref of (Array.isArray(delta.leave) ? delta.leave : [])) {
      const cid = resolveCharRef(worldId, userId, ref)
      if (cid && presentSet.has(cid)) { presentSet.delete(cid); castChanged = true }
    }
    if (castChanged) {
      db.prepare('UPDATE scenes SET present_ids_json = ?, updated_at = ? WHERE id = ? AND world_id = ?')
        .run(JSON.stringify([...presentSet]), ts, sceneId, worldId)
    }

    if (!changed && !castChanged) return null
    return { beforeClock, beforePresent, spawnedCharIds, appliedDelta: delta }
  }

  function revertTurnStateDelta(worldId, userId, sceneId, snapshot, ts) {
    if (!snapshot || typeof snapshot !== 'object') return
    if (snapshot.beforeClock) {
      db.prepare('UPDATE worlds SET clock_json = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(normalizeClock(snapshot.beforeClock)), worldId, userId)
    }
    if (Array.isArray(snapshot.beforePresent)) {
      db.prepare('UPDATE scenes SET present_ids_json = ?, updated_at = ? WHERE id = ? AND world_id = ?')
        .run(JSON.stringify(snapshot.beforePresent), ts, sceneId, worldId)
    }
    for (const npcId of (Array.isArray(snapshot.spawnedCharIds) ? snapshot.spawnedCharIds : [])) {
      db.prepare('DELETE FROM world_characters WHERE id = ? AND world_id = ? AND user_id = ?').run(npcId, worldId, userId)
      db.prepare('DELETE FROM world_relations WHERE world_id = ? AND user_id = ? AND (from_id = ? OR to_id = ?)').run(worldId, userId, npcId, npcId)
    }
  }

  function captureAfterStateSnapshot(worldId, userId, sceneId, snap) {
    if (!snap || typeof snap !== 'object') return null
    const wRow = db.prepare('SELECT clock_json FROM worlds WHERE id = ? AND user_id = ?').get(worldId, userId)
    const sRow = db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, userId)
    const spawnedChars = []
    for (const npcId of (Array.isArray(snap.spawnedCharIds) ? snap.spawnedCharIds : [])) {
      const row = db.prepare('SELECT * FROM world_characters WHERE id = ? AND world_id = ? AND user_id = ?').get(npcId, worldId, userId)
      if (row) spawnedChars.push(mapCharacterRow(row))
    }
    return {
      afterClock: normalizeClock(parseJson(wRow?.clock_json, defaultClock())),
      afterPresent: parseJson(sRow?.present_ids_json, []),
      spawnedChars,
    }
  }

  function applyRestorableStateSnapshot(worldId, userId, sceneId, restorable, ts) {
    if (!restorable || typeof restorable !== 'object') return null
    const wRow = db.prepare('SELECT clock_json FROM worlds WHERE id = ? AND user_id = ?').get(worldId, userId)
    const sRow = db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, userId)
    const beforeClock = normalizeClock(parseJson(wRow.clock_json, defaultClock()))
    const beforePresent = parseJson(sRow.present_ids_json, [])
    const spawnedCharIds = []
    for (const ch of (Array.isArray(restorable.spawnedChars) ? restorable.spawnedChars : [])) {
      if (!ch?.name) continue
      const cid = insertCharacterInternal(worldId, userId, ch, ts)
      spawnedCharIds.push(cid)
    }
    if (restorable.afterClock) {
      db.prepare('UPDATE worlds SET clock_json = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(normalizeClock(restorable.afterClock)), worldId, userId)
    }
    if (Array.isArray(restorable.afterPresent)) {
      const existingIds = new Set(
        db.prepare('SELECT id FROM world_characters WHERE world_id = ? AND user_id = ? AND archived = 0')
          .all(worldId, userId)
          .map(r => r.id),
      )
      const validPresent = restorable.afterPresent.filter(id => existingIds.has(id))
      db.prepare('UPDATE scenes SET present_ids_json = ?, updated_at = ? WHERE id = ? AND world_id = ?')
        .run(JSON.stringify(validPresent), ts, sceneId, worldId)
    }
    return { beforeClock, beforePresent, spawnedCharIds, restorableState: restorable }
  }

  function commitTurn(user, worldId, sceneId, { turnId, appendToTurnId, attemptId, userMessage, assistantMessages = [], stateDelta = null, expectedRevision } = {}) {
    const approxBytes = (userMessage?.content?.length || 0) + assistantMessages.reduce((s, m) => s + (m.content?.length || 0), 0)
    assertTextQuota(user, approxBytes)

    return tx(() => {
      const w = requireWorldRow(user, worldId)
      const sc = db.prepare('SELECT * FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, user.userId)
      if (!sc) throw new ChatError('未找到目标场景。', 404)

      const requestedTurnId = cleanStr(turnId, 64)
      const continueTurnId = cleanStr(appendToTurnId, 64)
      const reqAttemptId = cleanStr(attemptId, 64)

      // Idempotency guard: if this exact turnId (or retry attemptId) was ALREADY committed
      // before a lost network response, return the committed world without duplicate writes!
      if (requestedTurnId && !continueTurnId) {
        const already = db.prepare("SELECT id FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND turn_id = ? LIMIT 1")
          .get(worldId, sceneId, user.userId, requestedTurnId)
        if (already) {
          return { turnId: requestedTurnId, world: getWorld(user, worldId), deduplicated: true }
        }
      }
      if (reqAttemptId) {
        const alreadyAttempt = db.prepare("SELECT turn_id FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND meta_json LIKE ? LIMIT 1")
          .get(worldId, sceneId, user.userId, `%"attemptId":"${reqAttemptId}"%`)
        if (alreadyAttempt) {
          return { turnId: alreadyAttempt.turn_id, world: getWorld(user, worldId), deduplicated: true }
        }
      }

      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== w.revision) {
        throw new ChatError('对话已在另一台设备更新，请同步后再发送。', 409)
      }

      const ts = now()
      let tid = requestedTurnId || randomUUID()
      if (continueTurnId) {
        if (sc.last_undoable_turn_id !== continueTurnId) {
          throw new ChatError('原对话轮次已撤回或已被后续剧情取代，无法继续补发，请重新发送。', 409)
        }
        const existingTurn = db.prepare("SELECT turn_id FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND turn_id = ? LIMIT 1")
          .get(worldId, sceneId, user.userId, continueTurnId)
        if (!existingTurn) {
          throw new ChatError('原对话轮次已不存在，无法继续补发，请重新发送。', 409)
        }
        tid = continueTurnId
      }

      const present = parseJson(sc.present_ids_json, [])
      const clock = normalizeClock(parseJson(w.clock_json, defaultClock()))
      let seq = (db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE world_id = ? AND scene_id = ? AND channel = 'main'").get(worldId, sceneId)?.m || 0) + 1

      let userMsgId = ''
      if (userMessage && cleanStr(userMessage.content, 3000)) {
        const vis = Array.isArray(userMessage.visibleTo) && userMessage.visibleTo.length ? userMessage.visibleTo : present
        const userMeta = {}
        if (cleanStr(userMessage.target, 64)) userMeta.target = cleanStr(userMessage.target, 64)
        if (cleanStr(userMessage.speechMode, 24)) userMeta.speechMode = cleanStr(userMessage.speechMode, 24)
        if (reqAttemptId) userMeta.attemptId = reqAttemptId
        userMsgId = randomUUID()
        db.prepare(`
          INSERT INTO messages
            (id, world_id, scene_id, user_id, channel, seq, turn_id, role, author_id, speaker, content, visible_to_json, world_time_json, versions_json, state_delta_json, meta_json, interrupted, opening, created_at)
          VALUES (?, ?, ?, ?, 'main', ?, ?, 'user', '', '', ?, ?, ?, '[]', '', ?, 0, 0, ?)
        `).run(userMsgId, worldId, sceneId, user.userId, seq++, tid, cleanStr(userMessage.content, 3000), JSON.stringify(vis), JSON.stringify(clock), JSON.stringify(userMeta), ts)
      }

      const nonEmptyReplies = assistantMessages.filter(m => cleanStr(m?.content, 10000))
      const hasPerMsgDelta = nonEmptyReplies.some(m => m.stateDelta && typeof m.stateDelta === 'object')

      if (hasPerMsgDelta) {
        nonEmptyReplies.forEach((m, i) => {
          const content = cleanStr(m.content, 10000)
          const msgSnap = m.stateDelta && typeof m.stateDelta === 'object'
            ? applyTurnStateDelta(worldId, user.userId, sceneId, m.stateDelta, ts + i)
            : null
          const curClock = normalizeClock(parseJson(db.prepare('SELECT clock_json FROM worlds WHERE id = ?').get(worldId).clock_json, defaultClock()))
          const curPresent = parseJson(db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ?').get(sceneId, worldId).present_ids_json, [])
          const vis = Array.isArray(m.visibleTo) && m.visibleTo.length ? m.visibleTo : curPresent
          const deltaJson = msgSnap ? JSON.stringify(msgSnap) : ''
          const meta = reqAttemptId && i === nonEmptyReplies.length - 1 ? JSON.stringify({ attemptId: reqAttemptId }) : '{}'
          db.prepare(`
            INSERT INTO messages
              (id, world_id, scene_id, user_id, channel, seq, turn_id, role, author_id, speaker, content, visible_to_json, world_time_json, versions_json, state_delta_json, meta_json, interrupted, opening, created_at)
            VALUES (?, ?, ?, ?, 'main', ?, ?, 'assistant', ?, ?, ?, ?, ?, '[]', ?, ?, ?, 0, ?)
          `).run(
            randomUUID(), worldId, sceneId, user.userId, seq++, tid,
            cleanStr(m.author, 64), cleanStr(m.speaker, 40), content,
            JSON.stringify(vis), JSON.stringify(curClock), deltaJson, meta,
            m.interrupted ? 1 : 0, ts + i,
          )
        })
      } else {
        const undoSnapshot = applyTurnStateDelta(worldId, user.userId, sceneId, stateDelta, ts)
        const afterClock = normalizeClock(parseJson(db.prepare('SELECT clock_json FROM worlds WHERE id = ?').get(worldId).clock_json, defaultClock()))
        const afterPresent = parseJson(db.prepare('SELECT present_ids_json FROM scenes WHERE id = ? AND world_id = ?').get(sceneId, worldId).present_ids_json, [])

        nonEmptyReplies.forEach((m, i) => {
          const content = cleanStr(m.content, 10000)
          const vis = Array.isArray(m.visibleTo) && m.visibleTo.length ? m.visibleTo : afterPresent
          const deltaJson = i === nonEmptyReplies.length - 1 && undoSnapshot ? JSON.stringify(undoSnapshot) : ''
          const meta = reqAttemptId && i === nonEmptyReplies.length - 1 ? JSON.stringify({ attemptId: reqAttemptId }) : '{}'
          db.prepare(`
            INSERT INTO messages
              (id, world_id, scene_id, user_id, channel, seq, turn_id, role, author_id, speaker, content, visible_to_json, world_time_json, versions_json, state_delta_json, meta_json, interrupted, opening, created_at)
            VALUES (?, ?, ?, ?, 'main', ?, ?, 'assistant', ?, ?, ?, ?, ?, '[]', ?, ?, ?, 0, ?)
          `).run(
            randomUUID(), worldId, sceneId, user.userId, seq++, tid,
            cleanStr(m.author, 64), cleanStr(m.speaker, 40), content,
            JSON.stringify(vis), JSON.stringify(afterClock), deltaJson, meta,
            m.interrupted ? 1 : 0, ts + i,
          )
        })
        if (!nonEmptyReplies.length && undoSnapshot && userMsgId) {
          db.prepare('UPDATE messages SET state_delta_json = ? WHERE id = ?').run(JSON.stringify(undoSnapshot), userMsgId)
        }
      }

      // Clear undo markers across ALL scenes of this world so only the single
      // latest turn on the shared world timeline can be undone.
      db.prepare("UPDATE scenes SET last_undoable_turn_id = '' WHERE world_id = ? AND user_id = ?").run(worldId, user.userId)
      db.prepare('UPDATE scenes SET last_undoable_turn_id = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND world_id = ?')
        .run(tid, ts, sceneId, worldId)
      bumpWorld(worldId, user.userId, ts)
      return { turnId: tid, world: getWorld(user, worldId) }
    })
  }

  /**
   * Single-step undo of the most recent turn only.
   * Withdraws the user message + all replies + direct state deltas of that turn,
   * and returns the original user input text so the composer restores it.
   */
  function undoLastTurn(user, worldId, sceneId, { expectedTurnId, expectedRevision } = {}) {
    return tx(() => {
      const w = requireWorldRow(user, worldId)
      const sc = db.prepare('SELECT * FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, user.userId)
      if (!sc) throw new ChatError('未找到目标场景。', 404)
      const tid = sc.last_undoable_turn_id
      if (expectedTurnId !== undefined && expectedTurnId !== null && cleanStr(expectedTurnId, 64) !== tid) {
        throw new ChatError('当前可撤回的对话轮次已在另一台设备更新，请先同步最新。', 409)
      }
      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== w.revision) {
        throw new ChatError('对话已在另一台设备更新，请先同步后再撤回。', 409)
      }
      if (!tid) throw new ChatError('当前没有可撤回的最近一轮对话（仅支持单步撤回）。', 400)

      const turnMsgs = db.prepare("SELECT * FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND turn_id = ? ORDER BY seq ASC")
        .all(worldId, sceneId, user.userId, tid)
      if (!turnMsgs.length) {
        db.prepare("UPDATE scenes SET last_undoable_turn_id = '' WHERE id = ? AND world_id = ?").run(sceneId, worldId)
        throw new ChatError('最近一轮消息已不存在，无法撤回。', 400)
      }

      const ts = now()
      const userMsg = turnMsgs.find(m => m.role === 'user')
      const restoredInput = userMsg ? userMsg.content : ''

      // Revert any direct state deltas recorded on this turn's messages
      for (const m of [...turnMsgs].reverse()) {
        const snap = parseJson(m.state_delta_json, null)
        if (snap) revertTurnStateDelta(worldId, user.userId, sceneId, snap, ts)
      }
      db.prepare('DELETE FROM world_memories WHERE world_id = ? AND user_id = ? AND source_turn_id = ?').run(worldId, user.userId, tid)
      db.prepare("DELETE FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND turn_id = ?").run(worldId, sceneId, user.userId, tid)
      db.prepare("UPDATE scenes SET last_undoable_turn_id = '', revision = revision + 1, updated_at = ? WHERE id = ? AND world_id = ?").run(ts, sceneId, worldId)
      bumpWorld(worldId, user.userId, ts)
      return { restoredInput, world: getWorld(user, worldId) }
    })
  }

  function replaceLastAssistant(user, worldId, sceneId, {
    content, author, speaker, interrupted = false, stateDelta = null,
    targetMessageId, expectedTurnId, expectedRevision, attemptId,
  } = {}) {
    const clean = cleanStr(content, 10000)
    if (!clean) throw new ChatError('回复内容不能为空。')
    assertTextQuota(user, clean.length)

    return tx(() => {
      const w = requireWorldRow(user, worldId)
      const sc = db.prepare('SELECT * FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, user.userId)
      if (!sc) throw new ChatError('未找到目标场景。', 404)

      const reqAttemptId = cleanStr(attemptId, 64)
      if (reqAttemptId) {
        const hitRows = db.prepare("SELECT meta_json FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' AND meta_json LIKE ?")
          .all(worldId, sceneId, user.userId, `%${reqAttemptId}%`)
        const alreadyApplied = hitRows.some(r => {
          const m = parseJson(r.meta_json, {})
          return m.attemptId === reqAttemptId || (Array.isArray(m.replaceAttemptIds) && m.replaceAttemptIds.includes(reqAttemptId))
        })
        if (alreadyApplied) {
          const latest = getWorld(user, worldId)
          return { ...latest, deduplicated: true }
        }
      }

      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== w.revision) {
        throw new ChatError('对话已在另一台设备更新，请同步后再重新生成。', 409)
      }

      const last = db.prepare("SELECT * FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' ORDER BY seq DESC LIMIT 1")
        .get(worldId, sceneId, user.userId)
      if (!last || last.role !== 'assistant') throw new ChatError('当前最后一条不是角色回复，无法替换。', 400)
      if (targetMessageId && last.id !== cleanStr(targetMessageId, 64)) {
        throw new ChatError('目标回复已不是最新消息，请先同步最新。', 409)
      }
      if (expectedTurnId && last.turn_id !== cleanStr(expectedTurnId, 64)) {
        throw new ChatError('目标对话轮次已变化，请先同步最新。', 409)
      }
      if (!sc.last_undoable_turn_id || last.turn_id !== sc.last_undoable_turn_id) {
        throw new ChatError('仅支持重新生成当前世界最新一轮回复，不能倒拨早期剧情时间线。', 409)
      }

      const ts = now()
      const oldSnap = parseJson(last.state_delta_json, null)
      const oldRestorable = oldSnap
        ? (oldSnap.restorableState || (!('appliedDelta' in oldSnap) ? captureAfterStateSnapshot(worldId, user.userId, sceneId, oldSnap) : null))
        : null
      if (oldSnap) revertTurnStateDelta(worldId, user.userId, sceneId, oldSnap, ts)
      const newSnap = applyTurnStateDelta(worldId, user.userId, sceneId, stateDelta, ts)
      const afterClock = normalizeClock(parseJson(db.prepare('SELECT clock_json FROM worlds WHERE id = ?').get(worldId).clock_json, defaultClock()))

      const oldVersions = parseJson(last.versions_json, [])
      const archived = {
        role: 'assistant',
        content: last.content,
        ...(last.author_id ? { author: last.author_id } : {}),
        ...(last.speaker ? { speaker: last.speaker } : {}),
        ...(last.interrupted ? { interrupted: true } : {}),
        appliedDelta: oldSnap?.appliedDelta ?? null,
        ...(oldRestorable ? { restorableState: oldRestorable } : {}),
        worldTime: parseJson(last.world_time_json, null),
      }
      const nextVersions = [...oldVersions, archived].slice(-5)

      const nextMeta = parseJson(last.meta_json, {}) || {}
      if (reqAttemptId) {
        const list = Array.isArray(nextMeta.replaceAttemptIds) ? nextMeta.replaceAttemptIds : []
        nextMeta.replaceAttemptIds = [...list, reqAttemptId].slice(-10)
      }

      db.prepare(`
        UPDATE messages
        SET content = ?, author_id = ?, speaker = ?, interrupted = ?, world_time_json = ?, versions_json = ?, state_delta_json = ?, meta_json = ?
        WHERE id = ?
      `).run(
        clean,
        author !== undefined ? cleanStr(author, 64) : last.author_id,
        speaker !== undefined ? cleanStr(speaker, 40) : last.speaker,
        interrupted ? 1 : 0,
        JSON.stringify(afterClock),
        JSON.stringify(nextVersions),
        newSnap ? JSON.stringify(newSnap) : '',
        JSON.stringify(nextMeta),
        last.id,
      )
      bumpWorld(worldId, user.userId, ts)
      return getWorld(user, worldId)
    })
  }

  function restoreLastVersion(user, worldId, sceneId, { targetMessageId, expectedTurnId, expectedRevision } = {}) {
    return tx(() => {
      const w = requireWorldRow(user, worldId)
      const sc = db.prepare('SELECT * FROM scenes WHERE id = ? AND world_id = ? AND user_id = ?').get(sceneId, worldId, user.userId)
      if (!sc) throw new ChatError('未找到目标场景。', 404)
      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== w.revision) {
        throw new ChatError('对话已在另一台设备更新，请同步后再切换版本。', 409)
      }

      const last = db.prepare("SELECT * FROM messages WHERE world_id = ? AND scene_id = ? AND user_id = ? AND channel = 'main' ORDER BY seq DESC LIMIT 1")
        .get(worldId, sceneId, user.userId)
      if (!last || last.role !== 'assistant') throw new ChatError('当前没有可切换的版本。', 400)
      if (targetMessageId && last.id !== cleanStr(targetMessageId, 64)) {
        throw new ChatError('目标回复已变化，请先同步最新。', 409)
      }
      if (expectedTurnId && last.turn_id !== cleanStr(expectedTurnId, 64)) {
        throw new ChatError('目标对话轮次已变化，请先同步最新。', 409)
      }
      if (!sc.last_undoable_turn_id || last.turn_id !== sc.last_undoable_turn_id) {
        throw new ChatError('仅支持在当前世界最新一轮切换回复版本，不能倒拨早期剧情时间线。', 409)
      }

      const versions = parseJson(last.versions_json, [])
      if (!versions.length) throw new ChatError('当前没有历史版本。', 400)

      const ts = now()
      const target = versions.at(-1)
      const currentSnap = parseJson(last.state_delta_json, null)
      const currentRestorable = currentSnap
        ? (currentSnap.restorableState || (!('appliedDelta' in currentSnap) ? captureAfterStateSnapshot(worldId, user.userId, sceneId, currentSnap) : null))
        : null
      if (currentSnap) revertTurnStateDelta(worldId, user.userId, sceneId, currentSnap, ts)
      const restoredSnap = target.appliedDelta
        ? applyTurnStateDelta(worldId, user.userId, sceneId, target.appliedDelta, ts)
        : target.restorableState
          ? applyRestorableStateSnapshot(worldId, user.userId, sceneId, target.restorableState, ts)
          : null
      const afterClock = normalizeClock(parseJson(db.prepare('SELECT clock_json FROM worlds WHERE id = ?').get(worldId).clock_json, defaultClock()))

      const currentAsVersion = {
        role: 'assistant',
        content: last.content,
        ...(last.author_id ? { author: last.author_id } : {}),
        ...(last.speaker ? { speaker: last.speaker } : {}),
        ...(last.interrupted ? { interrupted: true } : {}),
        appliedDelta: currentSnap?.appliedDelta ?? null,
        ...(currentRestorable ? { restorableState: currentRestorable } : {}),
        worldTime: parseJson(last.world_time_json, null),
      }
      const nextVersions = [currentAsVersion, ...versions.slice(0, -1)]
      db.prepare('UPDATE messages SET content = ?, author_id = ?, speaker = ?, interrupted = ?, world_time_json = ?, versions_json = ?, state_delta_json = ? WHERE id = ?')
        .run(
          target.content,
          target.author || last.author_id,
          target.speaker || last.speaker,
          target.interrupted ? 1 : 0,
          JSON.stringify(afterClock),
          JSON.stringify(nextVersions),
          restoredSnap ? JSON.stringify(restoredSnap) : '',
          last.id,
        )
      bumpWorld(worldId, user.userId, ts)
      return getWorld(user, worldId)
    })
  }

  function sanitizeStoredAttachments(list) {
    if (!Array.isArray(list)) return []
    return list.slice(0, 8).map(a => {
      if (!a || typeof a !== 'object') return null
      const kind = a.kind === 'image' ? 'image' : 'text'
      const item = {
        ref: cleanStr(a.ref, 32),
        kind,
        name: cleanStr(a.name, 120) || (kind === 'image' ? '图片' : '文档'),
      }
      if (kind === 'image') {
        item.artId = cleanStr(a.artId, 64)
        item.url = item.artId ? `/api/art/${item.artId}/image` : cleanStr(a.url, 200)
        if (a.size) item.size = cleanStr(a.size, 32)
      } else {
        item.chars = Math.max(0, Math.floor(Number(a.chars) || Number(a.content?.length) || 0))
      }
      return item
    }).filter(Boolean)
  }

  function appendDirectorExchange(user, worldId, { userContent, userAttachments = [], assistantContent, sceneId = '' } = {}) {
    assertTextQuota(user, (userContent?.length || 0) + (assistantContent?.length || 0))
    return tx(() => {
      const w = requireWorldRow(user, worldId)
      const ts = now()
      const sid = cleanStr(sceneId, 64) || w.active_scene_id
      const cleanAtts = sanitizeStoredAttachments(userAttachments)
      const metaJson = cleanAtts.length ? JSON.stringify({ attachments: cleanAtts }) : '{}'
      let seq = (db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE world_id = ? AND channel = 'director'").get(worldId)?.m || 0) + 1
      if (cleanStr(userContent, 3000) || cleanAtts.length) {
        db.prepare(`
          INSERT INTO messages (id, world_id, scene_id, user_id, channel, seq, turn_id, role, author_id, speaker, content, visible_to_json, world_time_json, versions_json, state_delta_json, meta_json, interrupted, opening, created_at)
          VALUES (?, ?, ?, ?, 'director', ?, '', 'user', '', '玩家', ?, '[]', '{}', '[]', '', ?, 0, 0, ?)
        `).run(randomUUID(), worldId, sid, user.userId, seq++, cleanStr(userContent, 3000), metaJson, ts)
      }
      if (cleanStr(assistantContent, 10000)) {
        db.prepare(`
          INSERT INTO messages (id, world_id, scene_id, user_id, channel, seq, turn_id, role, author_id, speaker, content, visible_to_json, world_time_json, versions_json, state_delta_json, meta_json, interrupted, opening, created_at)
          VALUES (?, ?, ?, ?, 'director', ?, '', 'assistant', 'agent', '世界 Agent', ?, '[]', '{}', '[]', '', '{}', 0, 0, ?)
        `).run(randomUUID(), worldId, sid, user.userId, seq++, cleanStr(assistantContent, 10000), ts + 1)
      }
      bumpWorld(worldId, user.userId, ts)
      return getWorld(user, worldId)
    })
  }

  function clearDirectorHistory(user, worldId) {
    return tx(() => {
      requireWorldRow(user, worldId)
      db.prepare("DELETE FROM messages WHERE world_id = ? AND user_id = ? AND channel = 'director'").run(worldId, user.userId)
      bumpWorld(worldId, user.userId)
      return getWorld(user, worldId)
    })
  }

  function mapAgentMessageRow(r) {
    return {
      id: r.id,
      seq: r.seq,
      role: r.role,
      content: r.content,
      attachments: parseJson(r.attachments_json, []),
      proposals: parseJson(r.proposals_json, []),
      createdAt: r.created_at,
    }
  }

  function listAgentMessages(user, limit = 80) {
    const cap = Math.max(1, Math.min(200, Math.floor(Number(limit) || 80)))
    const rows = db.prepare('SELECT * FROM agent_messages WHERE user_id = ? ORDER BY seq DESC LIMIT ?')
      .all(user.userId, cap)
      .reverse()
    return rows.map(mapAgentMessageRow)
  }

  function appendAgentExchange(user, { userContent = '', userAttachments = [], assistantContent = '', proposals = [] } = {}) {
    const cleanUser = cleanStr(userContent, 6000)
    const cleanAssistant = cleanStr(assistantContent, 16000)
    const cleanAtts = sanitizeStoredAttachments(userAttachments)
    const cleanProposals = Array.isArray(proposals) ? proposals.slice(0, 12) : []
    assertTextQuota(user, cleanUser.length + cleanAssistant.length + JSON.stringify(cleanProposals).length)
    return tx(() => {
      const ts = now()
      let seq = (db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM agent_messages WHERE user_id = ?').get(user.userId)?.m || 0) + 1
      let userMsg = null
      let assistantMsg = null
      if (cleanUser || cleanAtts.length) {
        const uid = randomUUID()
        db.prepare(`
          INSERT INTO agent_messages (id, user_id, seq, role, content, attachments_json, proposals_json, created_at)
          VALUES (?, ?, ?, 'user', ?, ?, '[]', ?)
        `).run(uid, user.userId, seq++, cleanUser, JSON.stringify(cleanAtts), ts)
        userMsg = { id: uid, seq: seq - 1, role: 'user', content: cleanUser, attachments: cleanAtts, proposals: [], createdAt: ts }
      }
      if (cleanAssistant || cleanProposals.length) {
        const aid = randomUUID()
        db.prepare(`
          INSERT INTO agent_messages (id, user_id, seq, role, content, attachments_json, proposals_json, created_at)
          VALUES (?, ?, ?, 'assistant', ?, '[]', ?, ?)
        `).run(aid, user.userId, seq++, cleanAssistant, JSON.stringify(cleanProposals), ts + 1)
        assistantMsg = { id: aid, seq: seq - 1, role: 'assistant', content: cleanAssistant, attachments: [], proposals: cleanProposals, createdAt: ts + 1 }
      }
      return { userMessage: userMsg, assistantMessage: assistantMsg, messages: listAgentMessages(user) }
    })
  }

  function updateAgentProposalStatus(user, messageId, proposalId, status, result = null) {
    return tx(() => {
      const row = db.prepare('SELECT * FROM agent_messages WHERE id = ? AND user_id = ?').get(cleanStr(messageId, 64), user.userId)
      if (!row) throw new ChatError('未找到对应的 Agent 提案消息。', 404)
      const proposals = parseJson(row.proposals_json, [])
      let matched = null
      const next = proposals.map(p => {
        if (p.id !== proposalId) return p
        matched = { ...p, status, ...(result ? { result } : {}) }
        return matched
      })
      if (!matched) throw new ChatError('未找到指定的创建方案。', 404)
      db.prepare('UPDATE agent_messages SET proposals_json = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(next), row.id, user.userId)
      return { proposal: matched, messages: listAgentMessages(user) }
    })
  }

  function clearAgentHistory(user) {
    db.prepare('DELETE FROM agent_messages WHERE user_id = ?').run(user.userId)
    return { ok: true, messages: [] }
  }

  function saveArt(user, { id, worldId = '', sceneId = '', ownerId = '', atSeq = 0, prompt = '', size = '1536x1024', star = false, dataUrl } = {}) {
    assertArtQuota(user, 1)
    const match = typeof dataUrl === 'string' && dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/)
    if (!match) throw new ChatError('无效的图片数据格式。', 400)
    const mime = match[1]
    const ext = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp'
    const buf = Buffer.from(match[2], 'base64')
    if (buf.length > 10 * 1024 * 1024) throw new ChatError('单张图片不能超过 10 MB。', 413)

    const rawId = cleanStr(id, 64)
    const artId = /^[a-zA-Z0-9_-]{1,64}$/.test(rawId) ? rawId : randomUUID()
    const userDir = join(artRoot, user.userId.replace(/[^a-zA-Z0-9_-]/g, '_'))
    mkdirSync(userDir, { recursive: true, mode: 0o700 })
    const fileName = `${user.userId.replace(/[^a-zA-Z0-9_-]/g, '_')}/${artId}.${ext}`
    writeFileSync(join(artRoot, fileName), buf, { mode: 0o600 })

    const ts = now()
    db.prepare(`
      INSERT INTO art_assets (id, user_id, world_id, scene_id, owner_id, at_seq, prompt, size, star, mime, file_name, bytes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      artId, user.userId, cleanStr(worldId, 64), cleanStr(sceneId, 64), cleanStr(ownerId, 64),
      Math.max(0, Math.floor(Number(atSeq) || 0)), cleanStr(prompt, 5500), cleanStr(size, 24, '1536x1024'),
      star ? 1 : 0, mime, fileName, buf.length, ts,
    )
    return {
      id: artId,
      worldId,
      sceneId,
      ownerId,
      at: Math.max(0, Math.floor(Number(atSeq) || 0)),
      prompt: cleanStr(prompt, 5500),
      size: cleanStr(size, 24, '1536x1024'),
      star: Boolean(star),
      time: ts,
      image: `/api/art/${artId}/image`,
    }
  }

  function listArt(user, { sceneId, worldId, ownerId } = {}) {
    let rows
    if (sceneId) {
      rows = db.prepare('SELECT * FROM art_assets WHERE user_id = ? AND scene_id = ? ORDER BY created_at ASC').all(user.userId, sceneId)
    } else if (worldId) {
      rows = db.prepare('SELECT * FROM art_assets WHERE user_id = ? AND world_id = ? ORDER BY created_at ASC').all(user.userId, worldId)
    } else if (ownerId) {
      rows = db.prepare('SELECT * FROM art_assets WHERE user_id = ? AND owner_id = ? ORDER BY created_at DESC').all(user.userId, ownerId)
    } else {
      rows = db.prepare('SELECT * FROM art_assets WHERE user_id = ? ORDER BY created_at DESC').all(user.userId)
    }
    return rows.map(r => ({
      id: r.id,
      worldId: r.world_id,
      sceneId: r.scene_id,
      thread: r.scene_id,
      owner: r.owner_id,
      at: r.at_seq,
      prompt: r.prompt,
      size: r.size,
      star: Boolean(r.star),
      time: r.created_at,
      image: `/api/art/${r.id}/image`,
    }))
  }

  function updateArt(user, artId, { star } = {}) {
    const row = db.prepare('SELECT * FROM art_assets WHERE id = ? AND user_id = ?').get(artId, user.userId)
    if (!row) throw new ChatError('未找到该图片。', 404)
    db.prepare('UPDATE art_assets SET star = ? WHERE id = ? AND user_id = ?').run(star ? 1 : 0, artId, user.userId)
    return {
      id: row.id, worldId: row.world_id, sceneId: row.scene_id, thread: row.scene_id, owner: row.owner_id,
      at: row.at_seq, prompt: row.prompt, size: row.size, star: Boolean(star), time: row.created_at, image: `/api/art/${row.id}/image`,
    }
  }

  function deleteArt(user, artId) {
    const row = db.prepare('SELECT file_name FROM art_assets WHERE id = ? AND user_id = ?').get(artId, user.userId)
    if (!row) return { ok: true }
    db.prepare('DELETE FROM art_assets WHERE id = ? AND user_id = ?').run(artId, user.userId)
    try { unlinkSync(join(artRoot, row.file_name)) } catch { /* ignore */ }
    return { ok: true }
  }

  function readArtBinary(user, artId) {
    const row = db.prepare('SELECT mime, file_name FROM art_assets WHERE id = ? AND user_id = ?').get(artId, user.userId)
    if (!row) throw new ChatError('未找到该图片。', 404)
    const abs = join(artRoot, row.file_name)
    if (!existsSync(abs)) throw new ChatError('图片文件已丢失。', 404)
    return { mime: row.mime, bytes: readFileSync(abs) }
  }

  function readArtDataUrl(user, artId) {
    try {
      const { mime, bytes } = readArtBinary(user, artId)
      return `data:${mime};base64,${bytes.toString('base64')}`
    } catch {
      return null
    }
  }

  function getSyncSnapshot(user, { activeWorldId } = {}) {
    const prefs = getPrefs(user)
    const templates = listTemplates(user)
    const worlds = listWorldSummaries(user)
    const activeWorld = activeWorldId && worlds.some(w => w.id === activeWorldId)
      ? getWorld(user, activeWorldId)
      : null
    return {
      serverTime: now(),
      prefs,
      templates,
      worlds,
      activeWorld,
      quotas: quotasFor(user),
      usage: usageFor(user.userId),
    }
  }

  /**
   * Idempotent migration from Echo v1 browser IndexedDB (`echo.studio` state + art)
   * into unified SQLite worlds, preserving solo chats, group chats, legacy branches,
   * custom role templates, and 回灯岛 saves.
   */
  function migrateLegacyBundle(user, bundle, builtInRoster = []) {
    if (!bundle || typeof bundle !== 'object') throw new ChatError('无效的旧版数据格式。')
    const rawState = bundle.format === 'echo-backup' && bundle.state ? bundle.state : bundle.state || bundle
    const artRows = Array.isArray(bundle.art) ? bundle.art : []
    const rosterById = new Map(builtInRoster.map(c => [c.id, c]))
    const customList = Array.isArray(rawState.custom) ? rawState.custom : []
    for (const c of customList) if (c?.id) rosterById.set(c.id, c)

    const imported = { templates: 0, worlds: 0, art: 0 }

    // 1. Save preferences & 回灯岛 save
    savePrefs(user, {
      nickname: rawState.nickname,
      provider: rawState.provider,
      memory: rawState.memory,
      memoryProvider: rawState.memoryProvider,
      promptProvider: rawState.promptProvider,
      imageProvider: rawState.imageProvider,
      vectorProvider: rawState.vectorProvider,
      autoMemory: rawState.autoMemory,
      autoArt: rawState.autoArt,
      artStyle: rawState.artStyle,
      threshold: rawState.threshold,
      favorites: Array.isArray(rawState.favorites) ? rawState.favorites : undefined,
      reading: rawState.reading,
      huideng: rawState.worlds?.huideng,
    })

    // 2. Import custom templates
    for (const c of customList) {
      if (c?.name && c?.persona) {
        upsertTemplate(user, c)
        imported.templates++
      }
    }

    // 3. Convert each legacy thread (skipping already migrated legacy_source_id)
    const threadToScene = new Map()
    const threads = Array.isArray(rawState.threads) ? rawState.threads : []
    for (const t of threads) {
      if (!t?.id) continue
      const exists = db.prepare('SELECT id, active_scene_id FROM worlds WHERE user_id = ? AND legacy_source_id = ?').get(user.userId, t.id)
      if (exists) {
        threadToScene.set(t.id, { worldId: exists.id, sceneId: exists.active_scene_id })
        continue
      }
      const memberIds = t.group?.ids?.length ? t.group.ids : [t.owner].filter(Boolean)
      const cast = memberIds.map(id => {
        const src = rosterById.get(id)
        return src
          ? { id, templateId: src.id, name: src.name, subtitle: src.subtitle || '', image: src.image, position: src.position, appearance: src.appearance || '', persona: src.persona, greeting: src.greeting || '' }
          : { id, templateId: id, name: id, subtitle: '历史角色', persona: '延续既有对话的角色。' }
      })
      const story = t.story && typeof t.story === 'object' ? t.story : {}
      const memories = (Array.isArray(story.notes) ? story.notes : []).map(n => ({
        scope: 'event', origin: 'compressed', content: n.text || '', locked: Boolean(n.locked), knowers: ['*'],
      }))
      const relations = (Array.isArray(story.relations) ? story.relations : []).flatMap(r => {
        const parts = String(r.pair || '').split(/[与和、\-→]+/).map(s => s.trim()).filter(Boolean)
        return parts.length >= 2 ? [{ from: parts[0], to: parts[1], attitude: r.state || '', affinity: r.affinity ?? 50, locked: Boolean(r.locked) }] : []
      })
      const created = createWorld(user, {
        name: t.title || t.group?.name || cast[0]?.name || '迁移对话',
        genre: t.group ? '群聊世界' : '单聊世界',
        premise: story.world || '',
        legacySourceId: t.id,
        characters: cast,
        relations,
        memories,
        scenes: [{
          title: t.title || t.group?.name || cast[0]?.name || '主场景',
          description: story.scene || t.group?.scene || '',
          kind: t.group ? 'fixed' : 'dynamic',
          presentIds: cast.map(c => c.id),
          wallpaperId: t.wallpaper || '',
          summary: story.summary || '',
          summaryThrough: story.through || 0,
          legacyBranch: t.branch || '',
          settings: { soloMode: !t.group },
          messages: Array.isArray(t.messages) ? t.messages : [],
        }],
      })
      threadToScene.set(t.id, { worldId: created.id, sceneId: created.activeSceneId })
      imported.worlds++
    }

    // 4. Import art images
    for (const pic of artRows) {
      if (!pic?.id || !pic?.image) continue
      const exists = db.prepare('SELECT id FROM art_assets WHERE id = ? AND user_id = ?').get(pic.id, user.userId)
      if (exists) continue
      const mapped = threadToScene.get(pic.thread) || { worldId: '', sceneId: '' }
      try {
        saveArt(user, {
          id: pic.id,
          worldId: mapped.worldId,
          sceneId: mapped.sceneId,
          ownerId: pic.owner || '',
          atSeq: pic.at || 0,
          prompt: pic.prompt || '',
          size: pic.size || '1536x1024',
          star: Boolean(pic.star),
          dataUrl: pic.image,
        })
        imported.art++
      } catch { /* skip malformed or quota-exceeded art without aborting text migration */ }
    }

    return { imported, snapshot: getSyncSnapshot(user) }
  }

  function exportBackup(user) {
    const prefs = getPrefs(user)
    const templates = listTemplates(user)
    const worldSummaries = listWorldSummaries(user)
    const worlds = worldSummaries.map(s => getWorld(user, s.id))
    const artMeta = db.prepare('SELECT * FROM art_assets WHERE user_id = ? ORDER BY created_at ASC').all(user.userId)
    const art = []
    for (const row of artMeta) {
      const abs = join(artRoot, row.file_name)
      if (!existsSync(abs)) continue
      art.push({
        id: row.id,
        worldId: row.world_id,
        sceneId: row.scene_id,
        ownerId: row.owner_id,
        atSeq: row.at_seq,
        prompt: row.prompt,
        size: row.size,
        star: Boolean(row.star),
        time: row.created_at,
        dataUrl: `data:${row.mime};base64,${readFileSync(abs).toString('base64')}`,
      })
    }
    return {
      format: 'echo-world-backup',
      version: 2,
      exportedAt: now(),
      prefs,
      templates,
      worlds,
      art,
    }
  }

  function parseArtDataUrl(dataUrl) {
    const match = typeof dataUrl === 'string' && dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/)
    if (!match) throw new ChatError('无效的图片数据格式。', 400)
    const mime = match[1]
    const ext = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp'
    const buf = Buffer.from(match[2], 'base64')
    if (buf.length > 10 * 1024 * 1024) throw new ChatError('单张图片不能超过 10 MB。', 413)
    return { mime, ext, buf }
  }

  function importBackup(user, bundle, builtInRoster = []) {
    if (!bundle || typeof bundle !== 'object') throw new ChatError('备份文件无效。', 400)
    if (bundle.format !== 'echo-world-backup') {
      return migrateLegacyBundle(user, bundle, builtInRoster)
    }
    if (bundle.version !== 2) {
      throw new ChatError('备份文件版本不受支持或缺失，已中止恢复并保留原存档。', 400)
    }
    if (!Array.isArray(bundle.worlds)) {
      throw new ChatError('备份文件不完整：缺少 worlds 字段，已中止恢复并保留原存档。', 400)
    }
    if (!Array.isArray(bundle.templates)) {
      throw new ChatError('备份文件不完整：缺少 templates 字段，已中止恢复并保留原存档。', 400)
    }
    if (!Array.isArray(bundle.art)) {
      throw new ChatError('备份文件不完整：缺少 art 字段，已中止恢复并保留原存档。', 400)
    }
    if (!bundle.prefs || typeof bundle.prefs !== 'object' || Array.isArray(bundle.prefs)) {
      throw new ChatError('备份文件不完整：缺少 prefs 配置，已中止恢复并保留原存档。', 400)
    }

    const templatesIn = bundle.templates
    const worldsIn = bundle.worlds
    const artIn = bundle.art.filter(a => a && typeof a === 'object')

    // 1. Validate quotas and decode all art BEFORE mutating any DB rows or deleting old files.
    const { textBytes: textLimit, artLimit } = quotasFor(user)
    if (artLimit && artIn.length > artLimit) {
      throw new ChatError(`备份包含 ${artIn.length} 张图片，超出账号配额上限（${artLimit} 张），未改动原有存档。`, 413)
    }
    if (textLimit) {
      const approxText = JSON.stringify({ templates: templatesIn, worlds: worldsIn }).length
      if (approxText > textLimit) {
        const mb = (textLimit / (1024 * 1024)).toFixed(1)
        throw new ChatError(`备份文本超出账号配额上限（${mb} MB），未改动原有存档。`, 413)
      }
    }
    const decodedArt = artIn.map(a => {
      if (!a.dataUrl) throw new ChatError('备份中的图片缺少数据内容，已中止恢复。', 400)
      return { meta: a, ...parseArtDataUrl(a.dataUrl) }
    })

    // 2. Stage new art binaries under fresh UUID filenames before touching existing files.
    const safeUserDir = user.userId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const userDir = join(artRoot, safeUserDir)
    if (decodedArt.length) mkdirSync(userDir, { recursive: true, mode: 0o700 })
    const stagedArt = []
    let oldArtFiles = []
    try {
      for (const item of decodedArt) {
        const artId = randomUUID()
        const fileName = `${safeUserDir}/${artId}.${item.ext}`
        writeFileSync(join(artRoot, fileName), item.buf, { mode: 0o600 })
        stagedArt.push({ artId, fileName, mime: item.mime, bytes: item.buf.length, meta: item.meta })
      }

      // 3. Execute ALL deletes and restores atomically inside ONE SQLite transaction.
      const snapshot = tx(() => {
        oldArtFiles = db.prepare('SELECT file_name FROM art_assets WHERE user_id = ?')
          .all(user.userId).map(r => r.file_name)

        db.prepare('DELETE FROM art_assets WHERE user_id = ?').run(user.userId)
        db.prepare('DELETE FROM worlds WHERE user_id = ?').run(user.userId)
        db.prepare('DELETE FROM custom_templates WHERE user_id = ?').run(user.userId)

        const worldIdMap = new Map()
        const sceneIdMap = new Map()
        const artIdMap = new Map()
        for (const item of stagedArt) {
          if (item.meta?.id) artIdMap.set(item.meta.id, item.artId)
        }
        if (bundle.prefs) savePrefs(user, bundle.prefs)
        for (const t of templatesIn) upsertTemplate(user, t)
        for (const w of worldsIn) {
          if (!w || typeof w !== 'object') throw new ChatError('备份中包含损坏的世界条目，已中止恢复。', 400)
          const oldWorldId = w.id
          const { id: _wid, ...worldRest } = w
          const scenesIn = (Array.isArray(w.scenes) ? w.scenes : []).map(s => {
            const { id: oldSceneId, ...sceneRest } = s
            const newSceneId = randomUUID()
            if (oldSceneId) sceneIdMap.set(oldSceneId, newSceneId)
            const rawMsgs = w.messagesByScene?.[oldSceneId] || []
            return {
              ...sceneRest,
              id: newSceneId,
              wallpaperId: sceneRest.wallpaperId ? (artIdMap.get(sceneRest.wallpaperId) || '') : '',
              messages: rawMsgs.map(({ id: _mid, ...msgRest }) => msgRest),
            }
          })
          const memoriesIn = (Array.isArray(w.memories) ? w.memories : []).map(m => ({
            ...m,
            sourceSceneId: m.sourceSceneId ? (sceneIdMap.get(m.sourceSceneId) || '') : '',
          }))
          const created = createWorld(user, {
            ...worldRest,
            memories: memoriesIn,
            scenes: scenesIn,
          })
          if (oldWorldId) worldIdMap.set(oldWorldId, created.id)
          if (w.activeSceneId && sceneIdMap.has(w.activeSceneId)) {
            db.prepare('UPDATE worlds SET active_scene_id = ? WHERE id = ? AND user_id = ?')
              .run(sceneIdMap.get(w.activeSceneId), created.id, user.userId)
          }
          for (const dm of (Array.isArray(w.directorMessages) ? w.directorMessages : [])) {
            appendDirectorExchange(user, created.id, {
              userContent: dm.role === 'user' ? dm.content : '',
              assistantContent: dm.role === 'assistant' ? dm.content : '',
              sceneId: sceneIdMap.get(dm.sceneId) || created.activeSceneId,
            })
          }
        }
        const ts = now()
        for (const item of stagedArt) {
          const a = item.meta
          db.prepare(`
            INSERT INTO art_assets (id, user_id, world_id, scene_id, owner_id, at_seq, prompt, size, star, mime, file_name, bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            item.artId, user.userId,
            worldIdMap.get(a.worldId) || '',
            sceneIdMap.get(a.sceneId) || '',
            cleanStr(a.ownerId, 64),
            Math.max(0, Math.floor(Number(a.atSeq) || 0)),
            cleanStr(a.prompt, 5500),
            cleanStr(a.size, 24, '1536x1024'),
            a.star ? 1 : 0,
            item.mime,
            item.fileName,
            item.bytes,
            Number(a.time) || ts,
          )
        }
        return getSyncSnapshot(user)
      })

      // 4. Only unlink old art files AFTER SQLite COMMIT succeeds!
      for (const fileName of oldArtFiles) {
        try { unlinkSync(join(artRoot, fileName)) } catch { /* ignore */ }
      }
      return { restored: true, snapshot }
    } catch (err) {
      // Clean up any newly staged files on failure; original DB & files remain untouched!
      for (const item of stagedArt) {
        try { unlinkSync(join(artRoot, item.fileName)) } catch { /* ignore */ }
      }
      throw err
    }
  }

  function close() {
    try { db.close() } catch { /* ignore */ }
  }

  return {
    quotasFor,
    usageFor,
    getPrefs,
    savePrefs,
    listTemplates,
    upsertTemplate,
    deleteTemplate,
    listWorldSummaries,
    getWorld,
    createWorld,
    importWorldPack,
    deleteWorld,
    applyWorldOps,
    commitTurn,
    undoLastTurn,
    replaceLastAssistant,
    restoreLastVersion,
    appendDirectorExchange,
    clearDirectorHistory,
    listAgentMessages,
    appendAgentExchange,
    updateAgentProposalStatus,
    clearAgentHistory,
    saveArt,
    listArt,
    updateArt,
    deleteArt,
    readArtBinary,
    readArtDataUrl,
    getSyncSnapshot,
    migrateLegacyBundle,
    exportBackup,
    importBackup,
    close,
  }
}
