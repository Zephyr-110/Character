import React, { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Brain, Download, Heart, HeartHandshake, ImagePlus, Lock, LockOpen, Plus, RefreshCw, Sparkles, Trash2, WandSparkles } from 'lucide-react'
import { CancelButton, Dialog } from './dialogs'
import { Portrait, IconBtn } from './discover'
import { referenceFrom, pictures, storePicture, deletePicture, updateAlbum } from './storage'
import { listServerArt, updateServerArt, deleteServerArt } from './world-api'
import { storyOf, compressionRange, compress, scenePrompt, refine, generate } from './story'
import { blobToBase64, saveFile } from './native-bridge.js'

function useJob() {
  const [busy,working]=useState('')
  const [error,fail]=useState('')
  const ref=useRef(null)
  useEffect(()=>()=>ref.current?.abort(),[])
  async function run(label,fn) {
    if(ref.current) return
    const ctl=new AbortController()
    ref.current=ctl;working(label);fail('')
    try { await fn(ctl.signal) }
    catch(e) { if(!ctl.signal.aborted) fail(e.message) }
    finally { ref.current=null;working('') }
  }
  return {busy,run,fail,status:<>{error && <p role="alert" className="error">{error}</p>}
    {busy && <div className="running" role="status"><Sparkles size={16}/>{busy}<button type="button" onClick={()=>ref.current?.abort()}>停止</button></div>}</>}
}

