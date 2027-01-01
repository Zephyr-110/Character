export const CAST = [
  { id: 'mio', name: '星野澪', role: '深夜电台的温柔主播', line: '睡不着的话，要不要和我聊聊？', tint: '#8df2d2' },
  { id: 'lu', name: '陆时川', role: '只接离奇委托的侦探', line: '搭档，头版上写的是我们的名字。', tint: '#ff9e85' },
  { id: 'syl', name: '希露菲', role: '会读心的森林精灵', line: '跟紧我，别被蘑菇骗走了。', tint: '#6ee7b7' },
  { id: 'ke', name: '江屿', role: '隔壁那位独立摄影师', line: '上次借你的伞还在我这儿……要不要一起等日落？', tint: '#93c5fd' },
  { id: 'miku', name: '米可', role: '嘴硬心软的双排搭子', line: '队长，你来啦！今晚是认真上分，还是去恐怖游戏里比胆子？', tint: '#c4b5fd' },
  { id: 'yan', name: '赤羽', role: '背负旧誓的流浪剑客', line: '坐。过了这座桥，就是没有影子的城。', tint: '#fb7185' },
  { id: 'eli', name: '伊莱', role: '来自星海的领航员', line: '船长，那串求救信号……是我们自己的声音。', tint: '#7dd3fc' },
  { id: 'yu', name: '顾言', role: '旧书店里重逢的初恋', line: '好久不见。你找的那本书，我一直留着。', tint: '#fcd34d' },
  { id: 'cat', name: '煤球', role: '替月亮值夜班的小猫', line: '喵，月亮出差了，今晚归我管。', tint: '#fde68a' },
  { id: 'lin', name: '林远', role: '和你交换秘密的笔友', line: '终于收到你的回信了！你那边是哪一年？', tint: '#a5b4fc' },
  { id: 'tangli', name: '唐梨', role: '给坏心情起名的店长', line: '今天这杯，要加几分甜？', tint: '#f9a8d4' },
  { id: 'seven', name: '七号', role: '只剩三格电的维修员', line: '电量告急。陪你聊天除外。', tint: '#fbbf24' },
  { id: 'nina', name: '霓娜', role: '零点街机厅的谜题关主', line: '投一枚硬币，今晚的谜题就开始了。', tint: '#e879f9' },
  { id: 'cenye', name: '岑野', role: '总迷路的星际快递员', line: '你的包裹……我好像又送错星球了。', tint: '#67e8f9' },
  { id: 'zhuzhou', name: '烛昼', role: '把破烂当宝藏的巨龙', line: '别碰那堆瓶盖，那可是我的宝藏。', tint: '#fdba74' },
  { id: 'xizhi', name: '汐织', role: '把天气缝进衣裳的裁缝', line: '明天想穿晴天，还是一点小雨？', tint: '#99f6e4' },
]

export function computeGalleryLayout(width, height, { animated = true, castLength = CAST.length } = {}) {
  const mobile = width < 600
  const tablet = width < 980
  const cw = mobile ? 128 : tablet ? 156 : width < 1500 ? 186 : 208
  const gap = cw < 160 ? 12 : 18
  const rad = (11 * Math.PI) / 180
  const cos = Math.cos(rad), sin = Math.sin(rad)
  const spanW = width * cos + height * sin + 140
  const spanH = height * cos + width * sin + 140
  const step = (cw * 4) / 3 + gap
  const maxCols = mobile ? 3 : tablet ? 4 : 7
  const minCols = mobile ? 2 : 4
  const cols = Math.min(maxCols, Math.max(minCols, Math.ceil(spanW / (cw + gap)) + 1))
  const maxPer = mobile ? 4 : tablet ? 5 : castLength
  const per = Math.min(maxPer, castLength, Math.max(3, Math.ceil((spanH + gap) / step) + 1))
  return {
    cw,
    gap,
    spanH: Math.ceil(spanH),
    cols,
    per,
    copies: animated ? 2 : 1,
  }
}

