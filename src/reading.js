import { speechModes } from './message-format.js'

export { speechModes }

// Only display preferences are stored. The colors themselves come from local portraits.
export const palettes = [
  { id:'avatar', name:'跟随头像' },
  { id:'mint', name:'薄荷', color:'#90f1ce' },
  { id:'sky', name:'晴蓝', color:'#93ceff' },
  { id:'iris', name:'暮紫', color:'#c3aeff' },
  { id:'rose', name:'蔷薇', color:'#ffacc2' },
  { id:'amber', name:'琥珀', color:'#ffd08d' },
]
export const defaultAccent = palettes.find(p => p.id === 'mint').color

export const scenery = [
  { id:'harbor', name:'星港' },
  { id:'aurora', name:'极光' },
  { id:'sakura', name:'暮樱' },
  { id:'plain', name:'纯色' },
]

// A thread's album picture takes precedence without changing the global choice.
export function visibleScenery(settings, wallpaper) {
  if (!wallpaper && settings.background > 0 && settings.scenery !== 'plain') return settings.scenery
}

export function readingSettings(value) {
  const size = (n, fallback) => Number.isInteger(n) && n >= 14 && n <= 22 ? n : fallback
  return {
    layout: value?.layout === 'novel' ? 'novel' : 'bubble',
    theme: palettes.some(p => p.id === value?.theme) ? value.theme : 'avatar',
    bubble: size(value?.bubble, 15), novel: size(value?.novel, 18),
    scenery: scenery.find(s => s.id === value?.scenery)?.id ?? 'harbor',
    background: Number.isInteger(value?.background) && value.background >= 0 && value.background <= 60 ? value.background : 35,
    motion: value?.motion !== false,
    showThoughts: value?.showThoughts !== false,
    speechMode: speechModes.some(m => m.id === value?.speechMode) ? value.speechMode : 'dialogue',
  }
}

// Cluster hues instead of averaging opposing RGB values into grey. Bound the
// brightness of the result so it works both as text and behind dark lettering.
export function avatarAccent(pixels) {
  const bins = Array(24).fill(0)
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i+1], b = pixels[i+2]
    const high = Math.max(r,g,b), low = Math.min(r,g,b), range = high-low
    if (pixels[i+3] < 128 || range < 16 || high < 40) continue
    const hue = high === r ? (g-b)/range : high === g ? 2+(b-r)/range : 4+(r-g)/range
    const index = (Math.round(hue*4)+24)%24
    // Favor saturated fabric, hair and scenery over pale skin and deep shadows.
    const weight = range * (range/high) * (index === 1 || index === 2 ? .52 : 1)
    bins[index] += weight
  }
  const scores = bins.map((v,i) => v + .45*(bins[(i+23)%24]+bins[(i+1)%24]))
  const peak = Math.max(...scores)
  if (!peak) return defaultAccent
  const i = scores.indexOf(peak)
  const hue = i + .45*(bins[(i+1)%24]-bins[(i+23)%24])/peak
  // Map the winning 15-degree hue sector to a luminous pastel (#98..#f7).
  const rgb = [0,16,8].map(offset => {
    const k = (hue+offset+24)%24
    const channel = Math.round(247-95*Math.max(0,Math.min(1,(k-4)/4,(20-k)/4)))
    return channel.toString(16).padStart(2,'0')
  })
  return '#'+rgb.join('')
}

export function samplePortrait(image) {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 32
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image,0,0,32,32)
    return avatarAccent(ctx.getImageData(0,0,32,32).data)
  } catch {
    return defaultAccent
  }
}

export function readingStyle(settings, portraitColor) {
  const fixed = palettes.find(p => p.id === settings.theme)?.color
  return {
    '--mint': fixed || portraitColor || defaultAccent,
    '--reading-size': settings[settings.layout]+'px',
    '--wall-shade': (100-settings.background)+'%',
  }
}