export function Journal({thread,c,data,close,update,initial='memory',settings}) {
  const [tab,select]=useState(initial)
  const [original]=useState(()=>storyOf(thread))
  const [story,set]=useState(original)
  const [entry,write]=useState('')
  const {busy,run,fail,status}=useJob()
  const at=thread.messages.length
  const range=compressionRange(story,thread.messages,data,true)
  const change=fields=>{fail(''); set(old=>({...old,...fields}))}
  const updateRow=(key,i,fields)=>change({[key]:story[key].map((row,j)=>j===i?{...row,...fields}:row)})
  function controls(key,i,item) {
    return <div className="row-tools">
      <IconBtn label={item.locked?'取消锁定':'锁定'} aria-pressed={!!item.locked} onClick={()=>{
        if(!item.locked && key==='notes' && story.notes.filter(n=>n.locked).length>=20) return fail('最多锁定 20 条记忆。')
        updateRow(key,i,{locked:!item.locked})
      }}>{item.locked?<Lock size={15}/>:<LockOpen size={15}/>}</IconBtn>
      <IconBtn label="移除条目" onClick={()=>change({[key]:story[key].filter((_,j)=>i!==j)})}><Trash2 size={15}/></IconBtn>
    </div>
  }
  function add() {
    if(!entry.trim()) return
    change({notes:[{id:crypto.randomUUID(),text:entry.trim(),at},...story.notes]});write('')
  }
  const remember=()=>{
    const extra = entry.trim() ? [{id:crypto.randomUUID(),text:entry.trim(),at}] : []
    const normalized={...story,notes:[...extra,...story.notes.filter(n=>n.text.trim())],relations:story.relations.filter(r=>r.pair.trim())}
    if(!normalized.summary.trim()) { normalized.through=0; normalized.summaryAt=0 }
    update(null,{story:normalized});close()
  }
  return <Dialog dirty={story!==original || !!entry.trim()} title="故事手册" close={close}>
    <div className="studio-tabs">{[['memory',Brain,'记忆'],['world',BookOpen,'世界书'],['bonds',HeartHandshake,'关系']].map(([id,Icon,label])=>
      <button key={id} aria-pressed={tab===id} onClick={()=>select(id)}><Icon size={16}/>{label}</button>)}</div>
    <fieldset className="studio-stack" disabled={!!busy}>
      {tab==='memory' && <>
        <div className="summary-head"><span>已归档 {story.through} / {at} 条</span>
          <button className="text-btn" disabled={!range} onClick={()=>{
            if(!(data.memoryProvider||data.provider)) return settings()
            run('正在整理早期剧情…',async signal=>set(await compress(story,range,thread.messages,c,data,signal)))
          }}><Sparkles size={15}/>立即压缩</button></div>
        <label>前情提要<textarea rows={4} maxLength={1600} placeholder="可手写、修改或自动整理。压缩不删除聊天原文。" value={story.summary} onChange={e=>change({summary:e.target.value,summaryAt:at})}/></label>
        <p className="tip">保存时会一起添加输入框中的记忆。手动整理每次保留最新一条不压缩，长对话可分次整理。确认后点保存。锁定的记忆每次携带，其他按话题选取。</p>
        <div className="append-row"><input aria-label="新增长期记忆" placeholder="添加事实、偏好、约定…" value={entry} maxLength={240} onChange={e=>write(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)add()}}/>
          <IconBtn label="添加记忆" onClick={add} disabled={!entry.trim()}><Plus size={18}/></IconBtn></div>
        {story.notes.map((n,i)=><div className="entry" key={n.id}><textarea aria-label={`记忆 ${i+1}`} rows={2} maxLength={240} value={n.text} onChange={e=>updateRow('notes',i,{text:e.target.value,at})}/>{controls('notes',i,n)}</div>)}
      </>}
      {tab==='world' && <>
        <label>世界设定<textarea value={story.world} rows={7} maxLength={4000} placeholder="时代、地点、人物阵营、特殊规则、禁止改变的设定…" onChange={e=>change({world:e.target.value})}/></label>
        <label>当前场景<textarea value={story.scene} rows={4} maxLength={700} placeholder="例如：周日傍晚，雨停了，两人正在咖啡馆靠窗的位置。" onChange={e=>change({scene:e.target.value,sceneAt:at})}/></label>
        <p className="tip">仅影响这段对话及其新分支。场景也会写入绘图描述；群聊成员共享这里的设定。</p>
      </>}
      {tab==='bonds' && <>
        <p className="tip">压缩时可根据剧情更新关系。好感度是故事设定，锁定后不随摘要改变。</p>
        {story.relations.map((r,i)=><div key={i} className="bond"><div className="entry"><input placeholder="人物 A 与人物 B" aria-label="人物组合" maxLength={65} value={r.pair} onChange={e=>updateRow('relations',i,{pair:e.target.value,at})}/>{controls('relations',i,r)}</div>
          <input placeholder="关系状态及变化" aria-label="关系状态" value={r.state} maxLength={160} onChange={e=>updateRow('relations',i,{state:e.target.value,at})}/>
          <label className="bond-range">好感 {r.affinity}<input type="range" min="0" max="100" value={r.affinity} onChange={e=>updateRow('relations',i,{affinity:Number(e.target.value),at})}/></label></div>)}
        <button className="secondary" disabled={story.relations.length>=12} onClick={()=>change({relations:[...story.relations,{pair:'',state:'',affinity:50,at}]})}><Plus size={16}/>添加关系</button>
      </>}
    </fieldset>
    {status}<div className="actions"><CancelButton close={close}/><button className="primary" disabled={!!busy} onClick={remember}>保存手册</button></div>
  </Dialog>
}

