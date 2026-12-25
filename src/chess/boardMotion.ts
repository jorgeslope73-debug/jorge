import type { Move } from 'chess.js'

export type BoardMotion = { id: string; move: Move; cinematic: boolean }

export const normalMoveDuration = 960
export const captureMoveDuration = 2520

export function isCinematicCapture(motion: BoardMotion | null) {
  return Boolean(motion?.cinematic && motion.move.captured)
}

export function motionDuration(motion: BoardMotion) {
  return isCinematicCapture(motion) ? captureMoveDuration : normalMoveDuration
}
