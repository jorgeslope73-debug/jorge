import { opening } from './opening'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import ChessGame from './chess/ChessGame'

opening(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ChessGame />
  </StrictMode>,
))
