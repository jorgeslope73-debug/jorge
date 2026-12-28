import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { Chess } from 'chess.js'
import type { Color, Move, PieceSymbol, Square } from 'chess.js'
import { Pencil, ChevronRight, ExternalLink, FolderOpen, Link2, MessageCircle, Play, RotateCcw, Save, Users } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import { QRCodeCanvas } from 'qrcode.react'
import type { OnlineMatch } from './onlineMatch'
import type { OnlineMatch as RelayMatch } from './relayMatch'
import { validAlias, initialMatchState, playerColorFor } from './matchState'
import type { MatchMode, MatchState } from './matchState'
import { readSavedGames, saveLocalGame, deleteLocalGame } from './savedGames'
import type { SavedGame } from './savedGames'
import { resumeMode } from './resumeMatch'
import MatchChat from './MatchChat'
import { prepareChatSound } from './chatSound'
import PublicLobby from './PublicLobby'
import InstallGame from './InstallGame'
import type { Board3DProps } from './Board3D'
import { motionDuration } from './boardMotion'
import type { BoardMotion } from './boardMotion'
import './chess.css'

// Begin downloading the 3D engine immediately, in parallel with the connection.
// A failed module (or unavailable WebGL) explicitly enables the classic fallback.
function Board3DUnavailable({ onReady }: Board3DProps) {
  useEffect(() => { onReady(false) }, [onReady])
  return <></>
}
const board3DModule = import('./Board3D').catch(() => ({ default: Board3DUnavailable }))
const Board3D = lazy(() => board3DModule)
type BoardDisplay = 'loading' | '3d' | '2d'

const emptyMoves: string[] = []
const pieceNames = { k: 'rey', q: 'dama', r: 'torre', b: 'alfil', n: 'caballo', p: 'peón' }
const colorNames = { w: 'Blancas', b: 'Negras' }
const directions = {
  ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
}

type GameDialog = { type: 'share' | 'leave' | 'saved' } | { type: 'promotion'; moves: Move[] }

type OnlineBoard = {
  mode: MatchMode
  state: MatchState
  play: (move: Move) => void
  setAlias?: (name: string) => boolean
  sendChat: (text: string) => boolean
  requestRematch: () => boolean
  retry: () => void
  leave: () => void
  save: () => boolean
}

type SaveGame = (color: Color, moves: string[], id?: string) => SavedGame | null

function replay(moves: string[]) {
  const game = new Chess()
  for (const move of moves) game.move(move)
  return game
}

function Piece({ color, type }: { color: Color; type: PieceSymbol }) {
  // Use a fixed-colour image instead of OS-dependent chess/emoji glyphs.
  return <span aria-hidden="true" className={`chess-piece chess-piece--${color}`} data-piece={type} />
}

type MotionSnapshot = { round: number; revision: number; flipped: boolean; connected: boolean; enabled: boolean; motion: BoardMotion | null }
type TravellingPiece = { from: Square; to: Square; type: PieceSymbol; color: Color; promotion?: PieceSymbol }

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function savedMotionPreference() {
  try { return localStorage.getItem('jorge:ajedrez:animacion-3d') !== 'off' }
  catch { return true }
}

function useBoardMotion(round: number, revision: number, flipped: boolean, connected: boolean, enabled: boolean, lastMove: Move | undefined) {
  const [snapshot, setSnapshot] = useState<MotionSnapshot>({ round, revision, flipped, connected, enabled, motion: null })
  if (snapshot.round !== round || snapshot.revision !== revision || snapshot.flipped !== flipped ||
    snapshot.connected !== connected || snapshot.enabled !== enabled) {
    // Animate only one newly confirmed move, not a loaded game or a resynchronised history.
    const animate = (lastMove?.captured || (enabled && snapshot.enabled)) && connected && snapshot.connected &&
      snapshot.round === round && revision === snapshot.revision + 1 && snapshot.flipped === flipped &&
      lastMove && !prefersReducedMotion()
    setSnapshot({ round, revision, flipped, connected, enabled, motion: animate ? { id: `${round}:${revision}`, move: lastMove, cinematic: Boolean(lastMove.captured) } : null })
  }
  const motion = snapshot.motion
  useEffect(() => {
    if (!motion) return
    // Allow the longer capture sequence to finish, but never leave input locked
    // if WebGL or the fallback animation is interrupted.
    const timer = window.setTimeout(() => {
      setSnapshot((current) => current.motion?.id === motion.id ? { ...current, motion: null } : current)
    }, motionDuration(motion) + 850)
    return () => window.clearTimeout(timer)
  }, [motion])
  return {
    motion,
    finish: (id: string) => setSnapshot((current) => current.motion?.id === id ? { ...current, motion: null } : current),
    replayLast: () => {
      if (!lastMove || prefersReducedMotion()) return
      setSnapshot((current) => current.motion || current.round !== round || current.revision !== revision
        ? current
        : { ...current, motion: { id: `${round}:${revision}:replay`, move: lastMove, cinematic: Boolean(lastMove.captured) } })
    },
  }
}

function travellingPieces(move: Move): TravellingPiece[] {
  const pieces: TravellingPiece[] = [{ from: move.from, to: move.to, type: move.piece, color: move.color, promotion: move.promotion }]
  if (move.isKingsideCastle() || move.isQueensideCastle()) {
    const rank = move.from[1]
    const short = move.isKingsideCastle()
    pieces.push({ from: `${short ? 'h' : 'a'}${rank}` as Square, to: `${short ? 'f' : 'd'}${rank}` as Square, type: 'r', color: move.color })
  }
  return pieces
}

function squarePosition(square: Square, flipped: boolean) {
  const column = square.charCodeAt(0) - 97
  const row = 8 - Number(square[1])
  return flipped ? { column: 7 - column, row: 7 - row } : { column, row }
}

function travelStyle(from: Square, to: Square, flipped: boolean): CSSProperties {
  const start = squarePosition(from, flipped)
  const end = squarePosition(to, flipped)
  return {
    left: `${start.column * 12.5}%`,
    top: `${start.row * 12.5}%`,
    '--travel-x': `${(end.column - start.column) * 100}%`,
    '--travel-y': `${(end.row - start.row) * 100}%`,
  } as CSSProperties
}

