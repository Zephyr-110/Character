import React, { useMemo, useState } from 'react'
import {
  BookOpen, Brain, Check, Clock3, Copy, Crown, Earth, HeartHandshake, Lock, LockOpen,
  MapPin, Plus, RotateCcw, SlidersHorizontal, Sparkles, Trash2, Upload, UserPlus, UsersRound,
} from 'lucide-react'
import { CancelButton, Dialog } from './dialogs'
import { IconBtn, Portrait } from './discover'
import { roster } from './characters'
import { WORLD_IMPORT_PROMPT_TEMPLATE } from '../world-import.mjs'
import { applyClockPreset, formatClock } from '../world-clock.mjs'
import { applyServerWorldOps, createServerWorld, importServerWorldPack } from './world-api'
import { compressWorld, splitTurns, worldCompressionRange } from './story'

const SCOPE_LABELS = {
  world_fact: '世界常识',
  event: '经历事件',
  character_belief: '印象/传闻',
  promise: '约定/待办',
  user_pref: '玩家习惯',
  secret: '秘密',
}

export function CreateWorldDialog({ characters, close, onCreated }) {
  const [name, setName] = useState('')
  const [genre, setGenre] = useState('现代日常')
  const [premise, setPremise] = useState('')
  const [rules, setRules] = useState('')
  const [playerIdentity, setPlayerIdentity] = useState('')
  const [playerBackground, setPlayerBackground] = useState('')
  const [sceneTitle, setSceneTitle] = useState('客厅')
  const [sceneDesc, setSceneDesc] = useState('')
  const [selectedIds, setSelectedIds] = useState([])
  const [customName, setCustomName] = useState('')
  const [customSub, setCustomSub] = useState('')
  const [customPersona, setCustomPersona] = useState('')
  const [customGreeting, setCustomGreeting] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const toggleId = id => setSelectedIds(old => old.includes(id) ? old.filter(x => x !== id) : old.length < 8 ? [...old, id] : old)

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const cast = selectedIds
      .map(id => characters.find(c => c.id === id))
      .filter(Boolean)
      .map(c => ({
        templateId: c.id,
        name: c.name,
        subtitle: c.subtitle || '',
        image: c.image,
        position: c.position,
        appearance: c.appearance || '',
        persona: c.persona,
        greeting: c.greeting || '',
      }))
    if (customName.trim()) {
      cast.unshift({
        name: customName.trim(),
        subtitle: customSub.trim(),
        persona: customPersona.trim() || `${customName.trim()}，${customSub.trim() || '世界中的重要人物'}。`,
        greeting: customGreeting.trim(),
        image: roster[0].image,
      })
    }
    if (!cast.length) {
      setError('请至少选择一位已有角色，或填写一位新建人物。')
      return
    }
    setBusy(true); setError('')
    try {
      const openingMsgs = cast[0]?.greeting
        ? [{ role: 'assistant', author: cast[0].name, speaker: cast[0].name, content: cast[0].greeting, opening: true }]
        : []
      const world = await createServerWorld({
        name: name.trim() || `${cast[0].name}的世界`,
        genre: genre.trim() || '自由世界',
        premise: premise.trim(),
        rules: rules.trim(),
        playerProfile: {
          identity: playerIdentity.trim(),
          background: playerBackground.trim(),
        },
        characters: cast,
        scenes: [{
          title: sceneTitle.trim() || '主场景',
          location: sceneTitle.trim() || '主场景',
          description: sceneDesc.trim(),
          kind: 'dynamic',
          present: cast.map(c => c.name),
          messages: openingMsgs,
        }],
      })
      onCreated(world)
      close()
    } catch (err) {
      setError(err.message || '创建世界失败。')
      setBusy(false)
    }
  }

  return <Dialog title="创建新世界" dirty={Boolean(name || premise || customName || selectedIds.length)} close={close} className="world-modal">
    <form onSubmit={submit} className="world-form">
      <div className="form-row">
        <label>世界名称<input required maxLength={60} placeholder="例如：城南老宅的一家人" value={name} onChange={e => setName(e.target.value)}/></label>
        <label>题材分类<input maxLength={24} placeholder="现代日常 / 奇幻 / 古代" value={genre} onChange={e => setGenre(e.target.value)}/></label>
      </div>
      <label>世界观与背景设定<textarea rows={3} maxLength={3000} placeholder="时代、地点、生活氛围、核心设定…" value={premise} onChange={e => setPremise(e.target.value)}/></label>
      <label>世界规则（可选）<input maxLength={600} placeholder="例如：普通现代现实，无超自然能力" value={rules} onChange={e => setRules(e.target.value)}/></label>
      <div className="form-row">
        <label>你的身份（可选）<input maxLength={160} placeholder="例如：刚毕业回家的弟弟" value={playerIdentity} onChange={e => setPlayerIdentity(e.target.value)}/></label>
        <label>初始场景名<input maxLength={40} placeholder="例如：客厅 / 卧室 / 咖啡馆" value={sceneTitle} onChange={e => setSceneTitle(e.target.value)}/></label>
      </div>
      <label>玩家背景补充（可选）<input maxLength={400} placeholder="外貌、习惯、目前状态…" value={playerBackground} onChange={e => setPlayerBackground(e.target.value)}/></label>
      <label>初始场景描述（可选）<input maxLength={400} placeholder="此刻环境、大家正在做什么…" value={sceneDesc} onChange={e => setSceneDesc(e.target.value)}/></label>

      <details className="pref-section" open>
        <summary><span>快速新建一位人物（可选）</span><small>{customName.trim() || '不填则直接从下方选角'}</small></summary>
        <div className="form-row">
          <label>人物名<input maxLength={30} placeholder="例如：姐姐" value={customName} onChange={e => setCustomName(e.target.value)}/></label>
          <label>身份简介<input maxLength={48} placeholder="例如：嘴硬心软的大姐" value={customSub} onChange={e => setCustomSub(e.target.value)}/></label>
        </div>
        <label>性格与设定<textarea rows={2} maxLength={2400} placeholder="性格特点、说话习惯、生活圈…" value={customPersona} onChange={e => setCustomPersona(e.target.value)}/></label>
        <label>开场白（可选）<input maxLength={500} placeholder="TA 说的第一句话…" value={customGreeting} onChange={e => setCustomGreeting(e.target.value)}/></label>
      </details>

      <div className="world-pick-cast">
        <h3>或从角色库导入模板（不携带其他世界记忆）<small>已选 {selectedIds.length}</small></h3>
        <div className="cast-chip-grid">
          {characters.slice(0, 24).map(c => {
            const on = selectedIds.includes(c.id)
            return <button key={c.id} type="button" className={`cast-chip ${on ? 'active' : ''}`} onClick={() => toggleId(c.id)}>
              <Portrait c={c}/><span>{c.name}</span>{on && <Check size={14}/>}
            </button>
          })}
        </div>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <CancelButton close={close}/>
        <button className="primary" disabled={busy}>{busy ? '创建中…' : '创建并进入世界'}</button>
      </div>
    </form>
  </Dialog>
}

