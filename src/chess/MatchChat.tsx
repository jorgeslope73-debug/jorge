import { useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import type { ChatMessage } from './onlineMatch'

type Props = {
  messages: ChatMessage[]
  playerColor: ChatMessage['color']
  connected: boolean
  send: (text: string) => boolean
}

export default function MatchChat({ messages, playerColor, connected, send }: Props) {
  const [draft, setDraft] = useState('')
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [messages])

  return (
    <aside className="chess-chat" aria-labelledby="match-chat-heading">
      <h2 id="match-chat-heading">Chat de partida</h2>
      <form className="chess-chat-form" onSubmit={(event) => {
        event.preventDefault()
        if (send(draft.trim())) setDraft('')
      }}>
        <input aria-label="Mensaje" placeholder="Escribe un mensaje" value={draft} maxLength={240} disabled={!connected} onChange={(event) => setDraft(event.currentTarget.value)} />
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
  )
}
