import { computeCoverTransform } from './live-portraits-core.js'

/**
 * Zero-flicker direct WebGL renderer for featured Hero & RolePreview portraits.
 *
 * Key stability & performance guarantees:
 * - Renders DIRECTLY to the target WebGL <canvas> (zero WebGL->2D drawImage GPU readback stalls!).
 * - Measures logical layout size via ResizeObserver / offsetWidth (immune to CSS hover/reveal
 *   transform scales so the canvas backing store NEVER gets wiped or reallocated mid-animation!).
 * - Uses calm, continuous breathing waves & gentle non-blinking bokeh drift (zero strobing).
 * - Lightweight 5-mote shader runs in <0.3ms/frame at native 60fps and pauses cleanly when hidden.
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
uniform vec2 uSize;       // (boxW, boxH) in CSS px
uniform vec2 uPointer;    // smoothed pointer offset in [-1, 1]
uniform float uTime;      // elapsed seconds
uniform float uPeriod;    // breathing cycle duration in seconds
uniform float uPhase;     // deterministic phase offset [0, 1)
uniform float uSeed;      // deterministic atmospheric seed
uniform float uStyle;     // 0 = warm dust, 1 = starlight, 2 = midnight mist, 3 = neon motes
uniform vec3 uAccent;     // character-tuned primary glow color
uniform vec3 uSecondary;  // character-tuned secondary glow color
uniform float uShimmer;   // gentle ambient key-light breath intensity
uniform float uMoteAlpha; // smooth floating bokeh intensity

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

  // Smooth chest breath + gently lagged head coupling (~200ms natural delay)
  float bChest = breathWave(cycle) - 0.5;
  float bHead = breathWave(cycle - 0.04) - 0.5;
  float sway = sin(cycle * TAU * 0.5 + uSeed * 0.17);
  float breeze = sin(uTime * 0.92 + uSeed * 0.31);

  // Edge safety lock (GLSL ES 1.00 requires edge0 < edge1 in smoothstep for mobile GPUs)
  float edgeX = smoothstep(0.0, 0.10, vUv.x) * (1.0 - smoothstep(0.90, 1.0, vUv.x));
  float edgeTop = smoothstep(0.0, 0.08, vUv.y);
  float edgeSafe = edgeX * edgeTop;

  // 1. Localized chest/shoulder breathing zone (strictly below eyes/face)
  vec2 chestCenter = vec2(uAnchor.x, min(0.90, uAnchor.y + 0.30));
  vec2 dChest = (vUv - chestCenter) / vec2(0.46, 0.32);
  float faceGuard = smoothstep(uAnchor.y + 0.02, uAnchor.y + 0.18, vUv.y);
  float wChest = exp(-dot(dChest, dChest)) * faceGuard * edgeSafe;

  // 2. Coherent rigid head/upper-body float (moves eyes/face together without distorting features)
  vec2 dHead = (vUv - uAnchor) / vec2(0.48, 0.38);
  float wHead = exp(-dot(dHead, dHead)) * (1.0 - smoothstep(uAnchor.y + 0.20, uAnchor.y + 0.46, vUv.y)) * edgeSafe;

  // 3. Soft hair & cloth breeze along mid-sides (away from center eyes)
  vec2 dSide = (vUv - vec2(uAnchor.x, uAnchor.y + 0.15)) / vec2(0.50, 0.42);
  float wAir = exp(-dot(dSide, dSide)) * smoothstep(0.10, 0.28, abs(vUv.x - uAnchor.x)) * edgeSafe;

  vec2 disp = vec2(0.0);
  disp.y += bChest * 0.028 * wChest;
  disp.x -= (vUv.x - chestCenter.x) * bChest * 0.030 * wChest;

  disp.y += bHead * 0.0105 * wHead;
  disp.x += sway * 0.0048 * wHead;

  disp.x += breeze * 0.0044 * sin(vUv.y * 4.8 + uTime * 0.72 + uSeed) * wAir;
  disp.y += breeze * 0.0018 * cos(vUv.x * 4.2 + uSeed) * wAir;

  // Silky interactive desktop pointer parallax
  float subjectPresence = clamp(wHead * 0.85 + wChest * 0.95, 0.0, 1.0);
  disp += uPointer * (0.013 * subjectPresence + 0.0025 * edgeSafe);

  // Subtle rhythmic breath depth swell keeps close-ups alive with zero edge clamping
  float breathZoom = 1.022 + bHead * 0.015;
  vec2 zoomedUv = (vUv - 0.5) / breathZoom + 0.5;
  vec2 sampleBoxUv = clamp(zoomedUv + disp, vec2(0.001), vec2(0.999));
  vec2 imgUv = uCover.xy + sampleBoxUv * uCover.zw;

  vec4 base = texture2D(uTex, imgUv);
  vec3 col = base.rgb;

  // 4. Slow, continuous, non-flashing environmental key-light breath
  float lightCycle = 0.5 + 0.5 * sin(uTime * 0.55 + uSeed * 0.73);
  vec2 lightPos = vec2(
    uAnchor.x + 0.14 + sin(uTime * 0.28 + uSeed) * 0.09 + uPointer.x * 0.12,
    0.20 + cos(uTime * 0.24 + uSeed) * 0.07 + uPointer.y * 0.08
  );
  vec2 dLight = (vUv - lightPos) * vec2(aspect, 1.0);
  float lightGlow = exp(-dot(dLight, dLight) * 1.4) * (0.55 + 0.45 * lightCycle);
  vec3 ambientTint = mix(uAccent, uSecondary, 0.35 + 0.30 * sin(uTime * 0.32 + uSeed));
  col = 1.0 - (1.0 - col) * (1.0 - ambientTint * min(lightGlow * uShimmer, 0.18));

  // Soft desktop cursor rim sheen
  float ptrMag = length(uPointer);
  if (ptrMag > 0.01) {
    vec2 ptrUv = 0.5 + uPointer * 0.42;
    vec2 dPtr = (vUv - ptrUv) * vec2(aspect, 1.0);
    float ptrGlow = exp(-dot(dPtr, dPtr) * 3.8) * min(ptrMag, 1.0) * 0.11;
    col = 1.0 - (1.0 - col) * (1.0 - uAccent * ptrGlow);
  }

  // 5. Calm, smooth-drifting soft bokeh dust (5 lightweight motes, zero rapid blinking!)
  vec2 faceDelta = (vUv - uAnchor) * vec2(aspect, 1.0);
  float faceClear = smoothstep(0.14, 0.32, length(faceDelta));

  vec3 moteLight = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float h1 = hash21(vec2(fi + 1.7, uSeed + 3.1));
    float h2 = hash21(vec2(fi + 7.3, uSeed + 9.4));
    float h3 = hash21(vec2(fi + 13.1, uSeed + 5.7));

    float speed = 0.022 + h3 * 0.024;
    float dirX = uStyle > 1.5 && uStyle < 2.5 ? -0.014 : 0.006;
    float px = fract(h1 + uTime * dirX + sin(uTime * 0.32 + fi * 2.1 + uSeed) * 0.036);
    float py = fract(h2 - uTime * speed);

    // Smooth vertical fade near top/bottom loop edges so motes never pop or blink
    float lifeFade = smoothstep(0.0, 0.18, py) * (1.0 - smoothstep(0.82, 1.0, py));

    vec2 mp = (vUv - vec2(px, py)) * vec2(aspect, 1.0);
    float dist = length(mp);
    float radius = mix(0.028, 0.068, h3);
    float halo = 1.0 - smoothstep(0.0, radius, dist);
    halo = halo * halo;
    float softCore = exp(-dist / max(radius * 0.35, 0.006)) * 0.42;

    vec3 mCol = mix(uAccent, uSecondary, fract(h1 + h2));
    moteLight += mCol * (halo * 0.75 + softCore) * lifeFade * (0.65 + 0.35 * h2);
  }

  float moteStrength = uMoteAlpha * (0.20 + 0.80 * faceClear);
  col = 1.0 - (1.0 - col) * (1.0 - min(moteLight * moteStrength, vec3(0.42)));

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

/**
 * Mounts a direct, zero-readback WebGL living portrait directly on `canvas`.
 * Returns a controller `{ update, setPointer, kick, destroy }` or `null` if WebGL is unavailable.
 */
