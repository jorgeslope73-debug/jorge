import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Chess } from 'chess.js'
import type { Color, Move, PieceSymbol, Square } from 'chess.js'
import { ArrowDownUp, ArrowLeft, ChevronRight, RotateCcw, Undo2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import './chess.css'

const storageKey = 'jorge:ajedrez:partida:v1'
const glyphs = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
const pieceNames = { k: 'rey', q: 'dama', r: 'torre', b: 'alfil', n: 'caballo', p: 'peón' }
const colorNames = { w: 'Blancas', b: 'Negras' }
const spanishNotation: Record<string, string> = { K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' }
const directions = {
  ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
}

type GameDialog = { type: 'reset' } | { type: 'promotion'; moves: Move[] }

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

export default function ChessGame() {
  const [moves, setMoves] = useState(loadMoves)
  const [selected, setSelected] = useState<Square | null>(null)
  const [focusedSquare, setFocusedSquare] = useState<Square>('e2')
  const [flipped, setFlipped] = useState(false)
  const [dialog, setDialog] = useState<GameDialog | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const dialogTrigger = useRef<HTMLElement | null>(null)

  const game = useMemo(() => replay(moves), [moves])
  const history = game.history({ verbose: true })
  const lastMove = history.at(-1)
  const rows = game.board()
  const board = flipped ? rows.reverse().map((row) => row.reverse()) : rows
  const legalMoves = selected ? game.moves({ square: selected, verbose: true }) : []
  const over = game.isGameOver()
  const inCheck = game.inCheck()
  const turn = game.turn()
  const opponent = turn === 'w' ? 'b' : 'w'
  const statusColor = game.isCheckmate() ? opponent : turn
  const status = gameStatus(game, moves.length > 0)
  const files = flipped ? 'hgfedcba' : 'abcdefgh'
  const topColor = flipped ? 'w' : 'b'
  const bottomColor = flipped ? 'b' : 'w'

  useEffect(() => {
    const previousTitle = document.title
    const previousLanguage = document.documentElement.lang
    document.title = 'Ajedrez · Jorge'
    document.documentElement.lang = 'es'
    return () => {
      document.title = previousTitle
      document.documentElement.lang = previousLanguage
    }
  }, [])

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(moves)) } catch { /* Storage is optional. */ }
    const panel = historyRef.current
    if (panel) panel.scrollTop = panel.scrollHeight
  }, [moves])

  function play(move: Move) {
    setMoves((current) => [...current, move.san])
    setSelected(null)
    setDialog(null)
  }

  function chooseSquare(square: Square, button: HTMLButtonElement) {
    setFocusedSquare(square)
    if (over) return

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
    setMoves((current) => current.slice(0, -1))
    setSelected(null)
  }

  function reset() {
    setMoves([])
    setSelected(null)
    setFocusedSquare('e2')
    setDialog(null)
  }

  return (
    <div className="chess-page">
      <div className="chess-topbar">
        <div className="chess-topbar-inner">
          <a className="chess-brand" href="?ajedrez" aria-label="Ajedrez de Jorge">
            <span className="chess-brand-icon" aria-hidden="true">♞</span>
            <span>Jorge<span className="chess-brand-divider">/</span>Ajedrez</span>
          </a>
          <a className="chess-home" href="./"><ArrowLeft size={16} aria-hidden="true" /> Volver al sitio</a>
        </div>
      </div>

      <main className="chess-main">
        <div className="chess-heading">
          <h1>Ajedrez</h1>
          <p>Dos jugadores en el mismo dispositivo</p>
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
                              aria-pressed={active}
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

          <aside className="chess-panel" aria-label="Estado y controles de la partida">
            <div className="chess-status" role="status">
              <span className="chess-status-piece"><Piece color={statusColor} type="n" /></span>
              <div>
                <h2>{status.title}</h2>
                <p>{status.detail}</p>
              </div>
            </div>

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
              <div className="chess-secondary-controls">
                <button type="button" className="chess-control" onClick={undo} disabled={moves.length === 0}><Undo2 size={17} aria-hidden="true" /> Deshacer</button>
                <button type="button" className="chess-control" onClick={() => setFlipped((current) => !current)}><ArrowDownUp size={16} aria-hidden="true" /> Girar</button>
              </div>
              <button
                type="button"
                className="chess-control chess-control--primary"
                onClick={(event) => {
                  if (moves.length === 0) {
                    reset()
                    return
                  }
                  dialogTrigger.current = event.currentTarget
                  setDialog({ type: 'reset' })
                }}
              >
                <RotateCcw size={17} aria-hidden="true" /> Nueva partida <ChevronRight className="chess-control-arrow" size={17} aria-hidden="true" />
              </button>
            </div>
          </aside>
        </div>
      </main>

      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open) setDialog(null) }}>
        <DialogContent
          className="chess-dialog"
          showCloseButton={false}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            dialogTrigger.current?.focus()
          }}
        >
          {dialog?.type === 'promotion' ? (
            <>
              <DialogTitle>Coronar peón</DialogTitle>
              <DialogDescription>Elige la pieza en la que se convierte tu peón.</DialogDescription>
              <div className="chess-promotion-options">
                {dialog.moves.map((move) => move.promotion && (
                  <button type="button" className="chess-control" onClick={() => play(move)} key={move.promotion}>
                    <Piece color={move.color} type={move.promotion} />
                    {pieceNames[move.promotion]}
                  </button>
                ))}
              </div>
              <button type="button" className="chess-control" onClick={() => setDialog(null)}>Cancelar</button>
            </>
          ) : dialog?.type === 'reset' && (
            <>
              <DialogTitle>Empezar una nueva partida</DialogTitle>
              <DialogDescription>Se borrarán los movimientos de la partida actual.</DialogDescription>
              <div className="chess-dialog-actions">
                <button type="button" className="chess-control" onClick={() => setDialog(null)}>Cancelar</button>
                <button type="button" className="chess-control chess-control--primary" onClick={reset}>Empezar</button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
