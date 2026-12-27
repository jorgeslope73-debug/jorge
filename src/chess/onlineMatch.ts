import { Chess } from 'chess.js'
import type { Color, Move } from 'chess.js'
import { Peer } from 'peerjs'
import type { DataConnection } from 'peerjs'
import { initialMatchState, noRematch, oppositeColor } from './matchState'
import type { ChatMessage, MatchMode, MatchState } from './matchState'
export type { ChatMessage, MatchMode, MatchState } from './matchState'

const channelLabel = 'jorge-ajedrez-v1'
const idPattern = /^[a-zA-Z0-9_-]{1,96}$/
const squarePattern = /^[a-h][1-8]$/
const timeoutMs = 18000
const chatLimit = 80
const chatLength = 240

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

function isChatMessage(data: unknown): data is ChatMessage {
  return record(data) && Number.isSafeInteger(data.id) && (data.color === 'w' || data.color === 'b') &&
    typeof data.text === 'string' && data.text.length > 0 && data.text.length <= chatLength
}

export class OnlineMatch {
  private readonly peer: Peer | null = null
  private game = new Chess()
  private readonly connections = new Set<DataConnection>()
  private readonly update: (state: MatchState) => void
  private readonly mode: MatchMode
  private state: MatchState
  private active: DataConnection | null = null
  private reservedToken: string | null = null
  private timer: number | undefined
  private closed = false
  private retryTimer: number | undefined
  private retries = 0
  private hiddenAt: number | null = null

  // A mobile browser can suspend signalling while the user shares an invite.
  // Refresh only an idle room, preserving its ID and any established game.
  private onVisibility = () => {
    if (document.hidden) {
      this.hiddenAt = Date.now()
      return
    }
    const paused = this.hiddenAt !== null && Date.now() - this.hiddenAt > 5000
    this.hiddenAt = null
    if (paused) this.refreshRoom()
  }

  private refreshRoom = () => {
    const peer = this.peer
    if (this.closed || !peer || peer.destroyed || !this.state.room || this.active ||
      this.connections.size || this.state.status !== 'waiting') return
    if (peer.disconnected) peer.reconnect()
    else if (peer.open) peer.disconnect() // The disconnected handler re-registers the same ID.
  }

