import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Chess } from 'chess.js'
import type { Color, Move, PieceSymbol, Square } from 'chess.js'
import { ArrowDownUp, ChevronRight, Link2, RotateCcw, Undo2, Users } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import type { MatchMode, MatchState, OnlineMatch } from './onlineMatch'
import './chess.css'

const storageKey = 'jorge:ajedrez:partida:v1'
const glyphs = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
const pieceNames = { k: 'rey', q: 'dama', r: 'torre', b: 'alfil', n: 'caballo', p: 'peón' }
const colorNames = { w: 'Blancas', b: 'Negras' }
const spanishNotation: Record<string, string> = { K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' }
const directions = {
  ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
}

type GameDialog = { type: 'reset' | 'share' | 'leave' } | { type: 'promotion'; moves: Move[] }

type OnlineBoard = {
  mode: MatchMode
  state: MatchState
  play: (move: Move) => void
  retry: () => void
  leave: () => void
}

const connecting: MatchState = { status: 'connecting', room: null, moves: [], pending: false, message: '' }

function replay(moves: string[]) {
  const game = new Chess()
  for (const move of moves) game.move(move)
  return game
}

function loadMoves(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(saved) && saved.every((move): move is string => typeof move === 'string')) {
      replay(saved)
      return saved
    }
  } catch {
    // A missing or invalid save starts a fresh game.
  }
  return []
}

function Piece({ color, type }: { color: Color; type: PieceSymbol }) {
  return <span aria-hidden="true" className={`chess-piece chess-piece--${color}`}>{glyphs[type]}</span>
}

function moveLabel(move: Move) {
  return move.san.replace(/[KQRBN]/g, (piece) => spanishNotation[piece])
}

function gameStatus(game: Chess, hasMoves: boolean) {
  const turn = colorNames[game.turn()]
  if (game.isCheckmate()) {
    const winner = colorNames[game.turn() === 'w' ? 'b' : 'w']
    return { title: `Ganan las ${winner.toLowerCase()}`, detail: 'Jaque mate' }
  }
  if (game.isStalemate()) return { title: 'Tablas', detail: 'Rey ahogado' }
  if (game.isInsufficientMaterial()) return { title: 'Tablas', detail: 'Material insuficiente' }
  if (game.isThreefoldRepetition()) return { title: 'Tablas', detail: 'Triple repetición' }
  if (game.isDrawByFiftyMoves()) return { title: 'Tablas', detail: 'Regla de los cincuenta movimientos' }
  const detail = game.inCheck() ? 'Jaque' : hasMoves ? 'Elige una pieza para mover' : 'Las blancas empiezan'
  return { title: `Turno de ${turn.toLowerCase()}`, detail }
}

function Player({ color, active, moves }: { color: Color; active: boolean; moves: Move[] }) {
  const capturedColor = color === 'w' ? 'b' : 'w'
  const captures = moves.flatMap((move) => move.color === color && move.captured ? [move.captured] : [])
  return (
    <div className="chess-player">
      <span className="chess-player-icon"><Piece color={color} type="k" /></span>
      <span className="chess-player-name">{colorNames[color]}</span>
      {captures.length > 0 && (
        <span className="chess-captures" role="img" aria-label={`${colorNames[color]} han capturado ${captures.map((piece) => pieceNames[piece]).join(', ')}`}>
          {captures.map((piece, index) => <Piece color={capturedColor} type={piece} key={index} />)}
        </span>
      )}
      {active && <span className="chess-player-turn">En turno</span>}
    </div>
  )
}

function connectionText({ mode, state }: OnlineBoard) {
  if (state.message) return state.message
  switch (state.status) {
    case 'connecting': return mode.role === 'host' ? 'Creando partida…' : 'Conectando con el anfitrión…'
    case 'waiting': return 'Esperando al invitado. Comparte el enlace y mantén abierta esta pestaña.'
    case 'ready': return state.pending ? 'Confirmando jugada…' : mode.role === 'host' ? 'Conectado · Juegas con blancas' : 'Conectado · Juegas con negras'
    case 'disconnected': return mode.role === 'host' ? 'El invitado se ha desconectado. Puede volver a entrar con el mismo enlace.' : 'Se perdió la conexión con el anfitrión.'
    case 'error': return 'La conexión en red no está disponible.'
  }
}

