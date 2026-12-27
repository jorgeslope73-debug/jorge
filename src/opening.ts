// A short filtered air sweep and a low, decaying impact. No audio download.
function sweep(audio: AudioContext, t: number) {
  const buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  const wind = audio.createBufferSource()
  wind.buffer = buffer
  const filter = audio.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.setValueAtTime(380, t)
  filter.frequency.exponentialRampToValueAtTime(4300, t + .24)
  filter.frequency.exponentialRampToValueAtTime(260, t + .86)
  const gain = audio.createGain()
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(.32, t + .22)
  gain.gain.exponentialRampToValueAtTime(.001, t + .91)
  wind.connect(filter).connect(gain).connect(audio.destination)
  wind.start(t)
  const hit = audio.createOscillator()
  const level = audio.createGain()
  hit.frequency.setValueAtTime(165, t + .2)
  hit.frequency.exponentialRampToValueAtTime(48, t + .57)
  level.gain.setValueAtTime(0, t + .2)
  level.gain.linearRampToValueAtTime(.21, t + .22)
  level.gain.exponentialRampToValueAtTime(.001, t + .75)
  hit.connect(level).connect(audio.destination)
  hit.start(t + .2)
  hit.stop(t + .76)
}

function ease(x: number) {
  const p = Math.max(0, Math.min(1, x))
  return p * p * (3 - 2 * p)
}

