import { Chess } from 'chess.js'
import type { Color } from 'chess.js'

export type SavedGame = {
  id: string
  savedAt: number
  color: Color
  moves: string[]
}

const storageKey = 'jorge:ajedrez:partidas-guardadas-v1'

function validGame(value: unknown): SavedGame | null {
  if (!value || typeof value !== 'object') return null
  const game = value as Partial<SavedGame>
  if (typeof game.id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(game.id) ||
    typeof game.savedAt !== 'number' || !Number.isFinite(game.savedAt) || game.savedAt < 0 || game.savedAt > 8.64e15 ||
    (game.color !== 'w' && game.color !== 'b') || !Array.isArray(game.moves) ||
    game.moves.length === 0 || game.moves.length > 20000 ||
    !game.moves.every((move) => typeof move === 'string' && move.length <= 12)) return null
  try {
    const position = new Chess()
    for (const move of game.moves) position.move(move)
    if (position.isGameOver()) return null
  } catch { return null }
  return { id: game.id, savedAt: game.savedAt, color: game.color, moves: [...game.moves] }
}

function readStorage(): SavedGame[] {
  const raw = localStorage.getItem(storageKey)
  if (!raw) return []
  const values: unknown = JSON.parse(raw)
  if (!Array.isArray(values)) return []
  return values.map(validGame).filter((value): value is SavedGame => value !== null)
    .sort((a, b) => b.savedAt - a.savedAt)
}

export function readSavedGames(): SavedGame[] {
  try { return readStorage() } catch { return [] }
}

export function saveLocalGame(color: Color, moves: string[], id?: string): { saved: SavedGame; games: SavedGame[] } | null {
  try {
    const saved = validGame({
      id: id ?? (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`),
      savedAt: Date.now(), color, moves,
    })
    if (!saved) return null
    const games = [saved, ...readStorage().filter((game) => game.id !== saved.id)]
    localStorage.setItem(storageKey, JSON.stringify(games))
    return { saved, games }
  } catch { return null }
}

export function deleteLocalGame(id: string): SavedGame[] | null {
  try {
    const games = readStorage().filter((game) => game.id !== id)
    localStorage.setItem(storageKey, JSON.stringify(games))
    return games
  } catch { return null }
}