export function ArtStudio({thread,worldId,sceneId,c,at,data,models,close,settings,art,onArtChange,focus,initial='create',update}) {
  const [tab,choose]=useState(initial)
  const [prompt,setPrompt]=useState(()=>scenePrompt(thread,c,at,data))
  const [savedPrompt,markSaved]=useState(prompt)
  const [selected,select]=useState([])
  const [size,setSize]=useState('1536x1024')
  const [extra,setExtra]=useState('')
  const [otherThreads,setOtherThreads]=useState(null)
  const [view,inspect]=useState(focus)
  const [filter,setFilter]=useState('thread')
  const [confirm,setConfirm]=useState(false)
  const {busy,run,fail,status}=useJob()
  const model=models.find(m=>m.id===data.imageProvider && m.purpose==='image')
  const cast=c.members || [c]
  // The room already owns this thread's images. Only the all-role view needs more.
  useEffect(() => {
    if (filter !== 'role' || otherThreads !== null) return
    let active = true
    const req = worldId
      ? listServerArt({ worldId }).then(rows => rows.filter(pic => pic.sceneId !== (sceneId || thread.id)))
      : thread.owner
        ? pictures('owner', thread.owner).then(rows => rows.filter(pic => pic.thread !== thread.id))
        : Promise.resolve([])
    req.then(rows => {
      if (active) setOtherThreads(rows)
    }).catch(() => {
      if (active) { setOtherThreads([]); fail('相册读取失败，请稍后重试。') }
    })
    return () => { active = false }
  }, [filter, otherThreads, thread.id, thread.owner, worldId, sceneId, fail])
  const album = useMemo(() => {
    if (filter === 'role') return otherThreads && [...art, ...otherThreads].sort((a,b) => b.time-a.time)
    return (filter === 'star' ? art.filter(pic => pic.star) : [...art]).reverse()
  }, [art, otherThreads, filter])
  function syncPicture(pic, removed = false) {
    if (pic.thread === thread.id || pic.sceneId === sceneId) onArtChange(pic, removed)
    else setOtherThreads(rows => updateAlbum(rows, pic, removed))
  }
  function draw() {
    if(!model)return settings()
    run('绘制场景中…',async signal=>{
      const result=await generate({data,thread,worldId,sceneId,at,prompt,size,cast:cast.filter(m=>selected.includes(m.id)),extra},signal)
      markSaved(prompt);syncPicture(result);setConfirm(false);inspect(result);choose('album')
    })
  }
  const change=async fields=>{
    if (worldId) {
      const next = await updateServerArt(view.id, fields)
      syncPicture(next); inspect(next)
      return
    }
    const next={...view,...fields}
    await storePicture(next);syncPicture(next);inspect(next)
  }
  const remove=async()=>{
    if(!confirm)return setConfirm(true)
    if (worldId) await deleteServerArt(view.id)
    else await deletePicture(view.id)
    if(thread.wallpaper===view.id)update(null,{wallpaper:''})
    syncPicture(view,true);inspect(null);setConfirm(false)
  }
  const downloadImage = async () => {
    if (!view?.image) return
    const src = view.image
    if (src.startsWith('data:')) {
      const match = src.match(/^data:([^;]+);base64,(.+)$/)
      if (!match) throw Error('图片格式无效。')
      const mime = match[1]
      const ext = mime.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
      saveFile(`Echo-${view.time}.${ext}`, mime, match[2])
      return
    }
    const res = await fetch(src, { cache: 'no-store' })
    if (!res.ok) throw Error('无法下载图片，请稍后重试。')
    const blob = await res.blob()
    const mime = blob.type || 'image/webp'
    const ext = mime.split('/')[1]?.replace('jpeg', 'jpg') || 'webp'
    const base64 = await blobToBase64(blob)
    saveFile(`Echo-${view.time}.${ext}`, mime, base64)
  }
  return <Dialog dirty={prompt!==savedPrompt || !!busy} title="场景画室" close={close}>
    <div className="studio-tabs"><button disabled={!!busy} aria-pressed={tab==='create'} onClick={()=>choose('create')}><WandSparkles size={16}/>绘制</button>
      <button disabled={!!busy} aria-pressed={tab==='album'} onClick={()=>{choose('album');inspect(null);setConfirm(false)}}><ImagePlus size={16}/>相册</button></div>
    {tab==='create'?<fieldset className="studio-stack" disabled={!!busy}>
      <label>画面描述<textarea maxLength={5500} rows={6} value={prompt} onChange={e=>setPrompt(e.target.value)}/></label>
      <div className="paint-actions"><button className="text-btn" disabled={!prompt.trim()} onClick={()=>{
        if(!(data.promptProvider||data.provider))return settings()
        run('正在整理分镜…',async signal=>setPrompt((await refine(data,prompt,signal)).slice(0,5500)))
      }}><Sparkles size={15}/>AI 整理分镜</button>
        <select aria-label="画幅" value={size} onChange={e=>setSize(e.target.value)}><option value="1536x1024">横向 3:2</option><option value="1024x1024">方形 1:1</option><option value="1024x1536">纵向 2:3</option></select></div>
      <h3>外观参考 · 可选</h3>
      <div className="reference-row">{cast.map(m=><button key={m.id} aria-pressed={selected.includes(m.id)} disabled={!!extra && selected.length===5 && !selected.includes(m.id)} onClick={()=>select(selected.includes(m.id)?selected.filter(id=>id!==m.id):[...selected,m.id])}><Portrait c={m}/>{m.name}</button>)}
        {extra?<button onClick={()=>setExtra('')}><img src={extra} alt=""/>移除上传</button>:<label className="upload"><ImagePlus size={16}/>上传参考图<input type="file" disabled={selected.length===6} accept="image/png,image/webp,image/jpeg" onChange={e=>{const f=e.target.files[0];e.target.value='';if(f)run('加载中…',async()=>setExtra(await referenceFrom(f)))}}/></label>}
      </div>
      <p className="tip">{model?`将使用 ${model.name} · ${model.model}。`:'还没有选择绘图接口。'}只发送画面描述与选中的参考图。使用参考图需支持 Images Edits。整理分镜与绘图分别计费。</p>
      <button className="primary" disabled={!prompt.trim()} onClick={draw}><WandSparkles size={17}/>{model?'生成场景图':'去设置绘图接口'}</button>
    </fieldset>:view?<div className="studio-stack">
      <img className="art-preview" src={view.image} alt="场景预览"/>
      <div className="paint-actions"><button className="text-btn" onClick={()=>{inspect(null);setConfirm(false)}}>返回相册</button>
        <IconBtn label="收藏图片" aria-pressed={!!view.star} onClick={()=>run('保存中…',()=>change({star:!view.star}))}><Heart size={17} fill={view.star?'currentColor':'none'}/></IconBtn>
        <IconBtn label="下载图片" onClick={()=>run('准备下载…', downloadImage)}><Download size={17}/></IconBtn>
        <button className="text-btn" onClick={()=>{choose('create');setPrompt(view.prompt);setSize(view.size);setConfirm(false)}}><RefreshCw size={14}/>重绘</button>
        <button className="text-btn danger" aria-label={confirm?'确认删除图片':'删除图片'} onClick={()=>run('删除中…',remove)}>{confirm?'确定？':<Trash2 size={16}/>}</button>
      </div>
      {view.thread===thread.id && <button className="secondary" onClick={()=>{update(null,{wallpaper:thread.wallpaper===view.id?'':view.id});close()}}>{thread.wallpaper===view.id?'取消聊天背景':'设为聊天背景'}</button>}
    </div>:<div className="studio-stack">
      <div className="paint-actions">{[['thread','本段剧情'],...(!thread.group?[['role','角色全部']]:[]),['star','已收藏']].map(([id,title])=><button key={id} className="text-btn" aria-pressed={filter===id} onClick={()=>setFilter(id)}>{title}</button>)}</div>
      <div className="album-grid">{album?.map(pic=><button key={pic.id} onClick={()=>{inspect(pic);setConfirm(false)}}><img loading="lazy" alt="查看场景图" src={pic.image}/>{pic.star&&<Heart size={16} fill="currentColor"/>}</button>)}</div>
      {!album ? <p className="tip" role="status">正在读取相册…</p> : !album.length && <p className="tip">这里还没有图片。选择一条消息，点击画笔就能开始创作。</p>}
    </div>}
    {status}
  </Dialog>
}
