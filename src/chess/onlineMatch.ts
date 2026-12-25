import { Chess } from 'chess.js'
import type { Move } from 'chess.js'
import { Peer } from 'peerjs'
import type { DataConnection } from 'peerjs'

export type MatchMode = { role: 'host' } | { role: 'guest'; room: string }
export type MatchStatus = 'connecting' | 'waiting' | 'ready' | 'disconnected' | 'error'
export type MatchState = {
  status: MatchStatus
  room: string | null
  moves: string[]
  pending: boolean
  message: string
}

const channelLabel = 'jorge-ajedrez-v1'
const idPattern = /^[a-zA-Z0-9_-]{1,96}$/
const squarePattern = /^[a-h][1-8]$/
const timeoutMs = 18000

export function initialMatchState(): MatchState {
  return { status: 'connecting', room: null, moves: [], pending: false, message: '' }
}

function guestToken(room: string) {
  const key = `jorge:ajedrez:invitado:${room}`
  const token = window.crypto.randomUUID()
  try {
    const saved = localStorage.getItem(key)
    if (saved && idPattern.test(saved)) return saved
    localStorage.setItem(key, token)
  } catch { /* The guest can still play without storage. */ }
  return token
}

function record(data: unknown): data is Record<string, unknown> {
  return Boolean(data && typeof data === 'object' && !Array.isArray(data))
}

function moveFrom(data: Record<string, unknown>) {
  const { from, to, promotion } = data
  if (typeof from !== 'string' || typeof to !== 'string' || !squarePattern.test(from) || !squarePattern.test(to)) return null
  if (promotion === undefined) return { from, to }
  if (typeof promotion === 'string' && /^[qrbn]$/.test(promotion)) return { from, to, promotion }
  return null
}

export class OnlineMatch {
  private readonly peer: Peer | null = null
  private readonly game = new Chess()
  private readonly connections = new Set<DataConnection>()
  private readonly update: (state: MatchState) => void
  private readonly mode: MatchMode
  private state = initialMatchState()
  private active: DataConnection | null = null
  private reservedToken: string | null = null
  private timer: number | undefined
  private closed = false

  constructor(mode: MatchMode, update: (state: MatchState) => void) {
    this.mode = mode
    this.update = update
    if (mode.role === 'guest' && !idPattern.test(mode.room)) {
      this.fail('El enlace de invitación no es válido.')
      return
    }

    const peer = new Peer()
    let peerOpened = false
    this.peer = peer
    this.timer = window.setTimeout(() => this.fail('Se agotó el tiempo de conexión. Vuelve a intentarlo.'), timeoutMs)
    peer.on('open', (id) => {
      if (this.closed || this.state.status === 'error') return
      peerOpened = true
      if (mode.role === 'guest') {
        if (!this.active) this.join(peer, mode.room)
      } else {
        window.clearTimeout(this.timer)
        this.set({ room: id, status: this.active?.open ? 'ready' : this.reservedToken ? 'disconnected' : 'waiting' })
      }
    })
    peer.on('connection', (connection) => {
      if (mode.role !== 'host' || connection.label !== channelLabel || this.connections.size >= 4) {
        connection.close()
        return
      }
      this.accept(connection)
    })
    peer.on('disconnected', () => {
      if (this.closed || peer.destroyed || this.state.status === 'error') return
      if (peerOpened) peer.reconnect()
      else this.fail('No se pudo contactar con el servicio de conexión. Vuelve a intentarlo.')
    })
    peer.on('error', (error) => {
      if (this.active?.open && (mode.role === 'host' || this.state.status === 'ready') && !peer.destroyed) return
      if (error.type === 'peer-unavailable' && mode.role === 'guest') {
        this.fail('No se encontró al anfitrión. Comprueba que tenga abierta la partida.')
      } else if (mode.role === 'guest' || !this.state.room || peer.destroyed) {
        this.fail('No se pudo establecer la conexión en red. Vuelve a intentarlo.')
      }
    })
  }

  private set(patch: Partial<MatchState>) {
    if (this.closed) return
    this.state = { ...this.state, ...patch }
    this.update(this.state)
  }

