import { computeCoverTransform } from './live-portraits-core.js'

/**
 * Single shared offscreen WebGL living-portrait renderer.
 *
 * Why a single shared WebGL context?
 * - Zero risk of hitting browser/Android WebView WebGL context limits (8-16).
 * - Compiles shaders once, shares an LRU texture cache across Hero, cards, and preview.
 * - One rAF loop paced cleanly at 30fps (boosting smoothly to 60fps only during active
 *   desktop cursor interaction) that completely halts when hidden or idle.
 * - Blits rendered portraits into lightweight per-card 2D canvases via GPU-backed drawImage.
 */

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
}
`

const FRAG_SRC = `
precision mediump float;

varying vec2 vUv;

uniform sampler2D uTex;
uniform vec4 uCover;      // (offX, offY, visX, visY) exact CSS object-fit: cover crop
uniform vec2 uAnchor;     // (faceX, faceY) in viewport UV
uniform vec2 uSize;       // (boxW, boxH) in px for circular aspect math
uniform vec2 uPointer;    // smoothed pointer offset in [-1, 1]
uniform float uTime;      // elapsed seconds
uniform float uPeriod;    // breathing cycle duration in seconds
uniform float uPhase;     // deterministic phase offset [0, 1)
uniform float uSeed;      // deterministic atmospheric seed
uniform float uKind;      // 0 = card, 1 = hero, 2 = preview
uniform float uStyle;     // 0 = warm dust, 1 = starlight, 2 = midnight mist, 3 = neon sparks
uniform vec3 uAccent;     // character-tuned primary glow color
uniform vec3 uSecondary;  // character-tuned secondary glow color
uniform float uShimmer;   // ambient light breath intensity
uniform float uMoteAlpha; // atmospheric mote intensity

const float TAU = 6.2831853;

