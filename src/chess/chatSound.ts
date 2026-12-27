let audio: AudioContext | undefined

// The first gesture may be the invitation button, before the chat mounts.
export function prepareChatSound() {
  function unlock() {
    try {
      const Context = window.AudioContext ??
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Context || audio?.state === 'running') return
      audio ??= new Context()
      void audio.resume().catch(() => {})
    } catch { /* The visual notice works without audio. */ }
  }
  const gestures = ['pointerdown', 'touchend', 'click', 'keydown'] as const
  for (const event of gestures) window.addEventListener(event, unlock, true)
  return () => {
    for (const event of gestures) window.removeEventListener(event, unlock, true)
    void audio?.close().catch(() => {})
    audio = undefined
  }
}

// A short glass ping with a softer, quickly decaying overtone.
export function chatPing() {
  if (!audio || audio.state !== 'running') return
  const now = audio.currentTime
  for (const [frequency, volume, duration] of [[1040, .095, .39], [2510, .024, .17]]) {
    const tone = audio.createOscillator()
    const envelope = audio.createGain()
    tone.frequency.value = frequency
    envelope.gain.setValueAtTime(0, now)
    envelope.gain.linearRampToValueAtTime(volume, now + .008)
    envelope.gain.exponentialRampToValueAtTime(.0001, now + duration)
    tone.connect(envelope).connect(audio.destination)
    tone.start(now)
    tone.stop(now + duration)
  }
}