  private fail(message: string) {
    window.clearTimeout(this.timer)
    this.set({ status: 'error', pending: false, message })
    const connection = this.active
    this.active = null
    connection?.close()
  }

  private accept(connection: DataConnection) {
    this.connections.add(connection)
    const deadline = window.setTimeout(() => {
      this.connections.delete(connection)
      if (this.active !== connection) connection.close()
    }, timeoutMs)
    const onClose = () => {
      window.clearTimeout(deadline)
      this.connections.delete(connection)
      if (this.active !== connection) return
      this.active = null
      this.set({ status: 'disconnected', message: '' })
    }
    connection.on('close', onClose)
    connection.on('error', () => { onClose(); connection.close() })
    connection.on('data', (data: unknown) => {
      if (this.closed || !record(data)) return
      if (data.type === 'join' && typeof data.token === 'string' && idPattern.test(data.token)) {
        if (this.reservedToken && this.reservedToken !== data.token) {
          void connection.send({ type: 'occupied' })
          return
        }
        window.clearTimeout(deadline)
        this.reservedToken = data.token
        const previous = this.active
        this.active = connection
        if (previous !== connection) previous?.close()
        this.set({ status: 'ready', message: '' })
        this.sendState()
      } else if (this.active === connection && data.type === 'move') {
        const move = moveFrom(data)
        const played = move && data.revision === this.state.moves.length && this.game.turn() === 'b' && this.apply(move)
        this.sendState(!played)
      }
    })
  }

  private join(peer: Peer, room: string) {
    const token = guestToken(room)
    const connection = peer.connect(room, { label: channelLabel, reliable: true, serialization: 'json' })
    this.active = connection
    connection.on('open', () => {
      if (!this.closed && this.active === connection) void connection.send({ type: 'join', token })
    })
    connection.on('data', (data: unknown) => {
      if (this.closed || this.active !== connection || !record(data)) return
      if (data.type === 'occupied') {
        this.fail('La partida ya tiene dos jugadores.')
        return
      }
      if (data.type !== 'state' || !Array.isArray(data.moves) || data.moves.length > 20000 || data.moves.length < this.state.moves.length) return
      if (!data.moves.every((move): move is string => typeof move === 'string' && move.length <= 12)) return
      try {
        const position = new Chess()
        for (const move of data.moves) position.move(move)
      } catch { return }
      window.clearTimeout(this.timer)
      this.set({ status: 'ready', moves: data.moves, pending: false, message: data.invalid ? 'La jugada no se pudo aplicar. Prueba otra vez.' : '' })
    })
    const disconnected = () => {
      if (this.closed || this.active !== connection) return
      this.active = null
      window.clearTimeout(this.timer)
      this.set({ status: 'disconnected', pending: false, message: '' })
    }
    connection.on('close', disconnected)
    connection.on('error', () => { disconnected(); connection.close() })
  }

  private apply(move: { from: string; to: string; promotion?: string }) {
    if (this.game.isGameOver()) return false
    try {
      const { san } = this.game.move(move)
      this.set({ moves: [...this.state.moves, san], message: '' })
      return true
    } catch { return false }
  }

  private sendState(invalid = false) {
    if (this.active?.open) void this.active.send({ type: 'state', moves: this.state.moves, invalid })
  }

  play(move: Move) {
    if (this.state.status !== 'ready' || this.state.pending || !this.active?.open) return
    const { from, to, promotion } = move
    const moveData = { from, to, promotion }
    if (this.mode.role === 'host') {
      if (this.game.turn() === 'w' && this.apply(moveData)) this.sendState()
    } else {
      this.set({ pending: true, message: '' })
      this.timer = window.setTimeout(() => this.fail('No se confirmó la jugada. Vuelve a conectarte a la partida.'), timeoutMs)
      void this.active.send({ type: 'move', revision: this.state.moves.length, ...moveData })
    }
  }

  close() {
    this.closed = true
    window.clearTimeout(this.timer)
    this.peer?.destroy()
  }
}
