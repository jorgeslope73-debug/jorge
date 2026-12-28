import { Chess } from 'chess.js'
import type { Move } from 'chess.js'
import { forget, playerKey, remember, validRoom } from './resumeMatch'
import { validAlias, initialMatchState, noRematch, playerColorFor } from './matchState'
import type { ChatMessage, MatchMode, MatchState } from './matchState'
export type { ChatMessage, MatchMode, MatchState } from './matchState'

const endpoint = import.meta.env.VITE_CHESS_RELAY
const timeoutMs = 18000
const chatLimit = 80
const chatLength = 240

function record(data: unknown): data is Record<string, unknown> {
  return Boolean(data && typeof data === 'object' && !Array.isArray(data))
}

function isChatMessage(data: unknown): data is ChatMessage {
  return record(data) && Number.isSafeInteger(data.id) && (data.color === 'w' || data.color === 'b') &&
    typeof data.text === 'string' && data.text.length > 0 && data.text.length <= chatLength
}

export class OnlineMatch {
  private game = new Chess()
  private readonly update: (state: MatchState) => void
  private readonly mode: MatchMode
  private state: MatchState
  private socket: WebSocket | null = null
  private readonly key: string
  private historyLoaded = false
  private registered = false
  private terminal = false
  private timer: number | undefined
  private retry: number | undefined
  private heartbeat: number | undefined
  private probe: number | undefined
  private managed = false
  private lastReply = 0
  private attempts = 0
  private closed = false

  constructor(mode: MatchMode, update: (state: MatchState) => void) {
    this.mode = mode
    this.update = update
    this.state = initialMatchState(mode)
    this.key = playerKey(mode) ?? ''
    if (!this.key) {
      this.fail('No se pudo recuperar el acceso a la partida.')
      return
    }
    if (mode.role === 'host' && mode.saved) {
      try {
        for (const san of mode.saved.moves) this.game.move(san)
        if (this.game.isGameOver()) throw Error('Finished game')
      } catch {
        this.set({ moves: [], status: 'error', message: 'No se pudo recuperar la partida guardada.' })
        return
      }
    }
    if (mode.role === 'guest' && !validRoom.test(mode.room)) {
      this.fail('Este enlace es antiguo o incorrecto. Pide una invitación nueva.')
      return
    }
    window.addEventListener('online', this.resume)
    window.addEventListener('pageshow', this.resume)
    document.addEventListener('visibilitychange', this.resume)
    this.connect()
  }

  private set(patch: Partial<MatchState>) {
    if (this.closed) return
    this.state = { ...this.state, ...patch }
    this.update(this.state)
  }

  private disconnect() {
    window.clearTimeout(this.timer)
    window.clearTimeout(this.retry)
    window.clearInterval(this.heartbeat)
    window.clearTimeout(this.probe)
    const socket = this.socket
    this.socket = null
    socket?.close()
  }

  private fail(message: string) {
    this.disconnect()
    this.set({ status: 'error', terminal: this.terminal, pending: false, message, rematch: noRematch(), rematchSupported: false })
  }

  private resume = () => {
    if (this.closed || document.hidden || this.terminal || (!this.registered && this.state.status === 'error')) return
    const socket = this.socket
    if (!socket || socket.readyState > WebSocket.OPEN || Date.now() - this.lastReply > 35000) {
      this.retryConnection()
    } else if (socket.readyState === WebSocket.OPEN) {
      // A suspended mobile tab can report OPEN even after losing its connection.
      window.clearTimeout(this.probe)
      this.probe = window.setTimeout(() => this.reconnect(), 6000)
      if (this.managed) this.send({ type: 'sync' })
      else socket.send('ping')
    }
  }

  private expired() {
    this.terminal = true
    const room = this.state.room ?? (this.mode.role === 'guest' ? this.mode.room : this.mode.resumeRoom)
    const backup = room && forget(room, this.mode.role, true)
    this.fail(backup ? 'Sala cerrada o caducada. Tienes una copia en Partidas guardadas.' :
      'La sala se ha cerrado o ha caducado. Crea una partida nueva.')
  }

  private reconnect() {
    this.disconnect()
    if (this.closed) return
    if (++this.attempts > 12 && !this.registered) {
      this.fail(this.mode.role === 'guest' ? 'No se encontró la sala. Pide un enlace nuevo o reintenta.' : 'No se pudo recuperar la sala. Reintenta la conexión.')
      return
    }
    this.set({ status: 'connecting', pending: false, message: 'Reconectando con la sala…' })
    this.retry = window.setTimeout(() => this.connect(), Math.min(8000, 1000 * this.attempts))
  }

  retryConnection() {
    this.attempts = 0
    this.connect()
  }