// C-infinity asymmetric biological breathing wave in [0, 1]:
// ~40% smooth inhale, ~60% lingering relaxed exhale, zero loop seam.
float breathWave(float p) {
  float u = fract(p) * TAU;
  float theta = u + 0.36 * (1.0 - cos(u));
  return 0.5 - 0.5 * cos(theta);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  float aspect = uSize.x / max(uSize.y, 1.0);
  float cycle = uTime / max(uPeriod, 3.0) + uPhase;

  // Primary chest breath + gently lagged head coupling (~200ms natural delay)
  float bChest = breathWave(cycle) - 0.5;
  float bHead = breathWave(cycle - 0.035) - 0.5;
  float sway = sin(cycle * TAU * 0.5 + uSeed * 0.17);
  float breeze = sin(uTime * 0.72 + uSeed * 0.31);

  // Hero banners are wider and slightly closer; keep hero amplitude ultra-refined
  float ampScale = uKind > 0.5 ? 0.88 : 1.0;

  // Edge safety lock so outer frame boundaries stay calm and crisp
  // Note: GLSL ES 1.00 requires edge0 < edge1 in smoothstep for Adreno/Mali GPUs.
  float edgeX = smoothstep(0.0, 0.11, vUv.x) * (1.0 - smoothstep(0.89, 1.0, vUv.x));
  float edgeTop = smoothstep(0.0, 0.09, vUv.y);
  float edgeSafe = edgeX * edgeTop;

  // 1. Localized chest/shoulder breathing zone (strictly below eyes/face)
  vec2 chestCenter = vec2(uAnchor.x, min(0.90, uAnchor.y + 0.33));
  vec2 dChest = (vUv - chestCenter) / vec2(0.42, 0.29);
  float faceGuard = smoothstep(uAnchor.y + 0.03, uAnchor.y + 0.19, vUv.y);
  float wChest = exp(-dot(dChest, dChest)) * faceGuard * edgeSafe;

  // 2. Coherent rigid head/upper-body micro-float (moves eyes/face uniformly, never stretches features)
  vec2 dHead = (vUv - uAnchor) / vec2(0.44, 0.34);
  float wHead = exp(-dot(dHead, dHead)) * (1.0 - smoothstep(uAnchor.y + 0.18, uAnchor.y + 0.44, vUv.y)) * edgeSafe;

  // 3. Barely-there mid-side cloth/hair air drift (amplitude < 1px so straight lines never visibly wobble)
  vec2 dSide = (vUv - vec2(uAnchor.x, uAnchor.y + 0.14)) / vec2(0.46, 0.38);
  float wAir = exp(-dot(dSide, dSide)) * smoothstep(0.08, 0.26, abs(vUv.x - uAnchor.x)) * edgeSafe;

  vec2 disp = vec2(0.0);
  // Inhale -> lift shoulders/chest up (sample slightly lower y) + subtle ribcage expansion
  disp.y += bChest * 0.0115 * wChest * ampScale;
  disp.x -= (vUv.x - chestCenter.x) * bChest * 0.014 * wChest * ampScale;

  // Coupled head ride + calm micro-poise sway
  disp.y += bHead * 0.0042 * wHead * ampScale;
  disp.x += sway * 0.0020 * wHead * ampScale;

  // Subtle air whisper along hair/shoulders
  disp.x += breeze * 0.0014 * sin(vUv.y * 5.0 + uSeed) * wAir * ampScale;

  // Subtle interactive desktop pointer parallax (foreground shifts slightly more than edges)
  float subjectPresence = clamp(wHead * 0.85 + wChest * 0.95, 0.0, 1.0);
  disp += uPointer * (0.0042 * subjectPresence + 0.0014 * edgeSafe);

  // Tiny 1.2% bleed scale guarantees displaced UVs never clamp/streak while staying pixel-matched during fade-in
  vec2 zoomedUv = (vUv - 0.5) / 1.012 + 0.5;
  vec2 sampleBoxUv = clamp(zoomedUv + disp, vec2(0.001), vec2(0.999));
  vec2 imgUv = uCover.xy + sampleBoxUv * uCover.zw;

  vec4 base = texture2D(uTex, imgUv);
  vec3 col = base.rgb;

  // 4. Restrained environmental key-light breath (screen-blended, preserves deep blacks)
  float lightCycle = 0.5 + 0.5 * sin(uTime * 0.42 + uSeed * 0.73);
  vec2 lightPos = vec2(
    uAnchor.x + (uKind > 0.5 ? 0.14 : -0.18) + sin(uTime * 0.23 + uSeed) * 0.08 + uPointer.x * 0.12,
    0.16 + cos(uTime * 0.19 + uSeed) * 0.06 + uPointer.y * 0.08
  );
  vec2 dLight = (vUv - lightPos) * vec2(aspect, 1.0);
  float lightGlow = exp(-dot(dLight, dLight) * 1.45) * (0.55 + 0.45 * lightCycle);
  vec3 ambientTint = mix(uAccent, uSecondary, 0.35 + 0.35 * sin(uTime * 0.27 + uSeed));
  col = 1.0 - (1.0 - col) * (1.0 - ambientTint * (lightGlow * uShimmer));

  // Soft desktop cursor rim sheen
  float ptrMag = length(uPointer);
  if (ptrMag > 0.01) {
    vec2 ptrUv = 0.5 + uPointer * 0.42;
    vec2 dPtr = (vUv - ptrUv) * vec2(aspect, 1.0);
    float ptrGlow = exp(-dot(dPtr, dPtr) * 4.2) * min(ptrMag, 1.0) * 0.055;
    col = 1.0 - (1.0 - col) * (1.0 - uAccent * ptrGlow);
  }

  // 5. Soft character-mood floating dust / starlight / mist motes (attenuated over face!)
  vec2 faceDelta = (vUv - uAnchor) * vec2(aspect, 1.0);
  float faceClear = smoothstep(0.11, 0.30, length(faceDelta));
  float bottomFade = 1.0 - smoothstep(0.76, 1.0, vUv.y); // stay crisp above card title text

  vec3 moteLight = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float h1 = hash21(vec2(fi + 1.7, uSeed + 3.1));
    float h2 = hash21(vec2(fi + 7.3, uSeed + 9.4));
    float h3 = hash21(vec2(fi + 13.1, uSeed + 5.7));

    float speed = 0.014 + h3 * 0.018;
    float dirX = uStyle > 1.5 && uStyle < 2.5 ? -0.010 : 0.004; // mist drifts gently diagonal
    float px = fract(h1 + uTime * dirX + sin(uTime * (0.28 + h2 * 0.25) + fi * 2.1 + uSeed) * 0.032);
    float py = fract(h2 - uTime * speed);

    vec2 mp = (vUv - vec2(px, py)) * vec2(aspect, 1.0);
    float dist = length(mp);

    float twinkle = 0.42 + 0.58 * sin(uTime * (0.85 + h1 * 1.1) + fi * 1.9 + uSeed);
    float radius = mix(0.016, 0.044, h3);
    float softDot = 1.0 - smoothstep(0.0, radius, dist);
    softDot *= softDot;

    // Fantasy starlight adds a tiny crisp glint core
    if (uStyle > 0.5 && uStyle < 1.5 && h3 > 0.45) {
      float starCross = exp(-abs(mp.x) * 95.0) * exp(-abs(mp.y) * 26.0)
                      + exp(-abs(mp.y) * 95.0) * exp(-abs(mp.x) * 26.0);
      softDot += starCross * 0.28 * (1.0 - smoothstep(0.0, 0.06, dist));
    }

    vec3 mCol = mix(uAccent, uSecondary, fract(h1 + h2));
    // Gentle parallax offset feel on bright foreground motes
    moteLight += mCol * softDot * twinkle * (0.45 + 0.55 * h2);
  }

  float moteStrength = uMoteAlpha * faceClear * (0.45 + 0.55 * bottomFade);
  col = 1.0 - (1.0 - col) * (1.0 - min(moteLight * moteStrength, vec3(0.45)));

  gl_FragColor = vec4(col * base.a, base.a);
}
`

function compileShader(gl, type, src) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

class SharedLivePortraitEngine {
  constructor() {
    this.glCanvas = null
    this.gl = null
    this.program = null
    this.uniforms = null
    this.failed = false
    this.textures = new Map() // src -> { tex, w, h, usedAt }
    this.slots = new Map() // slotId -> slot state
    this.rafId = 0
    this.lastDrawAt = 0
    this.startTime = 0
    this.boostUntil = 0
    this.contextLost = false
  }

  ensureReady() {
    if (this.failed || this.contextLost) return false
    if (this.gl && this.program) return true
    if (typeof document === 'undefined') {
      this.failed = true
      return false
    }
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 256
      canvas.height = 256
      const gl = canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      })
      if (!gl) {
        this.failed = true
        return false
      }

      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
      if (!vs || !fs) {
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
        this.failed = true
        return false
      }

      const prog = gl.createProgram()
      gl.attachShader(prog, vs)
      gl.attachShader(prog, fs)
      gl.linkProgram(prog)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog)
        this.failed = true
        return false
      }

      const buf = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
        -1, -1, 1, -1, -1, 1,
        -1, 1, 1, -1, 1, 1,
      ]), gl.STATIC_DRAW)

      const aPos = gl.getAttribLocation(prog, 'aPos')
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
      gl.useProgram(prog)
      gl.enable(gl.SCISSOR_TEST)

      const u = name => gl.getUniformLocation(prog, name)
      this.uniforms = {
        uTex: u('uTex'),
        uCover: u('uCover'),
        uAnchor: u('uAnchor'),
        uSize: u('uSize'),
        uPointer: u('uPointer'),
        uTime: u('uTime'),
        uPeriod: u('uPeriod'),
        uPhase: u('uPhase'),
        uSeed: u('uSeed'),
        uKind: u('uKind'),
        uStyle: u('uStyle'),
        uAccent: u('uAccent'),
        uSecondary: u('uSecondary'),
        uShimmer: u('uShimmer'),
        uMoteAlpha: u('uMoteAlpha'),
      }
      gl.uniform1i(this.uniforms.uTex, 0)

      canvas.addEventListener('webglcontextlost', e => {
        e.preventDefault()
        this.contextLost = true
        this.stopLoop()
        this.textures.clear()
      })
      canvas.addEventListener('webglcontextrestored', () => {
        this.contextLost = false
        this.gl = null
        this.program = null
        if (this.ensureReady() && this.slots.size) this.kickLoop()
      })

      this.glCanvas = canvas
      this.gl = gl
      this.program = prog
      this.startTime = performance.now()
      return true
    } catch {
      this.failed = true
      return false
    }
  }

  getTexture(img) {
    if (!img || !img.complete || !(img.naturalWidth > 0 && img.naturalHeight > 0)) return null
    const src = img.currentSrc || img.src
    if (!src) return null
    const now = performance.now()
    const cached = this.textures.get(src)
    if (cached && cached.w === img.naturalWidth && cached.h === img.naturalHeight) {
      cached.usedAt = now
      return cached
    }

    const gl = this.gl
    let tex = null
    try {
      tex = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)

      const entry = { tex, w: img.naturalWidth, h: img.naturalHeight, usedAt: now }
      if (cached) gl.deleteTexture(cached.tex)
      this.textures.set(src, entry)
      this.pruneTextures()
      return entry
    } catch {
      if (tex) gl.deleteTexture(tex)
      return null
    }
  }

  pruneTextures() {
    const MAX_TEX = 20
    if (this.textures.size <= MAX_TEX) return
    const activeSrcs = new Set()
    for (const slot of this.slots.values()) {
      const s = slot.img?.currentSrc || slot.img?.src
      if (s) activeSrcs.add(s)
    }
    const candidates = [...this.textures.entries()]
      .filter(([src]) => !activeSrcs.has(src))
      .sort((a, b) => a[1].usedAt - b[1].usedAt)
    while (this.textures.size > MAX_TEX && candidates.length) {
      const [src, entry] = candidates.shift()
      this.gl?.deleteTexture(entry.tex)
      this.textures.delete(src)
    }
  }

  attach(slotId, { canvas, img, config, kind, onFirstFrame }) {
    if (!this.ensureReady() || !canvas || !img) return () => {}
    const ctx2d = canvas.getContext('2d', { alpha: true })
    if (!ctx2d) return () => {}

    const slot = {
      id: slotId,
      canvas,
      ctx2d,
      img,
      config,
      kindNum: kind === 'hero' ? 1 : kind === 'preview' ? 2 : 0,
      targetPtrX: 0,
      targetPtrY: 0,
      ptrX: 0,
      ptrY: 0,
      painted: false,
      onFirstFrame,
    }
    this.slots.set(slotId, slot)
    this.kickLoop()
    return () => {
      this.slots.delete(slotId)
      if (!this.slots.size) this.stopLoop()
    }
  }

  updateSlot(slotId, { img, config }) {
    const slot = this.slots.get(slotId)
    if (!slot) return
    if (img) slot.img = img
    if (config) slot.config = config
  }

  setPointer(slotId, nx, ny) {
    const slot = this.slots.get(slotId)
    if (!slot) return
    slot.targetPtrX = nx
    slot.targetPtrY = ny
    this.boostUntil = performance.now() + 700
    this.kickLoop()
  }

  kickLoop() {
    if (this.rafId || !this.slots.size || !this.gl || this.contextLost) return
    const tick = now => {
      this.rafId = 0
      if (!this.slots.size || this.contextLost) return
      if (document.hidden) {
        // Re-check lazily when tab returns (visibilitychange also wakes us)
        return
      }
      const interval = now < this.boostUntil ? 15 : 32 // 60fps on hover, 30fps resting
      if (now - this.lastDrawAt >= interval) {
        this.lastDrawAt = now
        this.renderAll(now)
      }
      if (this.slots.size) {
        this.rafId = requestAnimationFrame(tick)
      }
    }
    this.rafId = requestAnimationFrame(tick)
  }

  stopLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
  }

  renderAll(now) {
    const gl = this.gl
    const u = this.uniforms
    if (!gl || !u) return

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const elapsed = (now - this.startTime) * 0.001

    // First determine needed framebuffer dimensions across active slots
    let maxW = this.glCanvas.width
    let maxH = this.glCanvas.height
    const jobs = []

    for (const slot of this.slots.values()) {
      if (!slot.canvas.isConnected) continue
      const rect = slot.canvas.getBoundingClientRect()
      if (rect.width < 12 || rect.height < 12) continue
      const texEntry = this.getTexture(slot.img)
      if (!texEntry) continue

      const maxDim = slot.kindNum === 1 ? 960 : 540
      const scale = Math.min(dpr, maxDim / Math.max(rect.width, rect.height, 1))
      const w = Math.max(2, Math.round(rect.width * scale))
      const h = Math.max(2, Math.round(rect.height * scale))
      if (w > maxW) maxW = w
      if (h > maxH) maxH = h
      jobs.push({ slot, texEntry, w, h, cssW: rect.width, cssH: rect.height })
    }

    if (!jobs.length) return

    if (this.glCanvas.width !== maxW || this.glCanvas.height !== maxH) {
      this.glCanvas.width = maxW
      this.glCanvas.height = maxH
    }

    gl.useProgram(this.program)
    gl.activeTexture(gl.TEXTURE0)

    for (const { slot, texEntry, w, h, cssW, cssH } of jobs) {
      if (slot.canvas.width !== w || slot.canvas.height !== h) {
        slot.canvas.width = w
        slot.canvas.height = h
      }

      // Exponentially smooth pointer parallax
      slot.ptrX += (slot.targetPtrX - slot.ptrX) * 0.14
      slot.ptrY += (slot.targetPtrY - slot.ptrY) * 0.14
      if (Math.abs(slot.targetPtrX - slot.ptrX) > 0.004 || Math.abs(slot.targetPtrY - slot.ptrY) > 0.004) {
        this.boostUntil = Math.max(this.boostUntil, now + 180)
      }

      const cfg = slot.config
      const cover = computeCoverTransform(texEntry.w, texEntry.h, cssW, cssH, cfg.cropX, cfg.cropY)

      // Draw into TOP-LEFT (0, 0, w, h) in 2D top-down coords -> WebGL y = maxH - h
      const glY = maxH - h
      gl.viewport(0, glY, w, h)
      gl.scissor(0, glY, w, h)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.bindTexture(gl.TEXTURE_2D, texEntry.tex)

      gl.uniform4f(u.uCover, cover.offX, cover.offY, cover.visX, cover.visY)
      gl.uniform2f(u.uAnchor, cfg.anchorX, cfg.anchorY)
      gl.uniform2f(u.uSize, cssW, cssH)
      gl.uniform2f(u.uPointer, slot.ptrX, slot.ptrY)
      gl.uniform1f(u.uTime, elapsed)
      gl.uniform1f(u.uPeriod, cfg.period)
      gl.uniform1f(u.uPhase, cfg.phase)
      gl.uniform1f(u.uSeed, cfg.seed)
      gl.uniform1f(u.uKind, slot.kindNum)
      gl.uniform1f(u.uStyle, cfg.mood.style)
      gl.uniform3f(u.uAccent, cfg.mood.accent[0], cfg.mood.accent[1], cfg.mood.accent[2])
      gl.uniform3f(u.uSecondary, cfg.mood.secondary[0], cfg.mood.secondary[1], cfg.mood.secondary[2])
      gl.uniform1f(u.uShimmer, cfg.mood.shimmer)
      gl.uniform1f(u.uMoteAlpha, cfg.mood.moteAlpha)

      gl.drawArrays(gl.TRIANGLES, 0, 6)

      slot.ctx2d.clearRect(0, 0, w, h)
      slot.ctx2d.drawImage(this.glCanvas, 0, 0, w, h, 0, 0, w, h)
      if (!slot.painted) {
        slot.painted = true
        slot.onFirstFrame?.()
      }
    }
  }
}

let singletonEngine = null

export function getLivePortraitEngine() {
  if (!singletonEngine) {
    singletonEngine = new SharedLivePortraitEngine()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && singletonEngine.slots.size) {
          singletonEngine.lastDrawAt = 0
          singletonEngine.kickLoop()
        } else if (document.hidden) {
          singletonEngine.stopLoop()
        }
      })
    }
  }
  return singletonEngine
}