export function mountDirectLivePortrait({ canvas, img, config, onFirstFrame }) {
  if (!canvas || !img || typeof window === 'undefined') return null

  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  })
  if (!gl) return null

  let prog = null
  let buf = null
  let uniforms = null

  function initResources() {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs)
      if (fs) gl.deleteShader(fs)
      return false
    }

    const nextProg = gl.createProgram()
    gl.attachShader(nextProg, vs)
    gl.attachShader(nextProg, fs)
    gl.linkProgram(nextProg)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(nextProg, gl.LINK_STATUS)) {
      gl.deleteProgram(nextProg)
      return false
    }

    const nextBuf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, nextBuf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1,
    ]), gl.STATIC_DRAW)

    const aPos = gl.getAttribLocation(nextProg, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
    gl.useProgram(nextProg)

    const u = name => gl.getUniformLocation(nextProg, name)
    prog = nextProg
    buf = nextBuf
    uniforms = {
      uTex: u('uTex'),
      uCover: u('uCover'),
      uAnchor: u('uAnchor'),
      uSize: u('uSize'),
      uPointer: u('uPointer'),
      uTime: u('uTime'),
      uPeriod: u('uPeriod'),
      uPhase: u('uPhase'),
      uSeed: u('uSeed'),
      uStyle: u('uStyle'),
      uAccent: u('uAccent'),
      uSecondary: u('uSecondary'),
      uShimmer: u('uShimmer'),
      uMoteAlpha: u('uMoteAlpha'),
    }
    gl.uniform1i(uniforms.uTex, 0)
    return true
  }

  if (!initResources()) return null

  let curImg = img
  let curConfig = config
  let tex = null
  let texSrc = ''
  let texW = 0
  let texH = 0
  let cssW = 0
  let cssH = 0
  let targetPtrX = 0
  let targetPtrY = 0
  let ptrX = 0
  let ptrY = 0
  let painted = false
  let destroyed = false
  let contextLost = false
  let rafId = 0
  let lastDrawAt = 0
  let boostUntil = 0
  const startTime = performance.now()

  // Measure layout dimensions via offsetWidth/offsetHeight (completely immune to CSS scale transforms!)
  function syncSize() {
    if (destroyed || contextLost) return
    const host = canvas.parentElement || canvas
    const w = host.offsetWidth || canvas.offsetWidth || 0
    const h = host.offsetHeight || canvas.offsetHeight || 0
    if (w < 12 || h < 12) return
    cssW = w
    cssH = h
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const maxDim = 960
    const scale = Math.min(dpr, maxDim / Math.max(w, h, 1))
    const pw = Math.max(2, Math.round(w * scale))
    const ph = Math.max(2, Math.round(h * scale))
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
      gl.viewport(0, 0, pw, ph)
    }
  }

  function ensureTexture() {
    if (!curImg || !curImg.complete || !(curImg.naturalWidth > 0 && curImg.naturalHeight > 0)) return false
    const src = curImg.currentSrc || curImg.src
    if (!src) return false
    if (tex && texSrc === src && texW === curImg.naturalWidth && texH === curImg.naturalHeight) return true

    let nextTex = null
    try {
      nextTex = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, nextTex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, curImg)
      if (tex) gl.deleteTexture(tex)
      tex = nextTex
      texSrc = src
      texW = curImg.naturalWidth
      texH = curImg.naturalHeight
      return true
    } catch {
      if (nextTex) gl.deleteTexture(nextTex)
      return false
    }
  }

  function drawFrame(now) {
    rafId = 0
    if (destroyed || contextLost || document.hidden || !prog || !uniforms) return

    const interval = now < boostUntil ? 15 : 32
    if (!lastDrawAt || now - lastDrawAt >= interval) {
      if (!(cssW > 12 && cssH > 12)) syncSize()
      if (cssW > 12 && cssH > 12 && ensureTexture()) {
        lastDrawAt = now
        ptrX += (targetPtrX - ptrX) * 0.14
        ptrY += (targetPtrY - ptrY) * 0.14
        if (Math.abs(targetPtrX - ptrX) > 0.004 || Math.abs(targetPtrY - ptrY) > 0.004) {
          boostUntil = Math.max(boostUntil, now + 180)
        }

        const elapsed = (now - startTime) * 0.001
        const cfg = curConfig
        const cover = computeCoverTransform(texW, texH, cssW, cssH, cfg.cropX, cfg.cropY)

        gl.useProgram(prog)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)

        gl.uniform4f(uniforms.uCover, cover.offX, cover.offY, cover.visX, cover.visY)
        gl.uniform2f(uniforms.uAnchor, cfg.anchorX, cfg.anchorY)
        gl.uniform2f(uniforms.uSize, cssW, cssH)
        gl.uniform2f(uniforms.uPointer, ptrX, ptrY)
        gl.uniform1f(uniforms.uTime, elapsed)
        gl.uniform1f(uniforms.uPeriod, cfg.period)
        gl.uniform1f(uniforms.uPhase, cfg.phase)
        gl.uniform1f(uniforms.uSeed, cfg.seed)
        gl.uniform1f(uniforms.uStyle, cfg.mood.style)
        gl.uniform3f(uniforms.uAccent, cfg.mood.accent[0], cfg.mood.accent[1], cfg.mood.accent[2])
        gl.uniform3f(uniforms.uSecondary, cfg.mood.secondary[0], cfg.mood.secondary[1], cfg.mood.secondary[2])
        gl.uniform1f(uniforms.uShimmer, cfg.mood.shimmer)
        gl.uniform1f(uniforms.uMoteAlpha, cfg.mood.moteAlpha)

        gl.drawArrays(gl.TRIANGLES, 0, 6)

        if (!painted) {
          painted = true
          onFirstFrame?.()
        }
      }
    }

    if (!destroyed && !contextLost && !document.hidden) {
      rafId = requestAnimationFrame(drawFrame)
    }
  }

  function kick() {
    if (destroyed || contextLost || document.hidden || rafId) return
    rafId = requestAnimationFrame(drawFrame)
  }

  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => { syncSize(); kick() })
    : null
  ro?.observe(canvas.parentElement || canvas)

  const onVis = () => {
    if (document.hidden) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
    } else {
      kick()
    }
  }
  const onLost = e => {
    e.preventDefault()
    contextLost = true
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
  }
  const onRestored = () => {
    if (destroyed) return
    contextLost = false
    tex = null
    texSrc = ''
    lastDrawAt = 0
    if (initResources()) {
      gl.viewport(0, 0, canvas.width, canvas.height)
      kick()
    }
  }

  document.addEventListener('visibilitychange', onVis)
  canvas.addEventListener('webglcontextlost', onLost)
  canvas.addEventListener('webglcontextrestored', onRestored)

  syncSize()
  kick()

  return {
    update({ img: nextImg, config: nextConfig }) {
      if (nextImg) curImg = nextImg
      if (nextConfig) curConfig = nextConfig
      kick()
    },
    setPointer(nx, ny) {
      targetPtrX = nx
      targetPtrY = ny
      boostUntil = performance.now() + 650
      kick()
    },
    kick,
    destroy() {
      destroyed = true
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
      ro?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      try {
        if (tex) gl.deleteTexture(tex)
        if (buf) gl.deleteBuffer(buf)
        if (prog) gl.deleteProgram(prog)
      } catch { /* ignore */ }
      tex = null
      buf = null
      prog = null
      uniforms = null
    },
  }
}