function traceLineStyle(from: Square, to: Square, flipped: boolean): CSSProperties {
  const start = squarePosition(from, flipped)
  const end = squarePosition(to, flipped)
  const dx = end.column - start.column
  const dy = end.row - start.row
  const distance = Math.hypot(dx, dy)
  const startOffset = .28
  const endOffset = .32
  return {
    left: `${(start.column + .5 + dx / distance * startOffset) * 12.5}%`,
    top: `${(start.row + .5 + dy / distance * startOffset) * 12.5}%`,
    width: `${(distance - startOffset - endOffset) * 12.5}%`,
    transform: `translateY(-50%) rotate(${Math.atan2(dy, dx) * 180 / Math.PI}deg)`,
  }
}

function LastMoveTrace({ pieces, flipped }: { pieces: TravellingPiece[]; flipped: boolean }) {
  return (
    <div className="chess-last-trace" aria-hidden="true">
      {pieces.map((piece) => (
        <div key={piece.from}>
          <span className="chess-trace-line" style={traceLineStyle(piece.from, piece.to, flipped)} />
          <span className="chess-trace-ghost" data-trace-from={piece.from} style={travelStyle(piece.from, piece.from, flipped)}>
            <Piece color={piece.color} type={piece.type} />
          </span>
        </div>
      ))}
    </div>
  )
}

function MoveLayer({ move, pieces, flipped }: { move: Move; pieces: TravellingPiece[]; flipped: boolean }) {
  const captureSquare = move.isEnPassant() ? `${move.to[0]}${move.from[1]}` as Square : move.to
  return (
    <div className="chess-motion-layer" aria-hidden="true">
      {move.captured && (
        <div className="chess-motion-captured" style={travelStyle(captureSquare, captureSquare, flipped)}>
          <Piece color={move.color === 'w' ? 'b' : 'w'} type={move.captured} />
        </div>
      )}
      {pieces.map((piece) => (
        <div className="chess-motion-travel" key={piece.from} style={travelStyle(piece.from, piece.to, flipped)}>
          <span className="chess-motion-shadow" />
          <span className="chess-motion-body">
            <span className={piece.promotion ? 'chess-motion-original chess-motion-promoting' : 'chess-motion-original'}><Piece color={piece.color} type={piece.type} /></span>
            {piece.promotion && <span className="chess-motion-promoted"><Piece color={piece.color} type={piece.promotion} /></span>}
          </span>
        </div>
      ))}
    </div>
  )
}

type StatusTone = 'normal' | 'check' | 'win' | 'loss' | 'draw'
type GameStatus = { title: string; detail: string; tone: StatusTone }

function gameStatus(game: Chess, hasMoves: boolean, playerColor: Color): GameStatus {
  const myTurn = game.turn() === playerColor
  if (game.isCheckmate()) {
    const winner = game.turn() === 'w' ? 'b' : 'w'
    const win = winner === playerColor
    return {
      title: win ? '¡Has ganado!' : 'Has perdido',
      detail: `Jaque mate. Ha ganado el jugador ${winner === 'w' ? 1 : 2} (${colorNames[winner].toLowerCase()}).`,
      tone: win ? 'win' : 'loss',
    }
  }
  if (game.isStalemate()) return { title: 'Tablas', detail: 'Rey ahogado.', tone: 'draw' }
  if (game.isInsufficientMaterial()) return { title: 'Tablas', detail: 'Material insuficiente.', tone: 'draw' }
  if (game.isThreefoldRepetition()) return { title: 'Tablas', detail: 'Triple repetición.', tone: 'draw' }
  if (game.isDrawByFiftyMoves()) return { title: 'Tablas', detail: 'Regla de los cincuenta movimientos.', tone: 'draw' }
  if (game.inCheck()) return {
    title: myTurn ? '¡Estás en jaque!' : '¡Has dado jaque!',
    detail: myTurn ? 'Protege tu rey.' : 'Tu rival debe proteger su rey.',
    tone: 'check',
  }
  return {
    title: myTurn ? 'Tu turno' : 'Turno del rival',
    detail: hasMoves ? (myTurn ? 'Elige una pieza para mover.' : 'Espera la jugada del rival.') : 'Las blancas empiezan.',
    tone: 'normal',
  }
}

function describeMove(move: Move, playerColor: Color) {
  const who = move.color === playerColor ? 'Tú' : 'Rival'
  if (move.san.startsWith('O-O-O')) return `${who}: enroque largo.`
  if (move.san.startsWith('O-O')) return `${who}: enroque corto.`
  const capture = move.captured ? ` · captura: ${pieceNames[move.captured]}` : ''
  const promotion = move.promotion ? ` · corona a ${pieceNames[move.promotion]}` : ''
  return `${who}: ${pieceNames[move.piece]} ${move.from} → ${move.to}${capture}${promotion}`
}