function ShareLink({ room }: { room: string }) {
  const [feedback, setFeedback] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const url = new URL(window.location.pathname, window.location.origin)
  url.searchParams.set('partida', room)
  const link = url.href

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
      <Dialog.Description>Envía este enlace a tu rival. Mantén abierta esta pestaña para que pueda jugar.</Dialog.Description>
      <input className="chess-invitation" aria-label="Enlace de invitación" ref={inputRef} value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
      {feedback && <p role="status">{feedback}</p>}
      <div className="chess-dialog-actions">
        <Dialog.Close className="chess-control">Cerrar</Dialog.Close>
        <button type="button" className="chess-control chess-control--primary" onClick={copy}><Link2 size={17} aria-hidden="true" /> Copiar enlace</button>
      </div>
    </>
  )
}

function NetworkGame({ mode, leave }: { mode: MatchMode; leave: () => void }) {
  const [state, setState] = useState(connecting)
  const [attempt, setAttempt] = useState(0)
  const session = useRef<OnlineMatch | null>(null)

  useEffect(() => {
    let disposed = false
    void import('./onlineMatch').then(({ OnlineMatch }) => {
      if (!disposed) session.current = new OnlineMatch(mode, setState)
    }).catch(() => {
      if (!disposed) setState({ ...connecting, status: 'error', message: 'No se pudo iniciar WebRTC. Vuelve a intentarlo.' })
    })
    return () => {
      disposed = true
      session.current?.close()
      session.current = null
    }
  }, [mode, attempt])

  return <Board online={{
    mode, state, leave,
    play: (move) => session.current?.play(move),
    retry: () => { setState(connecting); setAttempt((current) => current + 1) },
  }} />
}

export default function ChessGame() {
  const [mode, setMode] = useState<MatchMode | null>(() => {
    const room = new URLSearchParams(window.location.search).get('partida')
    return room === null ? null : { role: 'guest', room }
  })

  function leave() {
    const url = new URL(window.location.href)
    url.searchParams.delete('partida')
    window.history.replaceState(null, '', url)
    setMode(null)
  }

  return mode ? <NetworkGame mode={mode} leave={leave} /> : <Board createRoom={() => setMode({ role: 'host' })} />
}