export function ImportWorldDialog({ close, onImported }) {
  const [text, setText] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(WORLD_IMPORT_PROMPT_TEMPLATE)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setError('复制失败，请手动全选模板复制。')
    }
  }

  async function submit(e) {
    e.preventDefault()
    if (busy || !text.trim()) return
    setBusy(true); setError('')
    try {
      const world = await importServerWorldPack(text.trim())
      onImported(world)
      close()
    } catch (err) {
      setError(err.message || '导入解析失败，请检查模板格式。')
      setBusy(false)
    }
  }

  return <Dialog title="批量导入世界设定包" dirty={!!text.trim()} close={close} className="world-modal">
    <form onSubmit={submit} className="world-form">
      <p className="tip">支持直接在其他 AI 工具中生成完整的世界观、人物、人物关系、初始记忆与初始场景，粘贴 JSON 或 Markdown 模板即可一键建档。</p>
      <div className="inline-actions">
        <button type="button" className="secondary" onClick={copyPrompt}>
          {copied ? <Check size={15}/> : <Copy size={15}/>}{copied ? '已复制外部 AI 提示词模板' : '复制外部 AI 生成模板'}
        </button>
        <button type="button" className="text-btn" onClick={() => setText(WORLD_IMPORT_PROMPT_TEMPLATE.slice(WORLD_IMPORT_PROMPT_TEMPLATE.indexOf('# ')))}>
          填入示例模板
        </button>
      </div>
      <label>粘贴世界设定内容（JSON 或 Markdown）
        <textarea rows={12} required value={text} onChange={e => setText(e.target.value)}
          placeholder="# 世界名称&#10;例如：城南老院的一家人&#10;&#10;## 人物&#10;### 姐姐 | 嘴硬心软的亲姐姐 | 主角&#10;..." />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <CancelButton close={close}/>
        <button className="primary" disabled={busy || !text.trim()}><Upload size={15}/>{busy ? '导入中…' : '导入并创建世界'}</button>
      </div>
    </form>
  </Dialog>
}

export function ImportRoleToWorldDialog({ character, worlds, close, onImported }) {
  const [worldId, setWorldId] = useState(worlds[0]?.id || '')
  const [enterScene, setEnterScene] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (!worldId || busy) return
    setBusy(true); setError('')
    try {
      const targetSummary = worlds.find(w => w.id === worldId)
      const res = await applyServerWorldOps(worldId, [{
        op: 'upsert_character',
        summary: `导入角色模板「${character.name}」`,
        data: {
          templateId: character.id,
          name: character.name,
          subtitle: character.subtitle || '',
          image: character.image,
          position: character.position,
          appearance: character.appearance || '',
          persona: character.persona,
          greeting: character.greeting || '',
          ...(enterScene && targetSummary?.activeSceneId ? { addToSceneId: targetSummary.activeSceneId } : {}),
        },
      }])
      onImported(res.world)
      close()
    } catch (err) {
      setError(err.message || '导入角色失败。')
      setBusy(false)
    }
  }

  return <Dialog title={`导入「${character.name}」到已有世界`} close={close}>
    <form onSubmit={submit} className="world-form">
      <p className="tip">仅复制角色的基础设定与形象，绝不携带其他世界的记忆、关系与剧情。</p>
      {!worlds.length ? <p className="tip">你还没有已创建的世界，请先开启一段对话或创建一个世界。</p> : <>
        <label>选择目标世界
          <select value={worldId} onChange={e => setWorldId(e.target.value)}>
            {worlds.map(w => <option key={w.id} value={w.id}>{w.name}（{w.characterCount} 位人物 · {w.clock?.label}）</option>)}
          </select>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={enterScene} onChange={e => setEnterScene(e.target.checked)}/>
          导入后立即加入该世界的当前场景
        </label>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <CancelButton close={close}/>
        {worlds.length > 0 && <button className="primary" disabled={busy}><UserPlus size={15}/>{busy ? '导入中…' : '确认导入'}</button>}
      </div>
    </form>
  </Dialog>
}