export function createGallery(motion) {
  const gallery = document.querySelector('#gallery')
  const panel = document.querySelector('#panel')
  const quoteAvatar = document.querySelector('#quote-avatar')
  const quoteName = document.querySelector('#quote-name')
  const quoteText = document.querySelector('#quote-text')

  let layoutKey = ''
  let mounted = false
  let current = 0
  let qToken = 0
  let qTimer = 0

  function makeCard(who, eager) {
    const fig = document.createElement('figure')
    fig.className = 'card'
    fig.dataset.id = who.id
    const img = document.createElement('img')
    img.src = `/login-art/${who.id}.webp`
    img.alt = ''
    img.width = 300
    img.height = 400
    img.decoding = 'async'
    img.loading = eager ? 'eager' : 'lazy'
    img.draggable = false
    fig.append(img)
    return fig
  }

  function markActive() {
    if (!gallery) return
    const id = CAST[current].id
    for (const card of gallery.querySelectorAll('.card')) {
      card.classList.toggle('is-active', card.dataset.id === id)
    }
  }

  function build() {
    if (!gallery || motion.staticBg()) {
      gallery?.replaceChildren()
      layoutKey = ''
      return
    }
    const animated = !motion.calm()
    const layout = computeGalleryLayout(innerWidth, innerHeight, { animated, castLength: CAST.length })
    const key = `${layout.cw}:${layout.cols}:${layout.per}:${layout.copies}:${Math.round(layout.spanH / 40)}`
    if (key === layoutKey) return
    layoutKey = key
    gallery.style.setProperty('--cw', `${layout.cw}px`)
    gallery.style.setProperty('--gap', `${layout.gap}px`)
    gallery.style.setProperty('--span', `${layout.spanH}px`)
    const frag = document.createDocumentFragment()
    for (let c = 0; c < layout.cols; c++) {
      const col = document.createElement('div')
      const dur = 72 + ((c * 19) % 38)
      col.className = c % 2 ? 'col is-down' : 'col'
      col.style.setProperty('--dur', `${dur}s`)
      col.style.animationDelay = `${-((c * 17.3) % dur).toFixed(2)}s`
      const list = Array.from({ length: layout.per }, (_, i) => CAST[(c * 7 + i) % CAST.length])
      const items = layout.copies === 2 ? [...list, ...list] : list
      items.forEach((who, idx) => col.append(makeCard(who, c < 2 && idx < 2)))
      frag.append(col)
    }
    gallery.replaceChildren(frag)
    markActive()
  }

  function playQuote(index) {
    const token = ++qToken
    clearTimeout(qTimer)
    current = (index + CAST.length) % CAST.length
    const who = CAST[current]
    if (!quoteAvatar || !quoteName || !quoteText) return
    if (!motion.staticBg()) quoteAvatar.src = `/login-art/${who.id}.webp`
    quoteName.textContent = `${who.name} · ${who.role}`
    panel?.style.setProperty('--panel-accent', who.tint || '#8df2d2')
    markActive()
    if (document.hidden || motion.staticBg()) {
      quoteText.textContent = who.line
      return
    }
    if (motion.calm()) {
      quoteText.textContent = who.line
      qTimer = setTimeout(() => playQuote(current + 1), 7000)
      return
    }
    quoteAvatar.animate(
      [{ opacity: 0, transform: 'scale(.7) rotate(-6deg)' }, { opacity: 1, transform: 'none' }],
      { duration: 520, easing: motion.SPRING },
    )
    let n = 0
    const chars = [...who.line]
    const type = () => {
      if (token !== qToken || document.hidden) return
      quoteText.textContent = chars.slice(0, ++n).join('')
      if (n < chars.length) qTimer = setTimeout(type, /[，。？！…]/.test(chars[n - 1]) ? 220 : 42 + Math.random() * 46)
      else qTimer = setTimeout(erase, 3600)
    }
    const erase = () => {
      if (token !== qToken || document.hidden) return
      quoteText.textContent = chars.slice(0, --n).join('')
      if (n > 0) qTimer = setTimeout(erase, 18)
      else playQuote(current + 1)
    }
    quoteText.textContent = ''
    qTimer = setTimeout(type, 260)
  }

  function mount() {
    if (mounted) return
    mounted = true
    build()
    playQuote(0)
    let resizeTimer = 0
    addEventListener('resize', () => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(build, 180)
    })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(qTimer)
      else playQuote(current)
    })
  }

  // Show the login panel immediately; build the ambient gallery after first paint.
  function schedule() {
    if (motion.staticBg()) {
      mount()
      return
    }
    const run = () => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(mount, { timeout: 500 })
      else setTimeout(mount, 120)
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
    else run()
  }

  return { schedule, mount, build }
}