  constructor(mode: MatchMode, update: (state: MatchState) => void) {
    this.mode = mode
    this.update = update
    this.state = initialMatchState(mode)
    if (mode.role === 'host' && mode.saved) {
      try {
        for (const san of mode.saved.moves) this.game.move(san)
        if (this.game.isGameOver()) throw Error('Finished game')
      } catch {
        this.set({ moves: [], status: 'error', message: 'No se pudo recuperar la partida guardada.' })
        return
      }
    }
    if (mode.role === 'guest' && !idPattern.test(mode.room)) {
      this.fail('El enlace de invitación no es válido.')
      return
    }

    const peer = new Peer()
    let peerOpened = false
    this.peer = peer
    if (mode.role === 'host') {
      document.addEventListener('visibilitychange', this.onVisibility)
      window.addEventListener('online', this.refreshRoom)
    }
    this.timer = window.setTimeout(() => this.fail('No se pudo contactar con el servicio de conexión. Reintenta la conexión.'), timeoutMs)
    peer.on('open', (id) => {
      if (this.closed || this.state.status === 'error') return
      peerOpened = true
      if (mode.role === 'guest') {
        if (!this.active && this.retryTimer === undefined) this.join(peer, mode.room)
      } else {
        window.clearTimeout(this.timer)
        this.set({ room: id, message: '', status: this.active?.open ? 'ready' : this.reservedToken ? 'disconnected' : 'waiting' })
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
      if (peerOpened) {
        if (mode.role === 'host' && !this.active) this.set({ message: 'Recuperando la conexión de la sala…' })
        window.clearTimeout(this.retryTimer)
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = undefined
          if (!this.closed && !peer.destroyed && peer.disconnected) peer.reconnect()
        }, 800)
      }
      else this.fail('No se pudo contactar con el servicio de conexión. Vuelve a intentarlo.')
    })
    peer.on('error', (error) => {
      if (this.active?.open && (mode.role === 'host' || this.state.status === 'ready') && !peer.destroyed) return
      if (error.type === 'peer-unavailable' && mode.role === 'guest') {
        if (this.state.status !== 'connecting' || !this.active || this.active.open) return
        const previous = this.active
        this.active = null
        previous.close()
        if (this.retries >= 4) {
          this.fail('No se encontró al anfitrión. Pídele que vuelva al juego. Si ha recargado la página, necesitas un enlace nuevo.')
          return
        }
        window.clearTimeout(this.timer)
        this.set({ message: 'Esperando al anfitrión. Si ha compartido por WhatsApp, debe volver al juego. Reintentando…' })
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = undefined
          if (!this.closed && peer.open && !this.active && this.state.status === 'connecting') this.join(peer, mode.room)
        }, [1500, 3000, 5000, 8000][this.retries++])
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
    window.clearTimeout(this.retryTimer)
    window.clearTimeout(this.timer)
    this.set({ status: 'error', pending: false, message, rematch: noRematch(), rematchSupported: false })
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
      this.set({ status: 'disconnected', message: '', rematch: noRematch(), rematchSupported: false })
    }
    connection.on('close', onClose)
    connection.on('error', () => { onClose(); connection.close() })
    connection.on('data', (data: unknown) => {
      if (this.closed || !record(data)) return
      if (data.type === 'join' && typeof data.token === 'string' && idPattern.test(data.token)) {
        if (this.state.hostColor === 'b' && data.supportsHostColor !== true) {
          void connection.send({ type: 'upgrade-required' })
          return
        }
        if (this.reservedToken && this.reservedToken !== data.token) {
          void connection.send({ type: 'occupied' })
          return
        }
        window.clearTimeout(deadline)
        this.reservedToken = data.token
        const previous = this.active
        this.active = connection
        if (previous !== connection) previous?.close()
        const rematchSupported = data.supportsRematch === true
        this.set({ status: 'ready', message: '', rematchSupported, rematch: previous === connection && rematchSupported ? this.state.rematch : noRematch() })
        this.sendState()
        for (let index = 0; index < this.state.chat.length; index += 12) {
          void connection.send({ type: 'chat-messages', messages: this.state.chat.slice(index, index + 12) })
        }
      } else if (this.active === connection && data.type === 'chat' && typeof data.text === 'string') {
        this.appendChat(oppositeColor(this.state.hostColor), data.text)
      } else if (this.active === connection && data.type === 'rematch') {
        this.acceptRematch(oppositeColor(this.state.hostColor), data.round)
      } else if (this.active === connection && data.type === 'move') {
        const move = moveFrom(data)
        const sameRound = data.round === this.state.round || (data.round === undefined && this.state.round === 1)
        const played = move && sameRound && data.revision === this.state.moves.length && this.game.turn() === oppositeColor(this.state.hostColor) && this.apply(move)
        this.sendState(!played)
      }
    })
  }

  private join(peer: Peer, room: string) {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.fail('No se completó la conexión entre los dispositivos. Mantén el juego abierto en ambos y prueba otra red.'), timeoutMs)
    const token = guestToken(room)
    const connection = peer.connect(room, { label: channelLabel, reliable: true, serialization: 'json' })
    this.active = connection
    connection.on('open', () => {
      if (!this.closed && this.active === connection) void connection.send({ type: 'join', token, supportsRematch: true, supportsHostColor: true })
    })
    connection.on('data', (data: unknown) => {
      if (this.closed || this.active !== connection || !record(data)) return
      if (data.type === 'occupied') {
        this.fail('La partida ya tiene dos jugadores.')
        return
      }
      if (data.type === 'upgrade-required') {
        this.fail('Actualiza el juego para poder continuar esta partida guardada.')
        return
      }
      if (data.type === 'chat-messages' && Array.isArray(data.messages) && data.messages.length <= 12 && data.messages.every(isChatMessage)) {
        const lastId = this.state.chat.at(-1)?.id ?? 0
        const fresh = data.messages.filter(({ id }) => id > lastId)
        this.set({ chat: [...this.state.chat, ...fresh].slice(-chatLimit),
          received: this.state.received + fresh.filter(m => m.color === this.state.hostColor).length })
        return
      }
      if (data.type !== 'state' || !Array.isArray(data.moves) || data.moves.length > 20000) return
      const hostColor = data.hostColor === undefined ? 'w' : data.hostColor
      if ((hostColor !== 'w' && hostColor !== 'b') || (this.state.status === 'ready' && hostColor !== this.state.hostColor)) return
      const round = data.round === undefined ? 1 : data.round
      if (typeof round !== 'number' || !Number.isSafeInteger(round) || round < this.state.round ||
        (round === this.state.round && data.moves.length < this.state.moves.length)) return
      if (!data.moves.every((move): move is string => typeof move === 'string' && move.length <= 12)) return
      const position = new Chess()
      try {
        for (const move of data.moves) position.move(move)
      } catch { return }
      this.game = position
      const pending = this.state.pending && round === this.state.round && data.moves.length === this.state.moves.length && data.invalid !== true
      if (!pending) window.clearTimeout(this.timer)
      const rematch = data.rematch
      const rematchSupported = data.rematchSupported === true && record(rematch) && typeof rematch.w === 'boolean' && typeof rematch.b === 'boolean'
      const votes = rematchSupported && record(rematch) && position.isGameOver()
        ? { w: rematch.w === true, b: rematch.b === true }
        : noRematch()
      this.set({ status: 'ready', hostColor, round, moves: data.moves, pending, rematchSupported, rematch: votes, message: data.invalid === true ? 'La jugada no se pudo aplicar. Prueba otra vez.' : '' })
    })
    const disconnected = () => {
      if (this.closed || this.active !== connection) return
      this.active = null
      window.clearTimeout(this.timer)
      this.set({ status: 'disconnected', pending: false, message: '', rematch: noRematch(), rematchSupported: false })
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
    if (this.active?.open) void this.active.send({
      type: 'state', hostColor: this.state.hostColor, round: this.state.round, moves: this.state.moves, invalid,
      rematch: this.state.rematch, rematchSupported: this.state.rematchSupported,
    })
  }

  private acceptRematch(color: Color, round: unknown) {
    if (this.state.status !== 'ready' || !this.active?.open || !this.state.rematchSupported ||
      round !== this.state.round || !this.game.isGameOver()) return false
    const rematch = { ...this.state.rematch, [color]: true }
    if (rematch.w && rematch.b) {
      this.game.reset()
      this.set({ round: this.state.round + 1, moves: [], rematch: noRematch(), pending: false, message: '' })
    } else {
      this.set({ rematch })
    }
    this.sendState()
    return true
  }

  requestRematch() {
    if (this.state.status !== 'ready' || !this.active?.open || !this.state.rematchSupported || !this.game.isGameOver()) return false
    if (this.mode.role === 'host') return this.acceptRematch(this.state.hostColor, this.state.round)
    const color = oppositeColor(this.state.hostColor)
    if (this.state.rematch[color]) return true
    this.set({ rematch: { ...this.state.rematch, [color]: true } })
    void this.active.send({ type: 'rematch', round: this.state.round })
    return true
  }

  private appendChat(color: ChatMessage['color'], text: string) {
    const id = (this.state.chat.at(-1)?.id ?? 0) + 1
    const message = text.trim()
    if (!message || message.length > chatLength) return
    const entry = { id, color, text: message }
    this.set({ chat: [...this.state.chat, entry].slice(-chatLimit),
      received: this.state.received + Number(color !== this.state.hostColor) })
    if (this.active?.open) void this.active.send({ type: 'chat-messages', messages: [entry] })
  }

  sendChat(text: string) {
    if (this.state.status !== 'ready' || !this.active?.open || !text.trim() || text.length > chatLength) return false
    if (this.mode.role === 'host') this.appendChat(this.state.hostColor, text)
    else void this.active.send({ type: 'chat', text })
    return true
  }

  play(move: Move) {
    if (this.state.status !== 'ready' || this.state.pending || !this.active?.open || this.game.isGameOver()) return
    const { from, to, promotion } = move
    const moveData = { from, to, promotion }
    if (this.mode.role === 'host') {
      if (this.game.turn() === this.state.hostColor && this.apply(moveData)) this.sendState()
    } else {
      if (this.game.turn() !== oppositeColor(this.state.hostColor)) return
      this.set({ pending: true, message: '' })
      this.timer = window.setTimeout(() => this.fail('No se confirmó la jugada. Vuelve a conectarte a la partida.'), timeoutMs)
      void this.active.send({ type: 'move', round: this.state.round, revision: this.state.moves.length, ...moveData })
    }
  }

  close() {
    this.closed = true
    if (this.mode.role === 'host') {
      document.removeEventListener('visibilitychange', this.onVisibility)
      window.removeEventListener('online', this.refreshRoom)
    }
    window.clearTimeout(this.retryTimer)
    window.clearTimeout(this.timer)
    this.peer?.destroy()
  }
}