export function WorldClockDialog({ world, scene, onApplied, close }) {
  const [clock, setClock] = useState(world.clock)
  const [autoAdvance, setAutoAdvance] = useState(scene?.settings?.autoAdvance ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const dateVal = `${String(clock.year).padStart(4, '0')}-${String(clock.month).padStart(2, '0')}-${String(clock.day).padStart(2, '0')}`
  const timeVal = `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`

  async function save(nextClock = clock, nextAuto = autoAdvance) {
    if (busy) return
    setBusy(true); setError('')
    try {
      const ops = [{ op: 'set_clock', summary: `调整时间为 ${formatClock(nextClock)}`, data: nextClock }]
      if (scene && nextAuto !== (scene.settings?.autoAdvance ?? true)) {
        ops.push({ op: 'update_scene', summary: nextAuto ? '开启自动推进时间' : '关闭自动推进时间', data: { sceneId: scene.id, settings: { autoAdvance: nextAuto } } })
      }
      const res = await applyServerWorldOps(world.id, ops, world.revision)
      onApplied(res.world)
      close()
    } catch (err) {
      setError(err.message || '更新时间失败。')
      setBusy(false)
    }
  }

  const dirty = busy
    || formatClock(clock) !== formatClock(world.clock)
    || autoAdvance !== (scene?.settings?.autoAdvance ?? true)

  return <Dialog title="世界时钟" dirty={dirty} close={close}>
    <div className="world-form">
      <div className="clock-hero">
        <Clock3 size={20}/>
        <strong>{formatClock(clock)}</strong>
      </div>
      <div className="preset-chips" role="group" aria-label="快捷推进时间">
        {[
          ['+15分钟', '+15m'],
          ['+1小时', '+1h'],
          ['傍晚', 'evening'],
          ['深夜', 'night'],
          ['次日早上', 'next_morning'],
          ['明天此时', '+1d'],
        ].map(([label, preset]) => (
          <button key={preset} type="button" onClick={() => setClock(cur => applyClockPreset(cur, preset))}>{label}</button>
        ))}
      </div>
      <div className="form-row">
        <label>日期<input type="date" value={dateVal} onChange={e => {
          const [y, m, d] = e.target.value.split('-').map(Number)
          if (y && m && d) setClock(c => ({ ...c, year: y, month: m, day: d }))
        }}/></label>
        <label>时间<input type="time" value={timeVal} onChange={e => {
          const [h, m] = e.target.value.split(':').map(Number)
          if (Number.isFinite(h) && Number.isFinite(m)) setClock(c => ({ ...c, hour: h, minute: m }))
        }}/></label>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={autoAdvance} onChange={e => setAutoAdvance(e.target.checked)}/>
        随对话与剧情行为自动合理推进时间（离线或旁聊时绝不流逝）
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <CancelButton disabled={busy} close={close}/>
        <button type="button" className="primary" disabled={busy} onClick={() => save()}>{busy ? '保存中…' : '保存时间'}</button>
      </div>
    </div>
  </Dialog>
}

export function ConfigMenuDialog({ world, scene, onApplied, close }) {
  const [tab, setTab] = useState('scene')
  const [sceneCfg, setSceneCfg] = useState(() => ({ ...scene.settings }))
  const [tempDir, setTempDir] = useState(scene.tempDirection || '')
  const presentChars = useMemo(
    () => world.characters.filter(c => scene.presentIds.includes(c.id)),
    [world.characters, scene.presentIds],
  )
  const [charId, setCharId] = useState(presentChars[0]?.id || world.characters[0]?.id || '')
  const activeChar = world.characters.find(c => c.id === charId)
  const [charCfg, setCharCfg] = useState(() => ({ ...(activeChar?.config || {}) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function pickChar(nextId) {
    setCharId(nextId)
    const found = world.characters.find(c => c.id === nextId)
    setCharCfg({ ...(found?.config || {}) })
  }

  async function save() {
    if (busy) return
    setBusy(true); setError('')
    try {
      const ops = []
      if (tab === 'scene') {
        ops.push({
          op: 'update_scene',
          summary: '更新场景运行配置',
          data: { sceneId: scene.id, settings: sceneCfg, tempDirection: tempDir.trim() },
        })
      } else if (activeChar) {
        ops.push({
          op: 'upsert_character',
          summary: `更新「${activeChar.name}」扮演配置`,
          data: { id: activeChar.id, config: charCfg },
        })
      }
      const res = await applyServerWorldOps(world.id, ops, world.revision)
      onApplied(res.world)
      close()
    } catch (err) {
      setError(err.message || '保存配置失败。')
      setBusy(false)
    }
  }

  const dirty = busy
    || JSON.stringify(sceneCfg) !== JSON.stringify(scene.settings)
    || tempDir !== (scene.tempDirection || '')
    || (Boolean(activeChar) && JSON.stringify(charCfg) !== JSON.stringify(activeChar.config || {}))

  return <Dialog title="运行与扮演配置" dirty={dirty} close={close} className="world-modal">
    <div className="studio-tabs">
      <button type="button" aria-pressed={tab === 'scene'} onClick={() => setTab('scene')}><MapPin size={15}/>场景配置</button>
      <button type="button" aria-pressed={tab === 'character'} onClick={() => setTab('character')}><SlidersHorizontal size={15}/>人物配置</button>
    </div>

    {tab === 'scene' ? <div className="world-form">
      <label className="toggle">
        <input type="checkbox" checked={!!sceneCfg.autoAdvance} onChange={e => setSceneCfg(s => ({ ...s, autoAdvance: e.target.checked }))}/>
        自动推进世界时间与剧情转场
      </label>
      <label className="toggle">
        <input type="checkbox" checked={!!sceneCfg.soloMode} onChange={e => setSceneCfg(s => ({ ...s, soloMode: e.target.checked }))}/>
        独处模式（锁定不被其他人物打扰）
      </label>
      <label className="toggle">
        <input type="checkbox" disabled={!!sceneCfg.soloMode} checked={!sceneCfg.soloMode && !!sceneCfg.allowEntryLeave} onChange={e => setSceneCfg(s => ({ ...s, allowEntryLeave: e.target.checked }))}/>
        允许世界内已有角色在剧情中自然进入或离开场景
      </label>
      <label className="toggle">
        <input type="checkbox" disabled={!!sceneCfg.soloMode} checked={!sceneCfg.soloMode && !!sceneCfg.allowNpcSpawn} onChange={e => setSceneCfg(s => ({ ...s, allowNpcSpawn: e.target.checked }))}/>
        允许剧情需要时临时生成持久化 NPC
      </label>
      <div className="form-row">
        <label>多人默认发言模式
          <select value={sceneCfg.speechMode || 'smart'} onChange={e => setSceneCfg(s => ({ ...s, speechMode: e.target.value }))}>
            <option value="smart">智能调度（最自然，按需发言）</option>
            <option value="ensemble">同屏省费（无秘密冲突时 1 次调用）</option>
            <option value="all">全员轮流发言</option>
          </select>
        </label>
        <label>每轮最多发言人数
          <select value={sceneCfg.maxSpeakers || 2} onChange={e => setSceneCfg(s => ({ ...s, maxSpeakers: Number(e.target.value) }))}>
            {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} 位</option>)}
          </select>
        </label>
      </div>
      <label>本场额外要求（长期作用于该场景）
        <textarea rows={2} maxLength={500} placeholder="例如：饭桌气氛轻松日常，大家随意插嘴。" value={sceneCfg.extraPrompt || ''} onChange={e => setSceneCfg(s => ({ ...s, extraPrompt: e.target.value }))}/>
      </label>
      <label>本场临时演出指引（随时可改或清空）
        <input maxLength={400} placeholder="例如：接下来妈妈准备敲门进来看看。" value={tempDir} onChange={e => setTempDir(e.target.value)}/>
      </label>
    </div> : <div className="world-form">
      <label>选择人物
        <select value={charId} onChange={e => pickChar(e.target.value)}>
          {world.characters.map(c => <option key={c.id} value={c.id}>{c.name}{scene.presentIds.includes(c.id) ? '（当前在场）' : ''}{c.kind === 'npc' ? ' · NPC' : ''}</option>)}
        </select>
      </label>
      {activeChar && <>
        <div className="form-row">
          <label>回复长度
            <select value={charCfg.replyLength || 'medium'} onChange={e => setCharCfg(c => ({ ...c, replyLength: e.target.value }))}>
              <option value="short">偏简短（1–2句）</option>
              <option value="medium">适中自然</option>
              <option value="long">展开更充分</option>
            </select>
          </label>
          <label>动作描写频率
            <select value={charCfg.actionFreq || 'normal'} onChange={e => setCharCfg(c => ({ ...c, actionFreq: e.target.value }))}>
              <option value="none">关闭动作（纯台词）</option>
              <option value="rare">极少动作</option>
              <option value="normal">自然适度</option>
              <option value="rich">更注重细节动作</option>
            </select>
          </label>
        </div>
        <div className="form-row">
          <label>主动发言倾向
            <select value={charCfg.proactivity || 'medium'} onChange={e => setCharCfg(c => ({ ...c, proactivity: e.target.value }))}>
              <option value="low">偏被动慢热</option>
              <option value="medium">自然随性</option>
              <option value="high">更爱主动接话</option>
            </select>
          </label>
          <label>即兴补充程度
            <select value={charCfg.improv || 'medium'} onChange={e => setCharCfg(c => ({ ...c, improv: e.target.value }))}>
              <option value="low">严谨保守</option>
              <option value="medium">适度生活细节</option>
              <option value="high">积极丰富日常细节</option>
            </select>
          </label>
        </div>
        <label className="toggle">
          <input type="checkbox" checked={charCfg.allowThoughts !== false} onChange={e => setCharCfg(c => ({ ...c, allowThoughts: e.target.checked }))}/>
          允许生成少量 〔角色心声〕（仅读者可见，绝不泄露给其他角色）
        </label>
        <label className="toggle">
          <input type="checkbox" checked={!!charCfg.multiBubble} onChange={e => setCharCfg(c => ({ ...c, multiBubble: e.target.checked }))}/>
          允许短聊时连续发送多条短气泡
        </label>
        <label>自定义额外扮演要求
          <textarea rows={2} maxLength={600} placeholder="例如：少说大道理，回复像微信聊天一样利落。" value={charCfg.customPrompt || ''} onChange={e => setCharCfg(c => ({ ...c, customPrompt: e.target.value }))}/>
        </label>
      </>}
    </div>}

    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      <CancelButton disabled={busy} close={close}/>
      <button type="button" className="primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存配置'}</button>
    </div>
  </Dialog>
}

export function WorldStudioDialog({ world, scene, data, characters: libraryChars, initialTab = 'cast', onApplied, onSwitchScene, settings, close }) {
  const [tab, setTab] = useState(initialTab)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [okMsg, setOkMsg] = useState('')

  // World lore state
  const [wName, setWName] = useState(world.name)
  const [wGenre, setWGenre] = useState(world.genre || '自由世界')
  const [wPremise, setWPremise] = useState(world.premise || '')
  const [wRules, setWRules] = useState(world.rules || '')
  const [wDir, setWDir] = useState(world.directorNotes || '')
  const [pp, setPp] = useState(() => ({
    identity: world.playerProfile?.identity || '',
    appearance: world.playerProfile?.appearance || '',
    background: world.playerProfile?.background || '',
    abilities: world.playerProfile?.abilities || '',
  }))

  // Cast editor state
  const [editingChar, setEditingChar] = useState(null)
  const [showImportTpl, setShowImportTpl] = useState(false)

  // Relation draft
  const [relFrom, setRelFrom] = useState(world.characters[0]?.id || 'player')
  const [relTo, setRelTo] = useState('player')
  const [relLabel, setRelLabel] = useState('')
  const [relAtt, setRelAtt] = useState('')
  const [relAff, setRelAff] = useState(55)

  // Memory draft & filter
  const [memFilter, setMemFilter] = useState('all')
  const [memScope, setMemScope] = useState('event')
  const [memContent, setMemContent] = useState('')
  const [memAllKnow, setMemAllKnow] = useState(true)
  const [memKnowers, setMemKnowers] = useState([])
  const [memLocked, setMemLocked] = useState(false)

  // New scene draft
  const [newSceneTitle, setNewSceneTitle] = useState('')
  const [newSceneKind, setNewSceneKind] = useState('fixed')
  const [newSceneDesc, setNewSceneDesc] = useState('')

  const charById = useMemo(() => new Map(world.characters.map(c => [c.id, c])), [world.characters])
  const partyName = id => id === 'player' ? (data.nickname || '玩家') : (charById.get(id)?.name || id)

  async function runOps(label, ops) {
    if (busy) return
    setBusy(label); setError(''); setOkMsg('')
    try {
      const res = await applyServerWorldOps(world.id, ops, world.revision)
      onApplied(res.world)
      setOkMsg(res.applied.join('；'))
      return res.world
    } catch (err) {
      setError(err.message || '保存失败。')
    } finally { setBusy('') }
  }

  async function runCompressNow() {
    if (!(data.memoryProvider || data.provider)) { settings?.(); return }
    const msgs = world.messagesByScene[scene.id] || []
    const range = worldCompressionRange(scene, msgs, data, { manual: true })
    if (!range) {
      setError(scene.lastUndoableTurnId ? '当前最新一轮仍可撤回，暂不纳入压缩（再聊一轮后即可归档前面轮次）。' : '当前没有足够的新对话轮次可压缩归档。')
      return
    }
    setBusy('正在压缩记忆并整理知情范围…'); setError(''); setOkMsg('')
    try {
      const ctl = new AbortController()
      const ops = await compressWorld(world, scene, range, msgs, data, ctl.signal)
      const res = await applyServerWorldOps(world.id, ops, world.revision)
      onApplied(res.world)
      setOkMsg(`已完成归档（已覆盖至第 ${range[1]} 条消息，跳过当前可撤回轮次）。`)
    } catch (err) {
      setError(err.message || '压缩失败。')
    } finally { setBusy('') }
  }

  const filteredMems = useMemo(() =>
    world.memories.filter(m => memFilter === 'all' || m.scope === memFilter),
  [world.memories, memFilter])

  const msgs = world.messagesByScene[scene.id] || []
  const unarchivedTurns = useMemo(() => splitTurns(msgs, scene.summaryThrough || 0).filter(t => t.completed).length, [msgs, scene.summaryThrough])
  const canCompress = Boolean(worldCompressionRange(scene, msgs, data, { manual: true }))

  const dirty = Boolean(
    busy
    || editingChar
    || memContent.trim()
    || relLabel.trim()
    || relAtt.trim()
    || newSceneTitle.trim()
    || newSceneDesc.trim()
    || wName !== world.name
    || wGenre !== (world.genre || '自由世界')
    || wPremise !== (world.premise || '')
    || wRules !== (world.rules || '')
    || wDir !== (world.directorNotes || '')
    || pp.identity !== (world.playerProfile?.identity || '')
    || pp.appearance !== (world.playerProfile?.appearance || '')
    || pp.background !== (world.playerProfile?.background || '')
    || pp.abilities !== (world.playerProfile?.abilities || ''),
  )

  return <Dialog title={`世界管理 · ${world.name}`} dirty={dirty} close={close} className="world-modal world-studio">
    <div className="studio-tabs">
      {[
        ['cast', UsersRound, `人物志 (${world.characters.length})`],
        ['memories', Brain, `记忆 (${world.memories.length})`],
        ['relations', HeartHandshake, `关系 (${world.relations.length})`],
        ['scenes', MapPin, `场景 (${world.scenes.length})`],
        ['lore', Earth, '世界与玩家'],
      ].map(([id, Icon, label]) => (
        <button key={id} type="button" aria-pressed={tab === id} onClick={() => { setTab(id); setError(''); setOkMsg('') }}>
          <Icon size={15}/>{label}
        </button>
      ))}
    </div>

    {busy && <div className="running" role="status"><Sparkles size={15}/>{busy}</div>}
    {error && <p className="error" role="alert">{error}</p>}
    {okMsg && <p className="ok-note" role="status">{okMsg}</p>}

    {tab === 'cast' && <div className="world-form">
      <div className="inline-actions">
        <button type="button" className="secondary" onClick={() => setEditingChar({ name: '', subtitle: '', kind: 'main', appearance: '', persona: '', greeting: '', activity: '', image: roster[0].image, voiceSamples: [] })}>
          <Plus size={15}/>新建人物
        </button>
        <button type="button" className="secondary" onClick={() => setShowImportTpl(v => !v)}>
          <UserPlus size={15}/>从角色库导入模板
        </button>
      </div>

      {showImportTpl && <div className="sub-card">
        <p className="tip">点击导入角色模板到本世界（不携带其他世界的记忆与对话）：</p>
        <div className="cast-chip-grid">
          {libraryChars.map(c => <button key={c.id} type="button" className="cast-chip" disabled={!!busy} onClick={async () => {
            await runOps('导入人物…', [{
              op: 'upsert_character',
              summary: `导入人物「${c.name}」`,
              data: {
                templateId: c.id, name: c.name, subtitle: c.subtitle, image: c.image,
                position: c.position, appearance: c.appearance, persona: c.persona, greeting: c.greeting,
                addToSceneId: scene.id,
              },
            }])
            setShowImportTpl(false)
          }}><Portrait c={c}/><span>{c.name}</span></button>)}
        </div>
      </div>}

      {editingChar && <div className="sub-card">
        <div className="form-row">
          <label>人物名称<input maxLength={30} value={editingChar.name} onChange={e => setEditingChar(c => ({ ...c, name: e.target.value }))}/></label>
          <label>定位
            <select value={editingChar.kind} onChange={e => setEditingChar(c => ({ ...c, kind: e.target.value }))}>
              <option value="main">主要角色</option>
              <option value="npc">NPC</option>
            </select>
          </label>
        </div>
        <div className="form-row">
          <label>身份简介<input maxLength={48} value={editingChar.subtitle || ''} onChange={e => setEditingChar(c => ({ ...c, subtitle: e.target.value }))}/></label>
          <label>眼下正在做什么<input maxLength={140} placeholder="例如：在厨房切菜 / 赶PPT" value={editingChar.activity || ''} onChange={e => setEditingChar(c => ({ ...c, activity: e.target.value }))}/></label>
        </div>
        <label>外观特征（绘图参考）<input maxLength={200} value={editingChar.appearance || ''} onChange={e => setEditingChar(c => ({ ...c, appearance: e.target.value }))}/></label>
        <label>人设与背景<textarea rows={4} maxLength={2400} value={editingChar.persona || ''} onChange={e => setEditingChar(c => ({ ...c, persona: e.target.value }))}/></label>
        <label>说话口癖参考（用中文分号；分隔）<input maxLength={400} placeholder="少贫嘴；先洗手去" value={(editingChar.voiceSamples || []).join('；')} onChange={e => setEditingChar(c => ({ ...c, voiceSamples: e.target.value.split(/[;；]/).map(s => s.trim()).filter(Boolean) }))}/></label>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setEditingChar(null)}>取消</button>
          <button type="button" className="primary" disabled={!!busy || !editingChar.name.trim()} onClick={async () => {
            const updated = await runOps('保存人物…', [{
              op: 'upsert_character',
              data: { ...editingChar, addToSceneId: editingChar.id ? undefined : scene.id },
            }])
            if (updated) setEditingChar(null)
          }}>保存人物</button>
        </div>
      </div>}

      <div className="roster-list">
        {world.characters.map(c => {
          const present = scene.presentIds.includes(c.id)
          return <div key={c.id} className="roster-card">
            <Portrait c={c}/>
            <div className="roster-info">
              <strong>
                {c.name}
                <span className={`pill ${c.kind === 'npc' ? '' : 'ok'}`}>{c.kind === 'npc' ? 'NPC' : '主角'}</span>
                {present && <span className="pill ok">当前在场</span>}
              </strong>
              <small>{c.subtitle || c.persona.slice(0, 60)}</small>
              {c.activity && <small>正在：{c.activity}</small>}
            </div>
            <div className="roster-actions">
              <button type="button" className="text-btn" disabled={!!busy} onClick={() => runOps('调整在场…', [{
                op: 'move_characters',
                summary: present ? `让${c.name}离开当前场景` : `让${c.name}进入当前场景`,
                data: { sceneId: scene.id, ...(present ? { leave: [c.id] } : { enter: [c.id] }) },
              }])}>{present ? '离场' : '拉入'}</button>
              {c.kind === 'npc' && <button type="button" className="text-btn" disabled={!!busy} onClick={() => runOps('升格为主角…', [{ op: 'promote_npc', data: { id: c.id } }])}><Crown size={14}/>升格</button>}
              <button type="button" className="text-btn" onClick={() => setEditingChar({ ...c })}>编辑</button>
              <IconBtn label={`删除${c.name}`} disabled={!!busy} onClick={() => {
                if (window.confirm(`确定从当前世界永久删除人物「${c.name}」吗？其相关关系也会一并移除。`)) {
                  runOps('删除人物…', [{ op: 'delete_character', data: { id: c.id } }])
                }
              }}><Trash2 size={15}/></IconBtn>
            </div>
          </div>
        })}
      </div>
    </div>}

    {tab === 'memories' && <div className="world-form">
      <div className="summary-head">
        <span>已归档 {scene.summaryThrough || 0} / {msgs.length} 条 · 未归档 {unarchivedTurns} 轮</span>
        <button type="button" className="text-btn" disabled={!!busy || !canCompress} onClick={runCompressNow}
          title={!canCompress && scene.lastUndoableTurnId ? '最新一轮仍可撤回，暂不纳入压缩' : undefined}>
          <Sparkles size={14}/>立即压缩归档
        </button>
      </div>
      {scene.summary && <div className="sub-card"><strong>本场景前情提要</strong><p className="tip">{scene.summary}</p></div>}

      <div className="sub-card">
        <div className="form-row">
          <label>记忆类型
            <select value={memScope} onChange={e => setMemScope(e.target.value)}>
              {Object.entries(SCOPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="toggle" style={{ alignSelf: 'end' }}>
            <input type="checkbox" checked={memLocked} onChange={e => setMemLocked(e.target.checked)}/>
            锁定（长期携带）
          </label>
        </div>
        <label>记忆内容<textarea rows={2} maxLength={300} placeholder="客观事实、约定、偏好或秘密…" value={memContent} onChange={e => setMemContent(e.target.value)}/></label>
        <div className="knower-picker">
          <label className="toggle"><input type="checkbox" checked={memAllKnow} onChange={e => setMemAllKnow(e.target.checked)}/>全员知晓（取消后可指定仅部分人物知情）</label>
          {!memAllKnow && <>
            <div className="preset-chips">
              {world.characters.map(c => {
                const on = memKnowers.includes(c.id)
                return <button key={c.id} type="button" className={on ? 'active' : ''} onClick={() => setMemKnowers(old => on ? old.filter(x => x !== c.id) : [...old, c.id])}>{c.name}</button>
              })}
            </div>
            {!memKnowers.length && <p className="tip">当前未选择任何角色：这条记忆将保存为「无人知晓」，所有角色均无法看到。</p>}
          </>}
        </div>
        <div className="inline-actions">
          <button type="button" className="primary" disabled={!!busy || !memContent.trim()} onClick={async () => {
            const updated = await runOps('添加记忆…', [{
              op: 'upsert_memory',
              data: {
                scope: memScope,
                origin: 'manual',
                content: memContent.trim(),
                knowers: memAllKnow ? ['*'] : memKnowers,
                locked: memLocked,
              },
            }])
            if (updated) setMemContent('')
          }}><Plus size={15}/>写入记忆</button>
        </div>
      </div>

      <div className="preset-chips">
        <button type="button" className={memFilter === 'all' ? 'active' : ''} onClick={() => setMemFilter('all')}>全部 ({world.memories.length})</button>
        {Object.entries(SCOPE_LABELS).map(([k, v]) => <button key={k} type="button" className={memFilter === k ? 'active' : ''} onClick={() => setMemFilter(k)}>{v}</button>)}
      </div>

      <div className="memory-list">
        {!filteredMems.length && <p className="tip">暂无此分类记忆。</p>}
        {filteredMems.map(m => <div key={m.id} className="memory-item">
          <div className="memory-meta">
            <span className="pill">{SCOPE_LABELS[m.scope] || m.scope}</span>
            <span className="pill ok">知情：{m.knowers?.includes('*') ? '全员' : (m.knowers?.length ? m.knowers.map(partyName).join('、') : '无人')}</span>
            <div className="row-tools">
              <IconBtn label={m.locked ? '取消锁定' : '锁定记忆'} onClick={() => runOps('更新锁定…', [{
                op: 'upsert_memory', data: { id: m.id, scope: m.scope, origin: m.origin, content: m.content, knowers: m.knowers, beliefs: m.beliefs, locked: !m.locked },
              }])}>{m.locked ? <Lock size={14}/> : <LockOpen size={14}/>}</IconBtn>
              <IconBtn label="删除记忆" onClick={() => runOps('删除记忆…', [{ op: 'delete_memory', data: { id: m.id } }])}><Trash2 size={14}/></IconBtn>
            </div>
          </div>
          <p>{m.content}</p>
          {m.beliefs && Object.keys(m.beliefs).length > 0 && <div className="belief-list">
            {Object.entries(m.beliefs).map(([cid, view]) => <small key={cid}><b>{partyName(cid)}的看法：</b>{view}</small>)}
          </div>}
        </div>)}
      </div>
    </div>}

    {tab === 'relations' && <div className="world-form">
      <div className="sub-card">
        <div className="form-row">
          <label>人物 A
            <select value={relFrom} onChange={e => setRelFrom(e.target.value)}>
              <option value="player">玩家（{data.nickname}）</option>
              {world.characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>对 人物 B
            <select value={relTo} onChange={e => setRelTo(e.target.value)}>
              <option value="player">玩家（{data.nickname}）</option>
              {world.characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <div className="form-row">
          <label>关系称谓<input maxLength={30} placeholder="例如：姐弟 / 大学室友" value={relLabel} onChange={e => setRelLabel(e.target.value)}/></label>
          <label>好感 {relAff}<input type="range" min="0" max="100" value={relAff} onChange={e => setRelAff(Number(e.target.value))}/></label>
        </div>
        <label>当前态度与状态<input maxLength={200} placeholder="例如：嘴硬心软，最近觉得对方总熬夜" value={relAtt} onChange={e => setRelAtt(e.target.value)}/></label>
        <button type="button" className="primary" disabled={!!busy || relFrom === relTo} onClick={async () => {
          const updated = await runOps('保存关系…', [{ op: 'upsert_relation', data: { fromId: relFrom, toId: relTo, label: relLabel, attitude: relAtt, affinity: relAff } }])
          if (updated) { setRelLabel(''); setRelAtt('') }
        }}><Plus size={15}/>新增 / 更新关系</button>
      </div>

      <div className="memory-list">
        {!world.relations.length && <p className="tip">还没有登记人际关系。</p>}
        {world.relations.map(r => <div key={r.id} className="memory-item">
          <div className="memory-meta">
            <strong>{partyName(r.fromId)} → {partyName(r.toId)}</strong>
            {r.label && <span className="pill">{r.label}</span>}
            <span className="pill ok">好感 {r.affinity}/100</span>
            <div className="row-tools">
              <IconBtn label={r.locked ? '取消锁定' : '锁定关系'} onClick={() => runOps('更新关系…', [{
                op: 'upsert_relation', data: { ...r, locked: !r.locked },
              }])}>{r.locked ? <Lock size={14}/> : <LockOpen size={14}/>}</IconBtn>
              <IconBtn label="删除关系" onClick={() => runOps('删除关系…', [{ op: 'delete_relation', data: { id: r.id } }])}><Trash2 size={14}/></IconBtn>
            </div>
          </div>
          {r.attitude && <p>{r.attitude}</p>}
        </div>)}
      </div>
    </div>}

    {tab === 'scenes' && <div className="world-form">
      <div className="sub-card">
        <div className="form-row">
          <label>新建场景名<input maxLength={40} placeholder="例如：家庭聚餐 / 大学食堂" value={newSceneTitle} onChange={e => setNewSceneTitle(e.target.value)}/></label>
          <label>类型
            <select value={newSceneKind} onChange={e => setNewSceneKind(e.target.value)}>
              <option value="fixed">固定场景（独立聊天框与配置）</option>
              <option value="dynamic">动态场景</option>
            </select>
          </label>
        </div>
        <label>场景描述<input maxLength={400} placeholder="地点氛围、人物在做什么…" value={newSceneDesc} onChange={e => setNewSceneDesc(e.target.value)}/></label>
        <button type="button" className="primary" disabled={!!busy || !newSceneTitle.trim()} onClick={async () => {
          const updated = await runOps('创建场景…', [{
            op: 'create_scene',
            data: { title: newSceneTitle.trim(), location: newSceneTitle.trim(), kind: newSceneKind, description: newSceneDesc.trim(), presentIds: scene.presentIds, activate: true },
          }])
          if (updated) {
            setNewSceneTitle(''); setNewSceneDesc('')
            onSwitchScene?.(updated.activeSceneId)
          }
        }}><Plus size={15}/>创建并切换</button>
      </div>

      <div className="roster-list">
        {world.scenes.map(s => <div key={s.id} className={`roster-card ${s.id === scene.id ? 'active-scene' : ''}`}>
          <div className="roster-info">
            <strong>{s.title} <span className="pill">{s.kind === 'fixed' ? '固定场景' : '动态场景'}</span>{s.id === scene.id && <span className="pill ok">当前</span>}</strong>
            <small>在场：{s.presentIds.map(partyName).join('、') || '暂无'} · {(world.messagesByScene[s.id] || []).length} 条消息</small>
            {s.description && <small>{s.description}</small>}
          </div>
          <div className="roster-actions">
            {s.id !== scene.id && <button type="button" className="secondary" onClick={() => { onSwitchScene?.(s.id); close() }}>切换进入</button>}
            {world.scenes.length > 1 && <IconBtn label={`删除场景 ${s.title}`} disabled={!!busy} onClick={() => {
              if (window.confirm(`确定删除场景「${s.title}」及其聊天记录吗？`)) {
                runOps('删除场景…', [{ op: 'delete_scene', data: { sceneId: s.id } }])
              }
            }}><Trash2 size={15}/></IconBtn>}
          </div>
        </div>)}
      </div>
    </div>}

    {tab === 'lore' && <div className="world-form">
      <div className="form-row">
        <label>世界名称<input maxLength={60} value={wName} onChange={e => setWName(e.target.value)}/></label>
        <label>题材<input maxLength={24} value={wGenre} onChange={e => setWGenre(e.target.value)}/></label>
      </div>
      <label>世界观与背景设定<textarea rows={4} maxLength={3000} value={wPremise} onChange={e => setWPremise(e.target.value)}/></label>
      <label>世界运行规则<textarea rows={2} maxLength={2000} value={wRules} onChange={e => setWRules(e.target.value)}/></label>
      <h3>玩家在本世界的资料</h3>
      <div className="form-row">
        <label>身份<input maxLength={200} value={pp.identity} onChange={e => setPp(p => ({ ...p, identity: e.target.value }))}/></label>
        <label>外貌<input maxLength={200} value={pp.appearance} onChange={e => setPp(p => ({ ...p, appearance: e.target.value }))}/></label>
      </div>
      <label>背景经历<input maxLength={500} value={pp.background} onChange={e => setPp(p => ({ ...p, background: e.target.value }))}/></label>
      <label>能力 / 习惯<input maxLength={300} value={pp.abilities} onChange={e => setPp(p => ({ ...p, abilities: e.target.value }))}/></label>
      <label>长期演出指引<textarea rows={2} maxLength={800} placeholder="跨场景生效的整体风格或剧情基调…" value={wDir} onChange={e => setWDir(e.target.value)}/></label>
      <div className="actions">
        <button type="button" className="text-btn danger" disabled={!!busy} onClick={() => {
          if (window.confirm('确定重置该世界的剧情吗？所有主剧情聊天记录和自动压缩记忆将被清空，但世界设定、人物志和初始记忆会保留。')) {
            runOps('重置世界剧情…', [{ op: 'reset_world_story', data: {} }])
          }
        }}><RotateCcw size={14}/>重置剧情</button>
        <button type="button" className="primary" disabled={!!busy} onClick={() => runOps('保存世界设定…', [{
          op: 'update_world',
          data: { name: wName, genre: wGenre, premise: wPremise, rules: wRules, playerProfile: pp, directorNotes: wDir },
        }])}>保存世界设定</button>
      </div>
    </div>}

    <div className="actions"><CancelButton disabled={!!busy} close={close}>关闭</CancelButton></div>
  </Dialog>
}
