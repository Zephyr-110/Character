import React, { useState } from 'react'
import { BookOpen, Check, Eye, MessageCircle, Minus, Plus, Sparkles } from 'lucide-react'
import { Dialog } from './dialogs'
import { IconBtn } from './discover'
import { palettes, readingSettings, readingStyle, defaultAccent, scenery, speechModes, visibleScenery } from './reading.js'
import { SceneryLayer } from './scenery.jsx'

export function Appearance({ settings, portraitColor, character, wallpaper, close, save }) {
  const [draft, setDraft] = useState(settings)
  const change = (key, value) => setDraft(old => ({ ...old, [key]:value }))
  const { layout, theme, background, motion, showThoughts, speechMode } = draft
  const size = draft[layout]
  const novel = layout === 'novel'
  const current = palettes.find(p => p.id === theme)
  const currentSpeech = speechModes.find(m => m.id === speechMode) || speechModes[0]
  const previewScenery = visibleScenery(draft, wallpaper)
  return <Dialog title="聊天外观" close={close}>
    <div className="reading-panel" style={readingStyle(draft, portraitColor)}>
      <div className="layout-switch" role="group" aria-label="阅读模式">
        <button type="button" aria-pressed={!novel} onClick={() => change('layout','bubble')}><MessageCircle size={17}/>气泡模式</button>
        <button type="button" aria-pressed={novel} onClick={() => change('layout','novel')}><BookOpen size={17}/>小说模式</button>
      </div>
      <div className={`reading-preview ${novel ? 'novel' : ''} ${wallpaper ? 'has-art' : ''}`}
        data-scenery={previewScenery} style={wallpaper} aria-label="样式预览">
        <SceneryLayer scene={previewScenery} active={motion} variant="preview" compact/>
        <strong>{character?.name || '角色'}</strong>
        <p><span className="message-action">窗外的雨停了。</span> 要去散散步吗？{showThoughts && <span className="message-thought"> 其实想多陪你一会儿。</span>}</p>
        {novel && <strong>我</strong>}
        <p>好，走河边那条路吧。</p>
      </div>
      <div className="reading-row"><h3>聊天背景</h3>{wallpaper && <span>本段相册图片</span>}</div>
      {wallpaper ? <p className="tip">在相册取消本段背景后，可选择内置风景。</p> :
        <div className="scenery-options" role="group" aria-label="聊天背景">
          {scenery.map(s => <button key={s.id} data-scenery={s.id} aria-pressed={s.id === draft.scenery}
            onClick={() => change('scenery',s.id)}>
            {s.name}{s.id === draft.scenery && <Check size={16} strokeWidth={3}/>}
          </button>)}
        </div>}
      {(wallpaper || draft.scenery !== 'plain') && <label className="wall-strength">背景可见度
        <input type="range" min="0" max="60" step="5" value={background} aria-label="背景可见度" onChange={e => change('background',Number(e.target.value))}/>
        <output>{background}%</output>
      </label>}
      {!wallpaper && draft.scenery !== 'plain' && background > 0 && <label className="toggle motion-toggle">
        <input type="checkbox" checked={motion} onChange={e => change('motion', e.target.checked)}/>
        <Sparkles size={15}/><span>动态背景光影（流星、极光、落樱与水波）</span>
      </label>}
      <div className="reading-row"><h3>主题色</h3><span>{current.name}</span></div>
      <div className="swatches" role="group" aria-label="主题色">
        {palettes.map(p => <button key={p.id} aria-label={p.name} title={p.name} aria-pressed={p.id === theme}
          onClick={() => change('theme',p.id)} style={{ '--swatch':p.color || portraitColor || defaultAccent }}>
          <span>{p.id === theme && <Check size={16} strokeWidth={3}/>}</span>
        </button>)}
      </div>
      <div className="reading-row"><h3>正文字号</h3>
        <div className="font-stepper">
          <IconBtn label="减小字号" disabled={size<=14} onClick={() => change(layout,size-1)}><Minus size={17}/></IconBtn>
          <output aria-label="当前字号">{size} px</output>
          <IconBtn label="增大字号" disabled={size>=22} onClick={() => change(layout,size+1)}><Plus size={17}/></IconBtn>
        </div>
      </div>
      <label className="toggle thoughts-toggle">
        <input type="checkbox" checked={showThoughts} onChange={e => change('showThoughts', e.target.checked)}/>
        <Eye size={15}/><span>显示角色心声（关闭后仅隐藏，仍保留在对话与记忆中）</span>
      </label>
      <div className="reading-row"><h3>朗读范围</h3><span>{currentSpeech.name}</span></div>
      <div className="speech-switch" role="group" aria-label="朗读范围">
        {speechModes.map(mode => <button key={mode.id} type="button" aria-pressed={speechMode === mode.id}
          onClick={() => change('speechMode', mode.id)}>{mode.name}</button>)}
      </div>
      <div className="format-legend" aria-label="消息格式说明">
        <span><b>普通文字</b> 台词</span>
        <span><code>*文字*</code> 动作</span>
        <span><code>〔文字〕</code> 角色心声</span>
      </div>
      <p className="tip">外观应用于所有对话，两种模式分别记住字号。{theme === 'avatar' && '群聊以首位成员定色，每位发言人保留自己的颜色。'}</p>
      <div className="actions">
        <button className="text-btn" onClick={() => setDraft(readingSettings())}>恢复默认</button>
        <button className="secondary" onClick={close}>取消</button>
        <button className="primary" onClick={() => save(draft)}>保存外观</button>
      </div>
    </div>
  </Dialog>
}
