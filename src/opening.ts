// A short filtered air sweep and a low, decaying impact. No audio download.
function sweep(audio: AudioContext) {
  const t = audio.currentTime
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
  mask.width = 900
  mask.height = 230
  ink.font = 'bold 218px Georgia, serif'
  ink.textAlign = 'center'
  ink.fillText('CHESS', 450, 190, 868)
  const pixels = ink.getImageData(0, 0, 900, 230).data
  const dust: { x: number; y: number; dx: number; dy: number; seed: number }[] = []
  for (let y = 0; y < 230; y += 3) {
    for (let x = 0; x < 900; x += 3) {
      if (pixels[(y * 900 + x) * 4 + 3] < 100) continue
      const angle = Math.random() * 6.283
      const r = 220 + Math.random() * 660
      dust.push({ x: x - 450, y: y - 115, dx: Math.cos(angle) * r,
        dy: Math.sin(angle) * r, seed: Math.random() })
    }
  }
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:9999;background:radial-gradient(ellipse at center,#37243e,#100d19 68%,#08070e);pointer-events:auto'
  canvas.setAttribute('aria-label', 'CHESS')
  canvas.setAttribute('role', 'img')
  document.body.append(canvas)
  let audio: AudioContext | undefined
  function unlock() {
    try {
      audio ??= new AudioContext()
      if (audio.state !== 'running') void audio.resume().catch(() => {})
    } catch { /* Audio is optional. */ }
  }
  unlock()
  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keyup', unlock)
  let done = false
  let sounded = false
  let begin = 0
  function finish() {
    if (done) return
    done = true
    window.clearTimeout(backup)
    window.removeEventListener('pointerdown', unlock)
    window.removeEventListener('keyup', unlock)
    canvas.remove()
    if (audio) void audio.close().catch(() => {})
    start()
  }
  const backup = window.setTimeout(finish, 4700)
  function draw(now: number) {
    if (done || !ctx) return
    if (!begin) begin = now
    const t = (now - begin) / 1000
    if (t >= 3.25) return finish()
    if (t >= 2.08 && t < 2.4 && !sounded && audio?.state === 'running') {
      sounded = true
      try { sweep(audio) } catch { /* Continue the reveal silently. */ }
    }
    const ratio = Math.min(2, devicePixelRatio)
    const w = Math.round(innerWidth * ratio), h = Math.round(innerHeight * ratio)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const scale = Math.min(w / 960, h / 420, ratio) * (.93 + .07 * ease(t / 2.2))
    ctx.setTransform(scale, 0, 0, scale, w / 2, h / 2)
    ctx.clearRect(-w / scale, -h / scale, 2 * w / scale, 2 * h / scale)
    ctx.globalCompositeOperation = 'lighter'
    const fade = ease(t / .35) * (1 - ease((t - 2.48) / .64))
    ctx.fillStyle = '#ffb758'
    for (const p of dust) {
      const incoming = 1 - ease((t - p.seed * .49) / .96)
      const burst = ease((t - 2.06 - (p.x + 450) / 2400 - .14 * p.seed) / .81)
      const x = p.x + incoming * p.dx + burst * (480 + p.dx)
      const y = p.y + incoming * (p.dy + 120 * Math.sin(incoming * 5 + p.seed * 6)) + burst * p.dy
      const size = 1.6 + 2.4 * p.seed
      ctx.globalAlpha = fade * (.32 + .65 * p.seed) * (1 - .63 * incoming)
      ctx.fillRect(x, y, size + burst * 11, size)
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = ease((t - 1.04) / .46) * (1 - ease((t - 2.06) / .24))
    const gold = ctx.createLinearGradient(0, -85, 0, 80)
    gold.addColorStop(0, '#fffbea')
    gold.addColorStop(.5, '#ffd89a')
    gold.addColorStop(.72, '#c78a48')
    gold.addColorStop(1, '#ffe2af')
    ctx.fillStyle = gold
    ctx.font = ink!.font
    ctx.textAlign = 'center'
    ctx.shadowColor = '#ffb25299'
    ctx.shadowBlur = 14 * scale
    ctx.fillText('CHESS', 0, 75, 868)
    ctx.shadowBlur = 0
    requestAnimationFrame(draw)
  }
  requestAnimationFrame(draw)
}