export function opening(start: () => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return start()
  const canvas = document.createElement('canvas')
  const mask = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const ink = mask.getContext('2d')
  if (!ctx || !ink) return start()
  // Rasterise once. Both the particles and the final title use these exact pixels.
  // Fixed outlines keep the entire crest and baseline inside the mask on iOS,
  // independently of font fallback, text autosizing and browser text metrics.
  const c = 'M88 8 L90 36 H85 C79 15 69 7 53 7 C32 7 24 26 24 50 C24 76 33 93 54 93 C71 93 82 83 88 64 H93 L89 91 Q72 101 51 101 C20 101 1 82 1 51 C1 21 22 -1 52 -1 Q72 -1 88 8Z'
  const h = 'M0 1 H44 V6 L32 9 V44 H73 V9 L61 6 V1 H105 V6 L93 9 V91 L105 94 V99 H61 V94 L73 91 V52 H32 V91 L44 94 V99 H0 V94 L12 91 V9 L0 6Z'
  const e = 'M0 1 H81 L83 27 H78 L70 10 L32 8 V45 H57 L62 32 H67 V66 H62 L57 53 H32 V92 L71 90 L82 70 H87 L83 99 H0 V94 L12 91 V9 L0 6Z'
  const s = 'M69 6 L70 30 H65 C61 15 53 6 38 6 C26 6 19 12 19 21 C19 43 75 37 75 70 C75 89 60 101 36 101 Q16 101 3 94 L1 67 H6 C12 86 21 94 37 94 C51 94 58 87 58 78 C58 55 3 62 3 28 C3 10 18 -1 39 -1 Q56 -1 69 6Z'
  const letters = [[0, c], [103, h], [218, e], [316, s], [403, s]] as const
  const width = 478 * 3
  mask.width = width + 120
  mask.height = 420
  ink.setTransform(3, 0, 0, 3, 60, 60)
  const gold = ink.createLinearGradient(0, 0, 0, 100)
  gold.addColorStop(0, '#fffbea')
  gold.addColorStop(.5, '#ffd89a')
  gold.addColorStop(.72, '#c78a48')
  gold.addColorStop(1, '#ffe2af')
  ink.fillStyle = gold
  for (const [offset, outline] of letters) {
    ink.setTransform(3, 0, 0, 3, 60 + offset * 3, 60)
    ink.fill(new Path2D(outline))
  }
  const pixels = ink.getImageData(0, 0, mask.width, mask.height).data
  const unit = 800 / width
  const step = Math.max(1, Math.round(3 / unit))
  const dust: { x: number; y: number; dx: number; dy: number; seed: number }[] = []
  for (let y = 0; y < mask.height; y += step) {
    for (let x = 0; x < mask.width; x += step) {
      if (pixels[(y * mask.width + x) * 4 + 3] < 100) continue
      const angle = Math.random() * 6.283
      const r = 220 + Math.random() * 660
      dust.push({ x: (x + .5 - mask.width / 2) * unit, y: (y + .5 - mask.height / 2) * unit, dx: Math.cos(angle) * r,
        dy: Math.sin(angle) * r, seed: Math.random() })
    }
  }
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:9999;background:radial-gradient(ellipse at center,#37243e,#100d19 68%,#08070e);pointer-events:auto'
  canvas.setAttribute('aria-label', 'CHESS')
  canvas.setAttribute('role', 'img')
  document.body.append(canvas)
  const cue = 2.08
  const burstEnd = 2.48
  const hint = document.createElement('button')
  hint.type = 'button'
  hint.textContent = 'Activar sonido'
  hint.style.cssText = 'position:fixed;bottom:max(12px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);z-index:10000;padding:10px 18px;border:1px solid #ffb75880;border-radius:24px;background:#100d19;color:#ffe1b6;font:14px system-ui'
  hint.hidden = true
  document.body.append(hint)
  let audio: AudioContext | undefined
  let begin: number | undefined
  let done = false
  let scheduled = false

  function syncAudio() {
    if (done || scheduled || !audio || begin === undefined) return
    const elapsed = (performance.now() - begin) / 1000
    // Allow a late tap during the burst, never over the camera flight.
    hint.hidden = audio.state === 'running' || elapsed >= burstEnd
    if (audio.state !== 'running' || elapsed >= burstEnd) return
    scheduled = true
    try { sweep(audio, audio.currentTime + Math.max(0, cue - elapsed)) }
    catch { /* Continue the reveal silently. */ }
  }

  function unlock() {
    if (done || scheduled || (begin !== undefined && performance.now() - begin >= burstEnd * 1000)) return
    try {
      if (!audio) {
        const Audio = window.AudioContext ??
          (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Audio) return
        audio = new Audio()
        audio.onstatechange = syncAudio
      }
      // Call resume directly in the gesture handler, including on iOS.
      if (audio.state !== 'running') void audio.resume().then(syncAudio).catch(() => {})
      syncAudio()
    } catch { /* Audio is optional. */ }
  }
  unlock()
  const gestures = ['pointerdown', 'touchend', 'click', 'keydown'] as const
  for (const event of gestures) window.addEventListener(event, unlock)
  let knight: ReturnType<typeof import('./knight').openingKnight> | undefined
  let revealed = -1
  const icon = new Image()
  icon.src = './assets/knight-512.png'
  void Promise.all([import('./knight'), icon.decode()]).then(([{ openingKnight }]) => {
    if (!done) knight = openingKnight(icon)
  }).catch(() => { /* Keep the title and particles on devices without WebGL. */ })
  function finish() {
    if (done) return
    done = true
    window.clearTimeout(backup)
    for (const event of gestures) window.removeEventListener(event, unlock)
    hint.remove()
    if (audio) audio.onstatechange = null
    canvas.remove()
    knight?.dispose()
    if (audio) void audio.close().catch(() => {})
    start()
  }
  const backup = window.setTimeout(finish, 4700)
  function draw(now: number) {
    if (done || !ctx) return
    begin ??= now
    const t = (now - begin) / 1000
    if (t >= 3.25) return finish()
    syncAudio()
    const ratio = Math.min(2, devicePixelRatio)
    const w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const fit = Math.min(w / 1040, h / 760, ratio)
    const scale = fit * (.93 + .07 * ease(t / 2.2))
    ctx.setTransform(scale, 0, 0, scale, w / 2, h / 2)
    ctx.clearRect(-w / scale, -h / scale, 2 * w / scale, 2 * h / scale)
    const lift = knight ? 212 : 0
    if (knight) {
      if (revealed < 0) revealed = t
      const opacity = ease((t - revealed) / .48) * (1 - ease((t - cue) / .58))
      if (opacity > 0) {
        ctx.globalAlpha = opacity
        // Enlarge only the knight and its halo, keeping the foot above CHESS.
        // Use the final viewport fit so the zoom stays steady during the reveal.
        const zoom = Math.min(2.32, Math.max(1, (h / fit / 2 - 120) / 370))
        ctx.save()
        ctx.translate(0, 52 + 24 * (1 - opacity))
        ctx.scale(zoom, zoom)
        ctx.translate(0, -64)
        const glow = ctx.createRadialGradient(0, -102, 0, 0, -102, 265)
        glow.addColorStop(0, '#ffb34e47')
        glow.addColorStop(1, '#ffb34e00')
        ctx.fillStyle = glow
        ctx.fillRect(-265, -367, 530, 530)
        try {
          const image = knight.frame(ease(t / 2.7))
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(image, -156, -328, 312, 416)
        } catch {
          knight.dispose()
          knight = undefined
        } finally {
          ctx.restore()
        }
      }
    }
    ctx.translate(0, lift)
    ctx.globalCompositeOperation = 'lighter'
    const fade = ease(t / .35) * (1 - ease((t - burstEnd) / .64))
    const solid = ease((t - 1.12) / .34) * (1 - ease((t - cue) / .22))
    ctx.fillStyle = '#ffb758'
    if (solid < 1) for (const p of dust) {
      const incoming = 1 - ease((t - p.seed * .49) / .96)
      const burst = ease((t - 2.06 - (p.x + 450) / 2400 - .14 * p.seed) / .81)
      const x = p.x + incoming * p.dx + burst * (480 + p.dx)
      const y = p.y + incoming * (p.dy + 120 * Math.sin(incoming * 5 + p.seed * 6)) + burst * p.dy
      const size = 1.6 + 2.4 * p.seed
      ctx.globalAlpha = fade * (1 - solid) * (.32 + .65 * p.seed) * (1 - .63 * incoming)
      ctx.fillRect(x - size / 2, y - size / 2, size + burst * 11, size)
    }
    ctx.globalCompositeOperation = 'source-over'
    if (solid > 0) {
      ctx.globalAlpha = solid
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(mask, -mask.width * unit / 2, -mask.height * unit / 2,
        mask.width * unit, mask.height * unit)
    }
    requestAnimationFrame(draw)
  }
  requestAnimationFrame(draw)
}
