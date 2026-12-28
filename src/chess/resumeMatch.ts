import type { MatchMode, MatchState } from './matchState'
import { playerColorFor } from './matchState'
import { saveLocalGame } from './savedGames'

const last = 'jorge:ajedrez:activa'
const prefix = 'jorge:ajedrez:sesion:'
const lifetime = 24 * 60 * 60 * 1000
const validKey = /^[a-f0-9-]{32,64}$/
export const validRoom = /^r_[a-f0-9]{40}$/

function snapshot(room: string, role: MatchMode['role']) {
  const name = prefix + role + ':' + room
  try {
    const data = JSON.parse(localStorage.getItem(name) ?? 'null')
    if (data && typeof data.key === 'string' && validKey.test(data.key) && data.expires > Date.now()) return data
    localStorage.removeItem(name)
  } catch { /* Storage is optional. */ }
}

export function resumeMode(lastPlayed = false): MatchMode | null {
  try {
    const url = new URL(window.location.href)
    let room = url.searchParams.get('reanudar')
    let role: MatchMode['role'] = 'host'
    if (!room && (lastPlayed || window.matchMedia('(display-mode: standalone)').matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone)) {
      const current = localStorage.getItem(last)
      role = current?.startsWith('guest:') ? 'guest' : 'host'
      room = current?.split(':')[1] ?? null
    }
    if (!room || !validRoom.test(room)) return null
    const saved = snapshot(room, role)
    if (saved?.role === 'host') return { role: 'host', resumeRoom: room }
    if (saved?.role === 'guest') return { role: 'guest', room }
  } catch { /* Start in the lobby. */ }
  return null
}

export function playerKey(mode: MatchMode) {
  if (mode.role === 'host') return mode.resumeRoom ? snapshot(mode.resumeRoom, 'host')?.key as string | undefined : crypto.randomUUID()
  const key = 'jorge:ajedrez:invitado:' + mode.room
  const token = crypto.randomUUID()
  try {
    const saved = localStorage.getItem(key)
    if (saved && validKey.test(saved)) return saved
    localStorage.setItem(key, token)
  } catch { /* Remain connected in this tab. */ }
  return token
}

export function remember(mode: MatchMode, key: string, state: MatchState) {
  const room = state.room
  if (!room) return
  try {
    const id = mode.role + ':' + room
    localStorage.setItem(prefix + id, JSON.stringify({
      role: mode.role, key, moves: state.moves, color: playerColorFor(mode, state), expires: Date.now() + lifetime,
    }))
    localStorage.setItem(last, id)
    if (mode.role === 'guest' && state.publicAlias) {
      const url = new URL(window.location.href)
      if (url.searchParams.get('partida') !== room) {
        url.searchParams.set('partida', room)
        window.history.replaceState(window.history.state, '', url)
      }
    }
    if (mode.role === 'host') {
      const url = new URL(window.location.href)
      if (url.searchParams.get('reanudar') !== room) {
        url.searchParams.set('reanudar', room)
        window.history.replaceState(window.history.state, '', url)
      }
    }
  } catch { /* Do not block a live game if storage is disabled. */ }
}

export function forget(room: string, role: MatchMode['role'], backup = false) {
  const id = role + ':' + room
  const name = prefix + id
  let saved = false
  try {
    const data = snapshot(room, role)
    if (backup && data?.moves?.length) saved = Boolean(saveLocalGame(data.color, data.moves, 'copia-' + room))
    localStorage.removeItem(name)
    if (localStorage.getItem(last) === id) localStorage.removeItem(last)
  } catch { /* Storage is optional. */ }
  return saved
}
