import { lazy, Suspense } from 'react'
import './App.css'
import Header from './sections/Header'
import Hero from './sections/Hero'
import NewsGrid from './sections/NewsGrid'
import BottomContent from './sections/BottomContent'
import InterviewBanner from './sections/InterviewBanner'

const ChessGame = lazy(() => import('./chess/ChessGame'))

function App() {
  if (new URLSearchParams(window.location.search).has('ajedrez')) {
    return (
      <Suspense fallback={<p role="status">Cargando el tablero…</p>}>
        <ChessGame />
      </Suspense>
    )
  }

  return (
    <div className="min-h-screen bg-white">
      <Header />
      <main>
        <Hero />
        <NewsGrid />
        <BottomContent />
      </main>
      <InterviewBanner />
    </div>
  )
}

export default App
