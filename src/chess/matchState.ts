import type { Color } from 'chess.js'
import type { SavedGame } from './savedGames'

export type MatchMode = { role: 'host'; saved?: SavedGame; resumeRoom?: string; publicAlias?: string; hostColor?: Color } | { role: 'guest'; room: string; alias?: string; hostColor?: Color }
export type MatchStatus = 'connecting' | 'waiting' | 'ready' | 'disconnected' | 'error'
export type ChatMessage = { id: number; color: Color; text: string }
type RematchVotes = Record<Color, boolean>
export const noRematch = (): RematchVotes => ({ w: false, b: false })
export type MatchState = {
  status: MatchStatus
  terminal?: boolean
  rivalAlias?: string
  myAlias?: string
  publicAlias?: string
  room: string | null
  hostColor: Color
  moves: string[]
  chat: ChatMessage[]
  received: number
  pending: boolean
  message: string
  round: number
  rematch: RematchVotes
  rematchSupported: boolean
}

export function oppositeColor(color: Color): Color {
  return color === 'w' ? 'b' : 'w'
}

export function playerColorFor(mode: MatchMode, state: MatchState): Color {
  return mode.role === 'host' ? state.hostColor : oppositeColor(state.hostColor)
}

export function initialMatchState(mode?: MatchMode): MatchState {
  const hostColor = mode?.role === 'host' ? mode.saved?.color ?? mode.hostColor ?? 'w' : mode?.hostColor ?? 'w'
  return {
    status: 'connecting', room: null, hostColor,
    moves: mode?.role === 'host' && mode.saved ? [...mode.saved.moves] : [],
    chat: [], received: 0, pending: false, message: '', round: 1, rematch: noRematch(), rematchSupported: false,
  }
}

export function validAlias(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N}_. -]{1,20}$/u.test(value) && !!value.trim()
}