  private connect() {
    if (this.closed || this.terminal) return
    this.disconnect()
    this.managed = false
    this.lastReply = Date.now()
    this.set({ status: 'connecting', pending: false, message: 'Conectando con el servidor de ajedrez… El primer arranque puede tardar un minuto.' })
    const socket = new WebSocket(endpoint)
    this.socket = socket
    this.timer = window.setTimeout(() => this.reconnect(), 75000)
    socket.onopen = () => {
      if (socket !== this.socket) return
      this.lastReply = Date.now()
      const mode = this.mode
      this.send({ version: 2, role: mode.role, key: this.key,
        room: mode.role === 'guest' ? mode.room : undefined,
        alias: mode.role === 'guest' && !this.registered ? mode.alias : undefined,
        publicAlias: mode.role === 'host' ? mode.publicAlias : undefined,
        resume: this.registered || (mode.role === 'host' && Boolean(mode.resumeRoom)),
        moves: mode.role === 'host' && !this.registered ? mode.saved?.moves : undefined,
        hostColor: this.state.hostColor })
      this.heartbeat = window.setInterval(() => {
        if (socket !== this.socket) return
        if (Date.now() - this.lastReply > 45000) this.reconnect()
        else if (socket.readyState === WebSocket.OPEN) socket.send('ping')
      }, 20000)
    }
    socket.onclose = ({ code }) => {
      if (socket !== this.socket) return
      if (code === 4001) { this.terminal = true; this.fail('La partida se abrió en otra pestaña.') }
      else if (code === 4004) this.expired()
      else this.reconnect()
    }
    socket.onmessage = ({ data }) => {
      if (socket !== this.socket) return
      this.lastReply = Date.now()
      window.clearTimeout(this.probe)
      if (data === 'pong') return
      const packet: unknown = JSON.parse(data)
      if (!record(packet)) return
      if (packet.event === 'expired') return this.expired()
      if (packet.event === 'missing') return this.reconnect()
      if (packet.event === 'occupied') return this.fail('La partida ya tiene dos jugadores.')
      if (packet.event === 'registered' && typeof packet.room === 'string' && validRoom.test(packet.room)) {
        if (packet.version !== 2 && this.mode.role === 'host') return this.fail('El servidor se está actualizando. Reintenta en un minuto.')
        window.clearTimeout(this.timer)
        this.attempts = 0
        this.registered = true
        this.managed = packet.version === 2
        this.set({ publicAlias: typeof packet.publicAlias === 'string' ? packet.publicAlias : undefined, room: packet.room, status: 'connecting', message: 'Recuperando la posición…' })
      } else if (packet.event === 'away' && this.state.status === 'ready') {
        if (this.managed) this.set({ message: 'Tu rival está ausente. La partida sigue activa.' })
        else this.set({ status: 'disconnected', pending: false, message: 'Esperando al anfitrión…' })
      } else if (packet.event === 'history' && Array.isArray(packet.messages) &&
          packet.messages.length <= chatLimit && packet.messages.every(isChatMessage)) {
        // Initial history is silent. On reconnect, count only missed messages.
        this.receiveChat(packet.messages, true)
        this.historyLoaded = true
      } else if (packet.event === 'data' && record(packet.data)) {
        this.receiveState(packet.data)
      }
    }
  }

  private send(data: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(data))
  }

  private receiveChat(messages: ChatMessage[], history = false) {
    const last = this.state.chat.at(-1)?.id ?? 0
    const fresh = messages.filter(message => message.id > last)
    const myColor = playerColorFor(this.mode, this.state)
    const incoming = history && !this.historyLoaded ? 0 : fresh.filter(m => m.color !== myColor).length
    this.set({
      chat: history ? messages : [...this.state.chat, ...fresh].slice(-chatLimit),
      received: this.state.received + incoming,
    })
  }

  private receiveState(data: Record<string, unknown>) {
    if (data.type === 'chat-messages' && Array.isArray(data.messages) && data.messages.length <= 12 && data.messages.every(isChatMessage)) {
      this.receiveChat(data.messages)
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
    const hostAlias = validAlias(data.hostAlias) ? data.hostAlias : this.state.publicAlias
    const guestAlias = validAlias(data.guestAlias) ? data.guestAlias : undefined
    const waiting = data.waiting === true
    const message = waiting ? (this.state.publicAlias ? 'Sala pública · ' + this.state.publicAlias + ' · Esperando rival…' : 'Esperando al invitado.') :
      data.invalid === true ? 'La jugada no se pudo aplicar. Prueba otra vez.' :
      data.away ? 'Tu rival está ausente. La partida sigue activa.' : ''
    this.set({ status: waiting ? 'waiting' : 'ready', hostColor, round, moves: data.moves,
      myAlias: this.mode.role === 'host' ? hostAlias : guestAlias,
      rivalAlias: this.mode.role === 'host' ? guestAlias : hostAlias,
      pending, rematchSupported, rematch: votes, message })
    remember(this.mode, this.key, this.state)
  }

  setAlias(alias: string) {
    if (this.socket?.readyState !== WebSocket.OPEN || (alias && !validAlias(alias))) return false
    this.send({ type: 'alias', alias })
    return true
  }

  requestRematch() {
    if (this.state.status !== 'ready' || this.socket?.readyState !== WebSocket.OPEN ||
        !this.state.rematchSupported || !this.game.isGameOver()) return false
    this.send({ type: 'rematch', round: this.state.round })
    return true
  }

  sendChat(text: string) {
    if (this.state.status !== 'ready' || this.socket?.readyState !== WebSocket.OPEN || !text.trim() || text.length > chatLength) return false
    this.send({ type: 'chat', text })
    return true
  }

  play(move: Move) {
    if (this.state.status !== 'ready' || this.state.pending || this.socket?.readyState !== WebSocket.OPEN ||
        this.game.isGameOver() || this.game.turn() !== playerColorFor(this.mode, this.state)) return
    const { from, to, promotion } = move
    this.set({ pending: true, message: '' })
    this.timer = window.setTimeout(() => this.reconnect(), timeoutMs)
    this.send({ type: 'move', round: this.state.round, revision: this.state.moves.length, from, to, promotion })
  }

  leaveRoom() {
    if (this.mode.role === 'host' && this.registered) this.send({ type: 'leave' })
    const room = this.state.room ?? (this.mode.role === 'guest' ? this.mode.room : this.mode.resumeRoom)
    if (room && !this.terminal) forget(room, this.mode.role)
    this.close()
  }

  close() {
    this.closed = true
    document.removeEventListener('visibilitychange', this.resume)
    window.removeEventListener('online', this.resume)
    window.removeEventListener('pageshow', this.resume)
    this.disconnect()
  }
}