function AliasEditor({ alias, save }: { alias?: string; save: (name: string) => boolean }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState(false)
  const trimmed = name.trim()
  const valid = !trimmed || validAlias(trimmed)
  return <Dialog.Root open={open} onOpenChange={next => {
    if (next) { setName(alias ?? ''); setError(false) }
    setOpen(next)
  }}>
    <Dialog.Trigger className="chess-alias-edit" aria-label="Editar mi alias" title="Editar mi alias"><Pencil size={14}/></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="chess-dialog-overlay" />
      <Dialog.Content className="chess-dialog public-dialog">
        <Dialog.Title>Mi alias</Dialog.Title>
        <Dialog.Description>Tu rival lo verá encima del tablero. Déjalo vacío para ocultarlo.</Dialog.Description>
        <form onSubmit={event => {
          event.preventDefault()
          if (!valid) return
          if (save(trimmed)) setOpen(false)
          else setError(true)
        }}>
          <input aria-label="Mi alias" value={name} onChange={event => setName(event.target.value)} maxLength={20} autoComplete="off" placeholder="Tu apodo" />
          {!valid && <small>Usa letras, números, espacios, puntos o guiones.</small>}
          {error && <small role="alert">No se pudo enviar. Vuelve a intentarlo.</small>}
          <button disabled={!valid} className="chess-control public-create">Guardar alias</button>
          <Dialog.Close type="button" className="chess-control">Cancelar</Dialog.Close>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function Player({ color, active, moves, isYou, alias, setAlias }: { alias?: string; setAlias?: OnlineBoard['setAlias']; color: Color; active: boolean; moves: Move[]; isYou: boolean }) {
  const capturedColor = color === 'w' ? 'b' : 'w'
  const captures = moves.flatMap((move) => move.color === color && move.captured ? [move.captured] : [])
  return (
    <div className="chess-player">
      <span className="chess-player-icon"><Piece color={color} type="k" /></span>
      {alias ? <span className="chess-alias" title={alias}>
        <bdi>{alias}</bdi><small>{isYou ? 'Tú · ' : ''}{colorNames[color]}</small>
      </span> : <span className={isYou ? 'chess-player-name chess-player-name--self' : 'chess-player-name'}>
        {isYou && <span className="chess-player-you">Tú · </span>}{colorNames[color]}
      </span>}
      {setAlias && <AliasEditor alias={alias} save={setAlias} />}
      {captures.length > 0 && (
        <span className="chess-captures" role="img" aria-label={`${colorNames[color]} han capturado ${captures.map((piece) => pieceNames[piece]).join(', ')}`}>
          {captures.map((piece, index) => <Piece color={capturedColor} type={piece} key={index} />)}
        </span>
      )}
      {active && <span className={isYou ? 'chess-player-turn chess-player-turn--self' : 'chess-player-turn'}>{isYou ? 'Tu turno' : 'En turno'}</span>}
    </div>
  )
}

function connectionText({ mode, state }: OnlineBoard) {
  if (state.message) return state.message
  switch (state.status) {
    case 'connecting': return mode.role === 'host' ? 'Creando partida…' : 'Conectando con el anfitrión…'
    case 'waiting': return 'Esperando al invitado. Comparte el enlace y mantén abierta esta pestaña.'
    case 'ready': return state.pending ? 'Confirmando jugada…' : `Conectado · Juegas con ${colorNames[playerColorFor(mode, state)].toLowerCase()}`
    case 'disconnected': return mode.role === 'host' ? 'El invitado se ha desconectado. Puede volver a entrar con el mismo enlace.' : 'Se perdió la conexión con el anfitrión.'
    case 'error': return 'La conexión en red no está disponible.'
  }
}

function ShareLink({ room, hostColor, resumed }: { room: string; hostColor: Color; resumed: boolean }) {
  const [feedback, setFeedback] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const url = new URL(window.location.pathname, window.location.origin)
  url.searchParams.set('partida', room)
  if (hostColor === 'b') url.searchParams.set('anfitrion', 'b')
  const link = url.href
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(`${resumed ? '¿Continuamos nuestra partida de ajedrez?' : '¿Jugamos una partida de ajedrez?'} ${link}`)}`

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setFeedback('Enlace copiado.')
    } catch {
      inputRef.current?.focus()
      inputRef.current?.select()
      setFeedback('Copia el enlace seleccionado para compartirlo.')
    }
  }

  return (
    <>
      <Dialog.Title>Compartir partida</Dialog.Title>
      <Dialog.Description>
        {resumed ? 'Envía este nuevo enlace para continuar desde la posición guardada.' : 'Envía el enlace a tu rival.'}
        {!room.startsWith('r_') && ' Mantén el juego abierto mientras tu rival se conecta.'}
      </Dialog.Description>
      <a className="chess-control chess-whatsapp" href={whatsapp} target="_blank" rel="noopener noreferrer"><MessageCircle size={18} aria-hidden="true" /> Mandar enlace por WhatsApp</a>
      <figure className="chess-share-qr">
        <QRCodeCanvas value={link} size={192} marginSize={4} level="M" role="img" aria-label="Código QR de la partida" />
        <figcaption>Escanea el código con la cámara de otro móvil.</figcaption>
      </figure>
      <input className="chess-invitation" aria-label="Enlace de invitación" ref={inputRef} value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
      {feedback && <p role="status">{feedback}</p>}
      <div className="chess-dialog-actions">
        <Dialog.Close className="chess-control">Cerrar</Dialog.Close>
        <button type="button" className="chess-control chess-control--primary" onClick={copy}><Link2 size={17} aria-hidden="true" /> Copiar enlace</button>
      </div>
    </>
  )
}

function SavedGamesContent({ games, resume, remove }: { games: SavedGame[]; resume: (game: SavedGame) => void; remove: (id: string) => boolean }) {
  const [deleting, setDeleting] = useState<string | null>(null)
  const [error, setError] = useState('')
  return (
    <>
      <Dialog.Title>Partidas guardadas</Dialog.Title>
      <Dialog.Description>Guardadas en este dispositivo. Elige la partida que quieres continuar.</Dialog.Description>
      {games.length === 0 && <p>No tienes partidas guardadas.</p>}
      <div className="chess-saved-list">
        {games.map((game) => (
          <section className="chess-saved-game" key={game.id}>
            <strong>{new Date(game.savedAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}</strong>
            <p>Tú: {colorNames[game.color]} · {game.moves.length} movimientos · Turno de {colorNames[game.moves.length % 2 ? 'b' : 'w'].toLowerCase()}</p>
            {deleting === game.id ? (
              <>
                <p>¿Eliminar esta partida guardada?</p>
                <div className="chess-saved-actions">
                  <button type="button" className="chess-control" onClick={() => setDeleting(null)}>Cancelar</button>
                  <button type="button" className="chess-control" onClick={() => {
                    if (remove(game.id)) { setDeleting(null); setError('') }
                    else setError('No se pudo eliminar la partida.')
                  }}>Eliminar partida</button>
                </div>
              </>
            ) : (
              <div className="chess-saved-actions">
                <button type="button" className="chess-control chess-control--primary" onClick={() => resume(game)}><Play size={16} aria-hidden="true" /> Continuar</button>
                <button type="button" className="chess-control" onClick={() => { setDeleting(game.id); setError('') }}>Eliminar</button>
              </div>
            )}
          </section>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <Dialog.Close className="chess-control">Cerrar</Dialog.Close>
    </>
  )
}

function NetworkGame({ mode, leave, shareOnCreate, onSave }: { mode: MatchMode; leave: () => void; shareOnCreate: boolean; onSave: SaveGame }) {
  const [state, setState] = useState(() => initialMatchState(mode))
  const savedRef = useRef<{ round: number; id: string } | null>(mode.role === 'host' && mode.saved ? { round: 1, id: mode.saved.id } : null)
  const [attempt, setAttempt] = useState(0)
  const session = useRef<OnlineMatch | RelayMatch | null>(null)

  useEffect(() => {
    let disposed = false
    const transport = import.meta.env.VITE_CHESS_RELAY && (mode.role === 'host' || mode.room.startsWith('r_'))
      ? import('./relayMatch') : import('./onlineMatch')
    void transport.then(({ OnlineMatch }) => {
      if (!disposed) session.current = new OnlineMatch(mode, setState)
    }).catch(() => {
      if (!disposed) setState({ ...initialMatchState(mode), status: 'error', message: 'No se pudo iniciar la conexión. Vuelve a intentarlo.' })
    })
    return () => {
      disposed = true
      session.current?.close()
      session.current = null
    }
  }, [mode, attempt])

  return <Board shareOnCreate={shareOnCreate} online={{
    mode, state, leave: () => {
      if (session.current && 'leaveRoom' in session.current) session.current.leaveRoom()
      leave()
    },
    play: (move) => session.current?.play(move),
    setAlias: state.room?.startsWith('r_') && (state.status === 'ready' || state.status === 'waiting') &&
      !(state.publicAlias && mode.role === 'host')
      ? name => !!session.current && 'setAlias' in session.current && session.current.setAlias(name) : undefined,
    sendChat: (text) => session.current?.sendChat(text) ?? false,
    requestRematch: () => session.current?.requestRematch() ?? false,
    retry: () => {
      if (session.current && 'retryConnection' in session.current) return session.current.retryConnection()
      setState(initialMatchState(mode))
      setAttempt((current) => current + 1)
    },
    save: () => {
      if (state.pending || !state.moves.length) return false
      const saved = onSave(playerColorFor(mode, state), state.moves, savedRef.current?.round === state.round ? savedRef.current.id : undefined)
      if (!saved) return false
      savedRef.current = { round: state.round, id: saved.id }
      return true
    },
  }} />
}

// The lobby control and its notice share one state, including the first paint.
function useRelayWarmup(inLobby: boolean) {
  const endpoint = import.meta.env.VITE_CHESS_RELAY
  const [status, setStatus] = useState<'waiting' | 'ready' | 'failed'>(endpoint ? 'waiting' : 'ready')
  useEffect(() => {
    if (!inLobby || !endpoint || status !== 'waiting') return
    let disposed = false
    let socket: WebSocket | undefined
    let retry: number | undefined
    const limit = window.setTimeout(() => setStatus('failed'), 90000)
    function probe() {
      if (disposed) return
      try {
        socket = new WebSocket(endpoint)
        socket.onopen = () => { if (!disposed) setStatus('ready') }
        socket.onclose = () => {
          if (!disposed) retry = window.setTimeout(probe, 2500)
        }
      } catch {
        setStatus('failed')
      }
    }
    probe()
    return () => {
      disposed = true
      window.clearTimeout(limit)
      window.clearTimeout(retry)
      socket?.close()
    }
  }, [inLobby, endpoint, status])
  return status
}

export default function ChessGame() {
  useEffect(prepareChatSound, [])
  const [shareOnCreate, setShareOnCreate] = useState(false)
  const [savedGames, setSavedGames] = useState(readSavedGames)
  const [mode, setMode] = useState<MatchMode | null>(() => {
    const params = new URLSearchParams(window.location.search)
    const room = params.get('partida')
    return room === null ? (import.meta.env.VITE_CHESS_RELAY ? resumeMode() : null) : { role: 'guest', room, hostColor: params.get('anfitrion') === 'b' ? 'b' : 'w' }
  })

  const warmup = useRelayWarmup(mode === null)
  const recent = !mode && import.meta.env.VITE_CHESS_RELAY ? resumeMode(true) : null

  function leave() {
    const url = new URL(window.location.href)
    url.searchParams.delete('partida')
    url.searchParams.delete('reanudar')
    url.searchParams.delete('anfitrion')
    window.history.replaceState(null, '', url)
    setShareOnCreate(false)
    setSavedGames(readSavedGames())
    setMode(null)
  }

  function createRoom(share = false) {
    setShareOnCreate(share)
    setMode({ role: 'host' })
  }

  useEffect(() => {
    const refresh = () => setSavedGames(readSavedGames())
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])

  function resumeGame(saved: SavedGame) {
    setShareOnCreate(true)
    setMode({ role: 'host', saved })
  }

  function saveGame(color: Color, moves: string[], id?: string) {
    const result = saveLocalGame(color, moves, id)
    if (!result) return null
    setSavedGames(result.games)
    return result.saved
  }

  function deleteGame(id: string) {
    const games = deleteLocalGame(id)
    if (!games) return false
    setSavedGames(games)
    return true
  }

  return mode ? <NetworkGame mode={mode} leave={leave} shareOnCreate={shareOnCreate} onSave={saveGame} /> :
    <Board start={import.meta.env.VITE_CHESS_RELAY ? setMode : undefined} recent={recent} warmup={warmup} createRoom={createRoom} savedGames={savedGames} resumeGame={resumeGame} deleteGame={deleteGame} />
}

function Board({ online, start, recent, warmup, createRoom, shareOnCreate = false, savedGames = [], resumeGame, deleteGame }: {
  start?: (mode: MatchMode) => void; recent?: MatchMode | null
  warmup?: ReturnType<typeof useRelayWarmup>
  online?: OnlineBoard; createRoom?: (share?: boolean) => void; shareOnCreate?: boolean
  savedGames?: SavedGame[]; resumeGame?: (game: SavedGame) => void; deleteGame?: (id: string) => boolean
}) {
  const moves = online?.state.moves ?? emptyMoves
  const playerColor = online ? playerColorFor(online.mode, online.state) : 'w'
  const [selection, setSelection] = useState<{ square: Square; position: string } | null>(null)
  const [focusedSquare, setFocusedSquare] = useState<Square>(playerColor === 'b' ? 'e7' : 'e2')
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const [boardDisplay, setBoardDisplay] = useState<BoardDisplay>('loading')
  const threeReady = boardDisplay === '3d'
  const threeLoading = boardDisplay === 'loading'
  const flatReady = boardDisplay === '2d'
  const handleThreeReady = useCallback((ready: boolean) => { setBoardDisplay(ready ? '3d' : '2d') }, [])
  const flipped = playerColor === 'b'
  const [saveFeedback, setSaveFeedback] = useState<{ key: string; ok: boolean; text: string } | null>(null)
  const [motionEnabled] = useState(savedMotionPreference)
  const [introFinishedRound, setIntroFinishedRound] = useState<number | null>(null)
  const [tracedMove, setTracedMove] = useState<string | null>(null)
  const [dialog, setDialog] = useState<GameDialog | null>(shareOnCreate ? { type: 'share' } : null)
  const [dismissedResult, setDismissedResult] = useState<{ round: number; rivalReady: boolean } | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const dialogTrigger = useRef<HTMLElement | null>(null)
  const mobileShareRef = useRef<HTMLButtonElement>(null)
  const desktopShareRef = useRef<HTMLButtonElement>(null)
  const feedbackRef = useRef<HTMLDivElement>(null)
  const statusRef = useRef<HTMLDivElement>(null)

  const game = useMemo(() => replay(moves), [moves])
  const history = game.history({ verbose: true })
  const lastMove = history.at(-1)
  const rows = game.board()
  const board = flipped ? rows.reverse().map((row) => row.reverse()) : rows
  const over = game.isGameOver()
  const inCheck = game.inCheck()
  const turn = game.turn()
  const connected = online?.state.status === 'ready'
  // Close the invitation on join, but allow reopening it during play.
  const [wasConnected, setWasConnected] = useState(false)
  if (connected !== wasConnected) {
    setWasConnected(connected)
    if (connected && dialog?.type === 'share') setDialog(null)
  }
  const round = online?.state.round ?? 1
  // The home screen gets the flyover as soon as the 3D board is ready. A fresh
  // host can also see it before the opponent joins, after closing the share dialog.
  // Wait for a guest's confirmed position to avoid flying over a resumed game.
  const introPositionReady = !online || connected || (online.mode.role === 'host' && !online.mode.saved && !online.mode.resumeRoom)
  const introRound = introPositionReady && dialog?.type !== 'share' && moves.length === 0 && !flatReady &&
    introFinishedRound !== round && !prefersReducedMotion() ? round : null
  const keepBoardPreview = !online && !flatReady
  const { motion, finish: finishMotion, replayLast } = useBoardMotion(round, moves.length, flipped, connected, motionEnabled, lastMove)
  const movingPieces = motion ? travellingPieces(motion.move) : []
  const lastPieces = lastMove ? travellingPieces(lastMove) : []
  const lastMoveKey = `${round}:${moves.length}:${lastMove?.lan ?? ''}`
  const saveable = Boolean(online && moves.length && !over && !online.state.pending)
  const savedMessage = saveFeedback?.key === lastMoveKey ? saveFeedback : null
  const replayDisabled = Boolean(motion || online?.state.pending)
  const myTurn = connected && !over && !online.state.pending && playerColor === turn
  const canPlay = myTurn && !motion && !threeLoading && introRound === null
  const position = `${round}:${moves.length}`
  const selected = canPlay && selection?.position === position && game.get(selection.square)?.color === playerColor
    ? selection.square : null
  const showTrace = Boolean(lastMove && !motion && !selected && (lastMove.color !== playerColor || tracedMove === lastMoveKey))
  const legalMoves = useMemo(() => selected ? game.moves({ square: selected, verbose: true }) : [], [game, selected])
  const capture = flatReady && motion?.cinematic ? squarePosition(motion.move.to, flipped) : null
  const checkedSquare = inCheck ? board.flat().find(piece => piece?.type === 'k' && piece.color === turn)?.square ?? null : null
  const opponent = turn === 'w' ? 'b' : 'w'
  const statusColor = game.isCheckmate() ? opponent : turn
  const status: GameStatus = online ? gameStatus(game, moves.length > 0, playerColor) : { title: 'Elige cómo jugar', detail: 'Comparte un enlace privado con un amigo o busca rival en la sala pública.', tone: 'normal' }
  const statusClass = `chess-feedback--${status.tone}${myTurn && status.tone === 'normal' ? ' chess-feedback--my-turn' : ''}`
  const moveDescription = lastMove ? describeMove(lastMove, playerColor) : null
  const showFeedback = Boolean(online && (connected || lastMove))
  const files = flipped ? 'hgfedcba' : 'abcdefgh'
  const topColor = flipped ? 'w' : 'b'
  const bottomColor = flipped ? 'b' : 'w'
  const publicAlias = online?.state.publicAlias || (online?.mode.role === 'host' && online.mode.publicAlias)
  const showShare = !online || (online.mode.role === 'host' && !online.state.terminal && !publicAlias)
  const roomReady = Boolean(online?.state.room)
  const creatingLink = online?.mode.role === 'host' && !online.mode.resumeRoom &&
    online.state.status === 'connecting' && !roomReady
  const linkProgress = (creatingLink || warmup === 'waiting') && (
    <>
      <svg width="26" height="26" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="16" cy="16" r="14" />
        <path d="M16 5v1 M27 16h-1 M16 27v-1 M5 16h1" />
        <path className="chess-clock-hand" d="M16 18V8" />
        <circle cx="16" cy="16" r="1" fill="currentColor" />
      </svg>
      <span>Conectando con el servidor…<small>Espera un momento para crear la partida.</small></span>
    </>
  )
  const dialogOpen = dialog !== null && (dialog.type !== 'share' || (roomReady && online?.state.status !== 'error'))
  const myReady = Boolean(online?.state.rematch[playerColor])
  const rivalReady = Boolean(online?.state.rematch[playerColor === 'w' ? 'b' : 'w'])
  const resultOpen = Boolean(online && over && !dialogOpen && !motion &&
    (dismissedResult?.round !== round || (rivalReady && !dismissedResult.rivalReady)))
  const rematchPrompt = !connected ? 'Tu rival no está conectado.' :
    !online?.state.rematchSupported ? 'Para repetir, ambos necesitáis la última versión del juego.' :
    myReady ? 'Esperando a que tu rival acepte…' :
    rivalReady ? 'Tu rival quiere repetir. ¿Aceptas la revancha?' :
    '¿Quieres repetir la partida o cerrarla?'

  function showLastMove() {
    if (!lastMove || replayDisabled) return
    setSelection(null)
    setTracedMove(lastMoveKey)
    replayLast()
  }

  function play(move: Move) {
    if (!canPlay || !online || move.from !== selected || move.color !== playerColor) return
    online.play(move)
    setSelection(null)
    setDialog(null)
  }

  function chooseSquare(square: Square, button: HTMLButtonElement) {
    setFocusedSquare(square)
    if (!canPlay) return

    const options = legalMoves.filter((move) => move.to === square)
    if (options.length > 1) {
      dialogTrigger.current = button
      const priority = 'qrbn'
      options.sort((a, b) => priority.indexOf(a.promotion ?? '') - priority.indexOf(b.promotion ?? ''))
      setDialog({ type: 'promotion', moves: options })
      return
    }
    if (options.length === 1) {
      play(options[0])
      return
    }

    const piece = game.get(square)
    setSelection(piece?.color === playerColor && square !== selected ? { square, position } : null)
  }

  function boardKeys(event: KeyboardEvent<HTMLButtonElement>, row: number, column: number) {
    if (event.key === 'Escape') {
      setSelection(null)
      return
    }
    const direction = directions[event.key as keyof typeof directions]
    if (!Array.isArray(direction)) return

    event.preventDefault()
    setKeyboardFocus(true)
    const [rowStep, columnStep] = direction
    const nextRow = row + rowStep
    const nextColumn = column + columnStep
    if (nextRow < 0 || nextRow > 7 || nextColumn < 0 || nextColumn > 7) return

    const nextRank = flipped ? nextRow + 1 : 8 - nextRow
    boardRef.current?.querySelector<HTMLButtonElement>(`[data-square="${files[nextColumn]}${nextRank}"]`)?.focus()
  }

  function choose3DSquare(square: Square) {
    const button = boardRef.current?.querySelector<HTMLButtonElement>(`[data-square="${square}"]`)
    if (!button) return
    button.focus({ preventScroll: true })
    setKeyboardFocus(false)
    chooseSquare(square, button)
  }

  function saveSnapshot(exit = false) {
    if (!online || !saveable) return
    const ok = online.save()
    setSaveFeedback({ key: lastMoveKey, ok, text: ok ? 'Partida guardada en este dispositivo.' : 'No se pudo guardar la partida. Comprueba el almacenamiento del navegador.' })
    if (ok && exit) online.leave()
  }

  function showDialog(type: 'share' | 'leave' | 'saved', button: HTMLButtonElement) {
    dialogTrigger.current = button
    setDialog({ type })
  }

  return (
    <div className={online ? 'chess-page chess-page--network' : 'chess-page'}>
      <main className="chess-main">
        <div className={showShare ? 'chess-heading' : 'chess-heading chess-heading--guest'}>
          <h1>Ajedrez</h1>
          <p>Partida en red</p>
          {!online && <InstallGame />}
          {!online && <p className="chess-mobile-invite-note">{status.detail}</p>}
          {warmup === 'failed' && <div role="alert" className="chess-warmup-error">Sin conexión. Pulsa de nuevo para crear la partida.</div>}
          {linkProgress ? (
            <div className="chess-link-progress chess-mobile-share" role="status">{linkProgress}</div>
          ) : showShare && (!online || roomReady) && (
            <button type="button" ref={mobileShareRef} className="chess-control chess-control--primary chess-mobile-share"
              onClick={(event) => {
                if (!online) createRoom?.(true)
                else showDialog('share', event.currentTarget)
              }}>
              <Link2 size={17} aria-hidden="true" /> {online ? 'Compartir partida' : 'Crear partida privada'}
            </button>
          )}
          {!online && start && <PublicLobby mobile start={start} />}
          {!online && start && recent && <button className="chess-control chess-mobile-saved" onClick={() => start(recent)}>Reanudar partida</button>}
          {!online && savedGames.length > 0 && (
            <button type="button" className="chess-control chess-mobile-saved" onClick={(event) => showDialog('saved', event.currentTarget)}><FolderOpen size={17} aria-hidden="true" /> Partidas guardadas</button>
          )}
        </div>

        <div className={online ? 'chess-layout chess-layout--network' : 'chess-layout'}>
          {online && <MatchChat boardRef={boardRef} received={online.state.received} messages={online.state.chat} connected={connected} playerColor={playerColor} send={online.sendChat} />}
          <section aria-label="Partida de ajedrez" className="chess-play">
            <Player alias={online?.state.rivalAlias} color={topColor} active={connected && !over && !online.state.pending && turn === topColor} moves={history} isYou={topColor === playerColor} />
            <div className="chess-board-stage">
              <div className={myTurn ? 'chess-board-frame chess-board-frame--my-turn' : 'chess-board-frame'} data-motion={motion && flatReady ? String(moves.length % 2) : undefined}
                data-flat-motion={motion && flatReady ? true : undefined}
                data-capture={capture ? true : undefined}
                style={capture && motion ? {
                  '--move-duration': `${motionDuration(motion)}ms`,
                  transformOrigin: `${(capture.column + .5) * 12.5}% ${(capture.row + .5) * 12.5}%`,
                } as CSSProperties : undefined}
                onAnimationEnd={(event) => {
                  if (motion && event.target === event.currentTarget && event.animationName.startsWith('chess-camera-')) finishMotion(motion.id)
                }}>
                <div className={`chess-board${threeReady ? ' chess-board--3d' : threeLoading ? ' chess-board--loading' : ''}`} role="grid" aria-label="Tablero de ajedrez" aria-busy={(threeLoading || introRound !== null) || undefined} data-intro={introRound !== null && threeReady ? true : undefined} ref={boardRef}
                  data-preview={keepBoardPreview || undefined}
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false)
                  }}>
                  {board.map((row, rowIndex) => {
                    const rank = flipped ? rowIndex + 1 : 8 - rowIndex
                    return (
                      <div className="chess-board-row" role="row" key={rank}>
                        {row.map((piece, columnIndex) => {
                          const file = files[columnIndex]
                          const square = `${file}${rank}` as Square
                          const active = selected === square
                          const destination = legalMoves.find((move) => move.to === square)
                          const last = lastPieces.some((moving) => moving.from === square || moving.to === square)
                          const checked = inCheck && piece?.type === 'k' && piece.color === turn
                          const tone = (rowIndex + columnIndex) % 2 === 0 ? 'light' : 'dark'
                          const label = piece ? `${square}, ${pieceNames[piece.type]} de ${colorNames[piece.color].toLowerCase()}` : square

                          return (
                            <div role="gridcell" key={square} className="chess-cell">
                              <button
                                type="button"
                                className={`chess-square chess-square--${tone}`}
                                data-square={square}
                                data-last={last || undefined}
                                data-check={checked || undefined}
                                data-in-flight={movingPieces.some((moving) => moving.to === square) || undefined}
                                aria-label={destination ? `${label}, movimiento legal` : label}
                                aria-pressed={active}
                                aria-disabled={!canPlay || undefined}
                                tabIndex={!threeLoading && introRound === null && square === focusedSquare ? 0 : -1}
                                onFocus={(event) => {
                                  setFocusedSquare(square)
                                  setKeyboardFocus(event.currentTarget.matches(':focus-visible'))
                                }}
                                onClick={(event) => chooseSquare(square, event.currentTarget)}
                                onKeyDown={(event) => boardKeys(event, rowIndex, columnIndex)}
                              >
                                {columnIndex === 0 && <span className="chess-rank" aria-hidden="true">{rank}</span>}
                                {rowIndex === 7 && <span className="chess-file" aria-hidden="true">{file}</span>}
                                {piece && <Piece color={piece.color} type={piece.type} />}
                                {destination && <span className={destination.captured ? 'chess-target chess-target--capture' : 'chess-target'} aria-hidden="true" />}
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}
                  {flatReady && showTrace && <LastMoveTrace pieces={lastPieces} flipped={flipped} />}
                  {flatReady && motion && <MoveLayer key={motion.id} move={motion.move} pieces={movingPieces} flipped={flipped} />}
                  {threeLoading && online && <div className="chess-board-loading" role="status">
                    <span className="chess-board-loading-spinner" aria-hidden="true" />
                    <span>Preparando tablero 3D…</span>
                  </div>}
                  <Suspense fallback={null}>
                    <Board3D state={{
                      board, flipped, myTurn, selected, legalMoves, lastPieces,
                      trace: showTrace ? lastPieces : [], checked: checkedSquare,
                      focused: keyboardFocus ? focusedSquare : null, motion, movingPieces, introRound,
                    }} onReady={handleThreeReady} onPick={choose3DSquare} onFinished={finishMotion} onIntroFinished={setIntroFinishedRound} />
                  </Suspense>
                </div>
              </div>
            </div>

            <Player alias={online?.state.myAlias} setAlias={online?.setAlias} color={bottomColor} active={connected && !over && !online.state.pending && turn === bottomColor} moves={history} isYou={bottomColor === playerColor} />
            {showFeedback && (
              <div ref={feedbackRef} tabIndex={-1} className={`chess-board-feedback ${statusClass}`} role="status" aria-atomic="true">
                <div className="chess-feedback-heading">
                  <strong>{status.title}</strong>
                  {lastMove && <button type="button" className="chess-control chess-replay" onClick={showLastMove} disabled={replayDisabled}><Play size={14} aria-hidden="true" /> Ver última jugada</button>}
                </div>
                {(status.tone !== 'normal' || !moveDescription) && <p>{status.detail}</p>}
                {moveDescription && <p className="chess-last-move">{moveDescription}</p>}
                {over && !motion && !resultOpen && <button type="button" className="chess-control chess-result-options" onClick={() => setDismissedResult(null)}>Repetir o cerrar partida</button>}
              </div>
            )}
          </section>

          <aside className={online ? `chess-panel chess-panel--online${showFeedback ? ' chess-panel--has-feedback' : ''}` : 'chess-panel chess-panel--lobby'} aria-label="Estado y controles de la partida">
            <div ref={statusRef} tabIndex={-1} className={`chess-status ${statusClass}`} role="status" aria-atomic="true">
              <span className="chess-status-piece"><Piece color={statusColor} type="n" /></span>
              <div>
                <h2>{status.title}</h2>
                <p>{status.detail}</p>
                {moveDescription && <p className="chess-last-move">{moveDescription}</p>}
                {lastMove && <button type="button" className="chess-control chess-replay" onClick={showLastMove} disabled={replayDisabled}><Play size={14} aria-hidden="true" /> Ver última jugada</button>}
                {over && !motion && !resultOpen && <button type="button" className="chess-control chess-result-options" onClick={() => setDismissedResult(null)}>Repetir o cerrar partida</button>}
              </div>
            </div>

            {online && !creatingLink && <p className="chess-network-status" role="status">{connectionText(online)}</p>}

            <div className="chess-controls">
              {linkProgress && <div className="chess-link-progress chess-desktop-share" role="status">{linkProgress}</div>}
              {online ? (
                <>
                  {showShare && online.state.room && (
                    <button type="button" ref={desktopShareRef} className="chess-control chess-control--primary chess-desktop-share" onClick={(event) => showDialog('share', event.currentTarget)}><Link2 size={17} aria-hidden="true" /> Compartir partida</button>
                  )}
                  {(!online.state.terminal && online.state.status === 'error' || online.mode.role === 'guest' && online.state.status === 'disconnected') && (
                    <button type="button" className="chess-control" onClick={online.retry}><RotateCcw size={17} aria-hidden="true" /> Reintentar conexión</button>
                  )}
                  {moves.length > 0 && !over && (
                    <button type="button" className="chess-control chess-save-button" disabled={!saveable} onClick={() => saveSnapshot()}><Save size={17} aria-hidden="true" /> Guardar partida</button>
                  )}
                  {savedMessage && <p className={`chess-save-feedback${savedMessage.ok ? '' : ' chess-save-error'}`} role={savedMessage.ok ? 'status' : 'alert'}>{savedMessage.text}</p>}
                  <button type="button" className="chess-control" onClick={(event) => showDialog('leave', event.currentTarget)}>{publicAlias && online.state.status === 'waiting' ? 'Cancelar espera' : 'Salir'}</button>
                  <a className="chess-lobby-link" href={window.location.pathname} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" /> Otra partida en otra pestaña</a>
                </>
              ) : (
                <>
                  {!linkProgress && (
                    <button type="button" className="chess-control chess-control--primary" onClick={() => createRoom?.(true)}><Users size={17} aria-hidden="true" /> Crear partida privada <ChevronRight className="chess-control-arrow" size={17} aria-hidden="true" /></button>
                  )}
                  {start && <PublicLobby start={start} />}
                  {start && recent && <button className="chess-control" onClick={() => start(recent)}>Reanudar partida</button>}
                  {savedGames.length > 0 && <button type="button" className="chess-control" onClick={(event) => showDialog('saved', event.currentTarget)}><FolderOpen size={17} aria-hidden="true" /> Partidas guardadas</button>}
                </>
              )}
            </div>
          </aside>
        </div>
      </main>

      <Dialog.Root open={dialogOpen} onOpenChange={(open) => { if (!open) setDialog(null) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="chess-dialog-overlay" />
          <Dialog.Content
            className="chess-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const target = [dialogTrigger.current, mobileShareRef.current, desktopShareRef.current].find((element) => element && element.getClientRects().length > 0)
              target?.focus()
            }}
          >
            {dialog?.type === 'promotion' ? (
              <>
                <Dialog.Title>Coronar peón</Dialog.Title>
                <Dialog.Description>Elige la pieza en la que se convierte tu peón.</Dialog.Description>
                <div className="chess-promotion-options">
                  {dialog.moves.map((move) => move.promotion && (
                    <button type="button" className="chess-control" onClick={() => play(move)} key={move.promotion}>
                      <Piece color={move.color} type={move.promotion} />
                      {pieceNames[move.promotion]}
                    </button>
                  ))}
                </div>
                <Dialog.Close className="chess-control">Cancelar</Dialog.Close>
              </>
            ) : dialog?.type === 'share' && online?.state.room ? (
              <ShareLink room={online.state.room} hostColor={online.state.hostColor} resumed={online.mode.role === 'host' && Boolean(online.mode.saved)} />
            ) : dialog?.type === 'saved' && resumeGame && deleteGame ? (
              <SavedGamesContent games={savedGames} resume={resumeGame} remove={deleteGame} />
            ) : dialog?.type === 'leave' && online ? (
              <>
                <Dialog.Title>Salir de la partida en red</Dialog.Title>
                <Dialog.Description>{online.state.terminal ? 'Volverás a la pantalla de inicio.' : publicAlias && online.state.status === 'waiting' ? 'La partida desaparecerá de la sala pública.' : online.mode.role === 'host' ? 'Tu rival se desconectará y este enlace dejará de funcionar.' : 'Puedes volver con el mismo enlace desde este navegador mientras la sala siga activa.'}</Dialog.Description>
                {saveable && <button type="button" className="chess-control chess-control--primary" onClick={() => saveSnapshot(true)}><Save size={17} aria-hidden="true" /> Guardar y salir</button>}
                {savedMessage && !savedMessage.ok && <p className="chess-save-error" role="alert">{savedMessage.text}</p>}
                <div className="chess-dialog-actions">
                  <Dialog.Close className="chess-control">Cancelar</Dialog.Close>
                  <button type="button" className={`chess-control${saveable ? '' : ' chess-control--primary'}`} onClick={online.leave}>{saveable ? 'Salir sin guardar' : 'Salir de la partida'}</button>
                </div>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={resultOpen} onOpenChange={(open) => { if (!open) setDismissedResult({ round, rivalReady }) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="chess-dialog-overlay" />
          <Dialog.Content className={`chess-dialog chess-result-dialog chess-feedback--${status.tone}`}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const target = [feedbackRef.current, statusRef.current].find((element) => element && element.getClientRects().length > 0)
              target?.focus({ preventScroll: true })
            }}>
            <span className="chess-result-symbol" aria-hidden="true">{status.tone === 'win' ? '♛' : status.tone === 'loss' ? '♚' : '='}</span>
            <Dialog.Title>{status.title}</Dialog.Title>
            <Dialog.Description>{status.detail}</Dialog.Description>
            <p className="chess-rematch-prompt" role="status" aria-atomic="true">{rematchPrompt}</p>
            <div className="chess-result-actions">
              <button type="button" className="chess-control chess-control--primary"
                disabled={!connected || !online?.state.rematchSupported || myReady}
                onClick={() => online?.requestRematch()}>
                {myReady ? 'Esperando…' : rivalReady ? 'Aceptar y repetir' : 'Repetir partida'}
              </button>
              <button type="button" className="chess-control" onClick={online?.leave}>Cerrar partida</button>
            </div>
            <Dialog.Close className="chess-control chess-result-view">Ver tablero</Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
