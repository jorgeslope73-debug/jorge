import { useState, useSyncExternalStore } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { PlusSquare, Share } from 'lucide-react'

type InstallPrompt = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const android = /Android/i.test(navigator.userAgent)
const display = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)')
const key = 'jorge:ajedrez:instalado'
const changes = new EventTarget()
let promptEvent: InstallPrompt | null = null
let installed = false
try { installed = localStorage.getItem(key) === '1' } catch { /* Private mode. */ }

function markInstalled() {
  installed = true
  promptEvent = null
  try { localStorage.setItem(key, '1') } catch { /* Use session state. */ }
  changes.dispatchEvent(new Event('change'))
}

function standalone() {
  return display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

// Listen during the opening animation, before React mounts the board.
if (ios || android) {
  if (standalone()) markInstalled()
  window.addEventListener('appinstalled', markInstalled)
  window.addEventListener('beforeinstallprompt', event => {
    if (!android || standalone()) return
    event.preventDefault()
    promptEvent = event as InstallPrompt
    // A fresh install offer also covers an uninstall since the last visit.
    installed = false
    try { localStorage.removeItem(key) } catch { /* Private mode. */ }
    changes.dispatchEvent(new Event('change'))
  })
}

function subscribe(update: () => void) {
  changes.addEventListener('change', update)
  display.addEventListener('change', update)
  return () => {
    changes.removeEventListener('change', update)
    display.removeEventListener('change', update)
  }
}

function showOffer() {
  return (ios || android) && !installed && !standalone()
}

export default function InstallGame() {
  const visible = useSyncExternalStore(subscribe, showOffer)
  const [help, setHelp] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!visible) return null

  async function install() {
    const offer = promptEvent
    if (!offer) return setHelp(true)
    promptEvent = null
    setBusy(true)
    try {
      await offer.prompt()
      if ((await offer.userChoice).outcome === 'accepted') markInstalled()
    } catch { setHelp(true) }
    finally { setBusy(false) }
  }

  return <>
    <button className="chess-control chess-install" type="button" disabled={busy} onClick={install}>
      <img src="./assets/knight-180.png" alt="" width="32" height="32" />
      Añadir a pantalla de inicio
      <PlusSquare size={17} aria-hidden="true" />
    </button>
    <Dialog.Root open={help} onOpenChange={setHelp}>
      <Dialog.Portal>
        <Dialog.Overlay className="chess-dialog-overlay" />
        <Dialog.Content className="chess-dialog chess-install-help">
          <img src="./assets/knight-180.png" alt="" width="64" height="64" />
          <Dialog.Title>Ajedrez en tu pantalla de inicio</Dialog.Title>
          <Dialog.Description>Abre el juego desde el icono del caballo.</Dialog.Description>
          {ios ? <ol>
            <li>En Safari, pulsa <Share size={16} aria-hidden="true" /> <b>Compartir</b>. Si no lo ves, abre el menú de la página.</li>
            <li>Elige <b>Añadir a pantalla de inicio</b>.</li>
            <li>Si aparece <b>Abrir como app web</b>, actívalo y pulsa <b>Añadir</b>.</li>
          </ol> : <ol>
            <li>Abre esta página en Chrome y pulsa <b>⋮</b>.</li>
            <li>Elige <b>Añadir a pantalla de inicio</b> o <b>Instalar y crear acceso directo</b>.</li>
            <li>Pulsa <b>Instalar</b> o <b>Crear acceso directo</b> y confirma.</li>
          </ol>}
          <div className="chess-dialog-actions">
            <button type="button" className="chess-control" onClick={markInstalled}>Ya lo tengo</button>
            <Dialog.Close className="chess-control chess-control--primary">Cerrar</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>
}
