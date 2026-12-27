import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import { MessageCircle, Send, Sparkle } from 'lucide-react'
import type { ChatMessage } from './matchState'
import { chatPing } from './chatSound'

type ElementRef = RefObject<HTMLElement | null>
type Props = {
  messages: ChatMessage[]
  received: number
  boardRef: ElementRef
  playerColor: ChatMessage['color']
  connected: boolean
  send: (text: string) => boolean
}

const stars = Array.from({ length: 14 }, (_, i) => {
  const angle = 2 * Math.PI * i / 14
  return {
    '--star-x': Math.round(Math.cos(angle) * (119 + i % 3 * 9)) + 'px',
    '--star-y': Math.round(Math.sin(angle) * (47 + i % 4 * 8)) + 'px',
    animationDelay: (i * 73 % 420) + 'ms',
  } as CSSProperties
})

function ChatNotice({ board, badge, count, read }: {
  board: ElementRef; badge: ElementRef; count: number; read: () => void
}) {
  const pill = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(true)
  useLayoutEffect(() => {
    const node = pill.current
    if (!node) return
    function position() {
      const area = board.current?.getBoundingClientRect()
      const target = badge.current?.getBoundingClientRect()
      if (!area || !target || !node) return
      const x = Math.max(0, area.left) + Math.min(innerWidth, area.right)
      const y = Math.max(0, area.top) + Math.min(innerHeight, area.bottom)
      const cx = Math.max(128, Math.min(innerWidth - 128, x / 2))
      const cy = Math.max(60, Math.min(innerHeight - 60, y / 2))
      node.style.left = cx + 'px'
      node.style.top = cy + 'px'
      node.style.setProperty('--chat-dx', target.left + target.width / 2 - cx + 'px')
      node.style.setProperty('--chat-dy', target.top + target.height / 2 - cy + 'px')
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position)
    const timeout = window.setTimeout(() => setVisible(false), 2500)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position)
    }
  }, [board, badge, visible])

  if (!visible) return null
  return (
    <button ref={pill} type="button" className="chess-chat-notice" onClick={read}>
      <MessageCircle size={19} aria-hidden="true" />
      {count === 1 ? 'Nuevo mensaje' : count + ' mensajes nuevos'}
      {stars.map((style, i) => <Sparkle key={i} style={style} size={8 + i % 3 * 4} fill="currentColor" aria-hidden="true" />)}
    </button>
  )
}

export default function MatchChat({ messages, received, boardRef, playerColor, connected, send }: Props) {
  const [draft, setDraft] = useState('')
  const [seen, setSeen] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const badgeRef = useRef<HTMLButtonElement>(null)
  const lastSound = useRef(0)
  if (seen > received) setSeen(0)
  const unread = Math.max(0, received - seen)

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [messages])

  useEffect(() => {
    if (received > lastSound.current) chatPing()
    lastSound.current = received
  }, [received])

  function read() {
    setSeen(received)
  }

  return (
    <>
      <aside className={unread ? 'chess-chat chess-chat--unread' : 'chess-chat'} aria-labelledby="match-chat-heading" onClick={read}>
        <h2 id="match-chat-heading">Chat de partida</h2>
        <form className="chess-chat-form" onSubmit={(event) => {
          event.preventDefault()
          if (send(draft.trim())) setDraft('')
        }}>
          <input aria-label="Mensaje" placeholder={unread ? 'Mensaje' : 'Escribe un mensaje'} value={draft} maxLength={240} disabled={!connected} onChange={(event) => setDraft(event.currentTarget.value)} />
          {unread > 0 && (
            <button type="button" ref={badgeRef} className="chess-chat-badge"
              aria-label={unread === 1 ? 'Un mensaje nuevo. Marcar como leído' : unread + ' mensajes nuevos. Marcar como leídos'}
              onClick={read}>
              <MessageCircle size={15} aria-hidden="true" />{unread > 99 ? '99+' : unread}
            </button>
          )}
          <button type="submit" className="chess-control" aria-label="Enviar mensaje" disabled={!connected || !draft.trim()}><Send size={16} aria-hidden="true" /></button>
        </form>
        <ul className="chess-chat-messages" role="log" aria-label="Mensajes" ref={listRef}>
          {!messages.length && <li className="chess-chat-empty">{connected ? 'Aún no hay mensajes.' : 'Conéctate con tu rival para chatear.'}</li>}
          {messages.map(({ id, color, text }) => (
            <li key={id} className={color === playerColor ? 'chess-chat-own' : undefined}>
              <span>{color === playerColor ? 'Tú' : 'Rival'}</span>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </aside>
      {unread > 0 && <ChatNotice key={received} board={boardRef} badge={badgeRef} count={unread} read={() => {
        read()
        listRef.current?.scrollIntoView({ block: 'nearest' })
      }} />}
    </>
  )
}