function Board({ online, createRoom }: { online?: OnlineBoard; createRoom?: () => void }) {
  const [localMoves, setLocalMoves] = useState(loadMoves)
  const moves = online?.state.moves ?? localMoves
  const [selected, setSelected] = useState<Square | null>(null)
  const [focusedSquare, setFocusedSquare] = useState<Square>(online?.mode.role === 'guest' ? 'e7' : 'e2')
  const [flipped, setFlipped] = useState(online?.mode.role === 'guest')
  const [dialog, setDialog] = useState<GameDialog | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const dialogTrigger = useRef<HTMLElement | null>(null)

  const game = useMemo(() => replay(moves), [moves])
  const history = game.history({ verbose: true })
  const lastMove = history.at(-1)
  const isOnline = Boolean(online)
  const rows = game.board()
  const board = flipped ? rows.reverse().map((row) => row.reverse()) : rows
  const over = game.isGameOver()
  const inCheck = game.inCheck()
  const turn = game.turn()
  const playerColor = online?.mode.role === 'host' ? 'w' : 'b'
  const canPlay = !over && (!online || online.state.status === 'ready' && !online.state.pending && playerColor === turn)
  const legalMoves = selected && canPlay ? game.moves({ square: selected, verbose: true }) : []
  const opponent = turn === 'w' ? 'b' : 'w'
  const statusColor = game.isCheckmate() ? opponent : turn
  const status = gameStatus(game, moves.length > 0)
  const files = flipped ? 'hgfedcba' : 'abcdefgh'
  const topColor = flipped ? 'w' : 'b'
  const bottomColor = flipped ? 'b' : 'w'

  useEffect(() => {
    if (isOnline) return
    try { localStorage.setItem(storageKey, JSON.stringify(localMoves)) } catch { /* Storage is optional. */ }
  }, [isOnline, localMoves])

  useEffect(() => {
    const panel = historyRef.current
    if (panel) panel.scrollTop = panel.scrollHeight
  }, [moves])

  function play(move: Move) {
    if (!canPlay) return
    if (online) online.play(move)
    else setLocalMoves((current) => [...current, move.san])
    setSelected(null)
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
    setSelected(piece?.color === turn && square !== selected ? square : null)
  }

  function boardKeys(event: KeyboardEvent<HTMLButtonElement>, row: number, column: number) {
    if (event.key === 'Escape') {
      setSelected(null)
      return
    }
    const direction = directions[event.key as keyof typeof directions]
    if (!Array.isArray(direction)) return

    event.preventDefault()
    const [rowStep, columnStep] = direction
    const nextRow = row + rowStep
    const nextColumn = column + columnStep
    if (nextRow < 0 || nextRow > 7 || nextColumn < 0 || nextColumn > 7) return

    const nextRank = flipped ? nextRow + 1 : 8 - nextRow
    boardRef.current?.querySelector<HTMLButtonElement>(`[data-square="${files[nextColumn]}${nextRank}"]`)?.focus()
  }

  function undo() {
    setLocalMoves((current) => current.slice(0, -1))
    setSelected(null)
  }

  function reset() {
    setLocalMoves([])
    setSelected(null)
    setFocusedSquare('e2')
    setDialog(null)
  }

  function showDialog(type: 'share' | 'leave' | 'reset', button: HTMLButtonElement) {
    dialogTrigger.current = button
    setDialog({ type })
  }

  return (
    <div className="chess-page">
      <main className="chess-main">
        <div className="chess-heading">
          <h1>Ajedrez</h1>
          <p>{online ? 'Partida en red' : 'Dos jugadores en el mismo dispositivo'}</p>
        </div>

        <div className="chess-layout">
          <section aria-label="Partida de ajedrez" className="chess-play">
            <Player color={topColor} active={!over && turn === topColor} moves={history} />
            <div className="chess-board-frame">
              <div className="chess-board" role="grid" aria-label="Tablero de ajedrez" ref={boardRef}>
                {board.map((row, rowIndex) => {
                  const rank = flipped ? rowIndex + 1 : 8 - rowIndex
                  return (
                    <div className="chess-board-row" role="row" key={rank}>
                      {row.map((piece, columnIndex) => {
                        const file = files[columnIndex]
                        const square = `${file}${rank}` as Square
                        const active = selected === square
                        const destination = legalMoves.find((move) => move.to === square)
                        const last = lastMove?.from === square || lastMove?.to === square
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
                              aria-label={destination ? `${label}, movimiento legal` : label}
                              aria-pressed={active && canPlay}
                              aria-disabled={!canPlay || undefined}
                              tabIndex={square === focusedSquare ? 0 : -1}
                              onFocus={() => setFocusedSquare(square)}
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
              </div>
            </div>

            <Player color={bottomColor} active={!over && turn === bottomColor} moves={history} />
          </section>

          <aside className={online ? 'chess-panel chess-panel--online' : 'chess-panel'} aria-label="Estado y controles de la partida">
            <div className="chess-status" role="status">
              <span className="chess-status-piece"><Piece color={statusColor} type="n" /></span>
              <div>
                <h2>{status.title}</h2>
                <p>{status.detail}</p>
              </div>
            </div>

            {online && <p className="chess-network-status" role="status">{connectionText(online)}</p>}

            <section className="chess-history" aria-labelledby="chess-history-title">
              <h2 id="chess-history-title">Movimientos</h2>
              <div className="chess-history-scroll" ref={historyRef}>
                {history.length === 0 ? (
                  <p className="chess-history-empty">Aún no hay movimientos.</p>
                ) : (
                  <table>
                    <thead><tr><th scope="col">N.º</th><th scope="col">Blancas</th><th scope="col">Negras</th></tr></thead>
                    <tbody>
                      {history.map((move, index) => index % 2 === 0 && (
                        <tr key={index}>
                          <th scope="row">{index / 2 + 1}</th>
                          <td>{moveLabel(move)}</td>
                          <td>{history[index + 1] ? moveLabel(history[index + 1]) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>

            <div className="chess-controls">
              {online ? (
                <>
                  {online.mode.role === 'host' && online.state.room && (
                    <button type="button" className="chess-control chess-control--primary" onClick={(event) => showDialog('share', event.currentTarget)}><Link2 size={17} aria-hidden="true" /> Compartir partida</button>
                  )}
                  {(online.state.status === 'error' && !online.state.room || online.mode.role === 'guest' && online.state.status === 'disconnected') && (
                    <button type="button" className="chess-control" onClick={online.retry}><RotateCcw size={17} aria-hidden="true" /> Reintentar conexión</button>
                  )}
                  <div className="chess-secondary-controls">
                    <button type="button" className="chess-control" onClick={() => setFlipped((current) => !current)}><ArrowDownUp size={16} aria-hidden="true" /> Girar</button>
                    <button type="button" className="chess-control" onClick={(event) => showDialog('leave', event.currentTarget)}>Salir</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="chess-secondary-controls">
                    <button type="button" className="chess-control" onClick={undo} disabled={moves.length === 0}><Undo2 size={17} aria-hidden="true" /> Deshacer</button>
                    <button type="button" className="chess-control" onClick={() => setFlipped((current) => !current)}><ArrowDownUp size={16} aria-hidden="true" /> Girar</button>
                  </div>
                  <button type="button" className="chess-control" onClick={(event) => moves.length ? showDialog('reset', event.currentTarget) : reset()}><RotateCcw size={17} aria-hidden="true" /> Nueva partida</button>
                  <button type="button" className="chess-control chess-control--primary" onClick={createRoom}><Users size={17} aria-hidden="true" /> Crear partida en red <ChevronRight className="chess-control-arrow" size={17} aria-hidden="true" /></button>
                </>
              )}
            </div>
          </aside>
        </div>
      </main>

      <Dialog.Root open={dialog !== null} onOpenChange={(open) => { if (!open) setDialog(null) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="chess-dialog-overlay" />
          <Dialog.Content
            className="chess-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              dialogTrigger.current?.focus()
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
              <ShareLink room={online.state.room} />
            ) : dialog?.type === 'leave' && online ? (
              <>
                <Dialog.Title>Salir de la partida en red</Dialog.Title>
                <Dialog.Description>{online.mode.role === 'host' ? 'Tu rival se desconectará y este enlace dejará de funcionar.' : 'Puedes volver a conectarte con el enlace mientras el anfitrión mantenga abierta la partida.'}</Dialog.Description>
                <div className="chess-dialog-actions">
                  <Dialog.Close className="chess-control">Cancelar</Dialog.Close>
                  <button type="button" className="chess-control chess-control--primary" onClick={online.leave}>Salir de la partida</button>
                </div>
              </>
            ) : dialog?.type === 'reset' && (
              <>
                <Dialog.Title>Empezar una nueva partida</Dialog.Title>
                <Dialog.Description>Se borrarán los movimientos de la partida actual.</Dialog.Description>
                <div className="chess-dialog-actions">
                  <Dialog.Close className="chess-control">Cancelar</Dialog.Close>
                  <button type="button" className="chess-control chess-control--primary" onClick={reset}>Empezar</button>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
