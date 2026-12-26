import { Chess } from 'chess.js'
import type { Color, Move } from 'chess.js'
import { initialMatchState, noRematch, oppositeColor } from './matchState'
import type { ChatMessage, MatchMode, MatchState } from './matchState'
export type { ChatMessage, MatchMode, MatchState } from './matchState'

const endpoint = import.meta.env.VITE_CHESS_RELAY
const idPattern = /^[a-f0-9-]{32,64}$/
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
  private game = new Chess()
  private readonly update: (state: MatchState) => void
  private readonly mode: MatchMode
  private state: MatchState
  private socket: WebSocket | null = null
  private readonly key: string
  private reserved: string | undefined
  private timer: number | undefined
  private retry: number | undefined
  private heartbeat: number | undefined
  private lastReply = 0
  private attempts = 0
  private closed = false

  constructor(mode: MatchMode, update: (state: MatchState) => void) {
    this.key = mode.role === 'host' ? window.crypto.randomUUID() : guestToken(mode.room)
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
    if (mode.role === 'guest' && !/^r_[a-f0-9]{40}$/.test(mode.room)) {
      this.fail('Este enlace es antiguo o incorrecto. Pide una invitación nueva.')
      return
    }
    window.addEventListener('online', this.resume)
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
    const socket = this.socket
    this.socket = null
    socket?.close()
  }

  private fail(message: string) {
    this.disconnect()
    this.set({ status: 'error', pending: false, message, rematch: noRematch(), rematchSupported: false })
  }

  private resume = () => {
    if (this.closed || document.hidden || this.state.status === 'error') return
    if (!this.socket || (this.socket.readyState === WebSocket.OPEN && Date.now() - this.lastReply > 35000)) {
      this.connect()
    } else if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send('ping')
    }
  }

  private reconnect() {
    this.disconnect()
    if (this.closed) return
    if (++this.attempts > 12) {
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
    if (this.closed) return
    this.disconnect()
    this.set({ status: 'connecting', pending: false, message: 'Conectando con el servidor de ajedrez… El primer arranque puede tardar un minuto.' })
    const socket = new WebSocket(endpoint)
    this.socket = socket
    this.timer = window.setTimeout(() => this.reconnect(), 75000)
    socket.onopen = () => {
      if (socket !== this.socket) return
      this.lastReply = Date.now()
      const mode = this.mode
      this.send({ role: mode.role, key: this.key, room: mode.role === 'guest' ? mode.room : undefined, reserved: this.reserved })
      this.heartbeat = window.setInterval(() => {
        if (socket !== this.socket) return
        if (Date.now() - this.lastReply > 45000) this.reconnect()
        else if (socket.readyState === WebSocket.OPEN) socket.send('ping')
      }, 20000)
    }
    socket.onclose = ({ code }) => {
      if (socket !== this.socket) return
      if (code === 4001) this.fail('La partida se abrió en otra pestaña.')
      else if (code === 4004) this.fail('La sala ha caducado. Pide un enlace nuevo.')
      else this.reconnect()
    }
    socket.onmessage = ({ data }) => {
      if (socket !== this.socket) return
      this.lastReply = Date.now()
      if (data === 'pong') return
      const packet: unknown = JSON.parse(data)
      if (!record(packet)) return
      if (packet.event === 'missing') return this.reconnect()
      if (packet.event === 'occupied') return this.fail('La partida ya tiene dos jugadores.')
      if (packet.event === 'registered' && typeof packet.room === 'string') {
        window.clearTimeout(this.timer)
        this.attempts = 0
        if (this.mode.role === 'host') {
          this.set({ room: packet.room, status: this.reserved ? 'disconnected' : 'waiting', message: '' })
        } else {
          this.set({ status: 'connecting', message: 'Esperando a que el anfitrión vuelva al juego…' })
        }
      } else if (packet.event === 'away') {
        window.clearTimeout(this.timer)
        this.set({ status: 'disconnected', pending: false, message: 'Esperando a que vuelva tu rival…', rematch: noRematch() })
      } else if (packet.event === 'joined' && this.mode.role === 'host' && typeof packet.guest === 'string') {
        this.reserved = packet.guest
        this.set({ status: 'ready', message: '', rematchSupported: true })
        this.sendState()
        for (let index = 0; index < this.state.chat.length; index += 12) {
          this.send({ type: 'chat-messages', messages: this.state.chat.slice(index, index + 12) })
        }
      } else if (packet.event === 'data' && record(packet.data)) {
        if (this.mode.role === 'host') this.receiveGuest(packet.data)
        else this.receiveHost(packet.data)
      }
    }
  }

  private send(data: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(data))
  }

  private receiveGuest(data: Record<string, unknown>) {
    if (this.state.status !== 'ready') return
    if (data.type === 'chat' && typeof data.text === 'string') {
      this.appendChat(oppositeColor(this.state.hostColor), data.text)
    } else if (data.type === 'rematch') {
      this.acceptRematch(oppositeColor(this.state.hostColor), data.round)
    } else if (data.type === 'move') {
      const move = moveFrom(data)
      const played = move && data.round === this.state.round && data.revision === this.state.moves.length &&
        this.game.turn() === oppositeColor(this.state.hostColor) && this.apply(move)
      this.sendState(!played)
    }
  }

  private receiveHost(data: Record<string, unknown>) {
    if (data.type === 'chat-messages' && Array.isArray(data.messages) && data.messages.length <= 12 && data.messages.every(isChatMessage)) {
      const lastId = this.state.chat.at(-1)?.id ?? 0
      this.set({ chat: [...this.state.chat, ...data.messages.filter(({ id }) => id > lastId)].slice(-chatLimit) })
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
    if (this.socket?.readyState === WebSocket.OPEN) this.send({
      type: 'state', hostColor: this.state.hostColor, round: this.state.round, moves: this.state.moves, invalid,
      rematch: this.state.rematch, rematchSupported: this.state.rematchSupported,
    })
  }

  private acceptRematch(color: Color, round: unknown) {
    if (this.state.status !== 'ready' || this.socket?.readyState !== WebSocket.OPEN || !this.state.rematchSupported ||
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
    if (this.state.status !== 'ready' || this.socket?.readyState !== WebSocket.OPEN || !this.state.rematchSupported || !this.game.isGameOver()) return false
    if (this.mode.role === 'host') return this.acceptRematch(this.state.hostColor, this.state.round)
    const color = oppositeColor(this.state.hostColor)
    if (this.state.rematch[color]) return true
    this.set({ rematch: { ...this.state.rematch, [color]: true } })
    this.send({ type: 'rematch', round: this.state.round })
    return true
  }

  private appendChat(color: ChatMessage['color'], text: string) {
    const id = (this.state.chat.at(-1)?.id ?? 0) + 1
    const message = text.trim()
    if (!message || message.length > chatLength) return
    const entry = { id, color, text: message }
    this.set({ chat: [...this.state.chat, entry].slice(-chatLimit) })
    if (this.socket?.readyState === WebSocket.OPEN) this.send({ type: 'chat-messages', messages: [entry] })
  }

  sendChat(text: string) {
    if (this.state.status !== 'ready' || this.socket?.readyState !== WebSocket.OPEN || !text.trim() || text.length > chatLength) return false
    if (this.mode.role === 'host') this.appendChat(this.state.hostColor, text)
    else this.send({ type: 'chat', text })
    return true
  }

  play(move: Move) {
    if (this.state.status !== 'ready' || this.state.pending || this.socket?.readyState !== WebSocket.OPEN || this.game.isGameOver()) return
    const { from, to, promotion } = move
    const moveData = { from, to, promotion }
    if (this.mode.role === 'host') {
      if (this.game.turn() === this.state.hostColor && this.apply(moveData)) this.sendState()
    } else {
      if (this.game.turn() !== oppositeColor(this.state.hostColor)) return
      this.set({ pending: true, message: '' })
      this.timer = window.setTimeout(() => this.fail('No se confirmó la jugada. Vuelve a conectarte a la partida.'), timeoutMs)
      this.send({ type: 'move', round: this.state.round, revision: this.state.moves.length, ...moveData })
    }
  }

  close() {
    this.closed = true
    document.removeEventListener('visibilitychange', this.resume)
    window.removeEventListener('online', this.resume)
    this.disconnect()
  }
}
