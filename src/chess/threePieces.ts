import {
  BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, LatheGeometry,
  Shape, SphereGeometry, Vector2,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { PieceSymbol } from 'chess.js'

// Original, lightweight Staunton-inspired models. Every piece is one shared mesh geometry.
type Profile = [number, number][]
const foot: Profile = [
  [0, 0], [.28, 0], [.33, .025], [.35, .065], [.345, .095],
  [.30, .13], [.27, .15], [.27, .18], [.29, .20], [.24, .225],
]

function lathe(profile: Profile) {
  return new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), 24)
}

function ball(radius: number, x: number, y: number, z = 0, sy = 1) {
  return new SphereGeometry(radius, 18, 12).scale(1, sy, 1).translate(x, y, z)
}

function box(w: number, h: number, d: number, x: number, y: number, z: number) {
  return new BoxGeometry(w, h, d).translate(x, y, z)
}

function combine(parts: BufferGeometry[]) {
  const clean = parts.map(geometry => {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    flat.deleteAttribute('uv')
    if (flat !== geometry) geometry.dispose()
    return flat
  })
  const merged = mergeGeometries(clean)
  for (const geometry of clean) geometry.dispose()
  if (!merged) throw new Error('No se pudo crear el modelo de ajedrez.')
  merged.computeBoundingSphere()
  return merged
}

function horse() {
  const shape = new Shape()
  shape.moveTo(-.23, .19)
  shape.quadraticCurveTo(-.12, .33, -.075, .49)
  shape.lineTo(-.29, .49)
  shape.quadraticCurveTo(-.34, .54, -.27, .61)
  shape.lineTo(-.13, .70)
  shape.lineTo(-.10, .82)
  shape.lineTo(-.015, .75)
  shape.lineTo(.055, .80)
  shape.lineTo(.10, .71)
  shape.quadraticCurveTo(.29, .67, .27, .40)
  shape.quadraticCurveTo(.27, .27, .21, .19)
  shape.closePath()
  return new ExtrudeGeometry(shape, {
    depth: .23, bevelEnabled: true, bevelSize: .025, bevelThickness: .022,
    bevelSegments: 2, curveSegments: 12, steps: 1,
  }).translate(0, 0, -.115)
}

export function makePieceGeometries(): Record<PieceSymbol, BufferGeometry> {
  const pawn = combine([
    lathe([...foot, [.17, .27], [.12, .39], [.11, .46], [.16, .49], [.16, .52], [.10, .55], [0, .55]]),
    ball(.155, 0, .64),
  ])
  const rook = combine([
    lathe([...foot, [.22, .28], [.20, .43], [.21, .55], [.27, .57], [.28, .63], [.23, .66], [.23, .70], [0, .70]]),
    ...Array.from({ length: 6 }, (_, index) => {
      const angle = index * Math.PI / 3
      return new BoxGeometry(.13, .13, .13).translate(0, .735, .22).rotateY(angle)
    }),
  ])
  const knight = combine([
    lathe([...foot, [.25, .26], [.24, .29], [0, .29]]),
    horse(),
  ])
  const bishop = combine([
    lathe([...foot, [.17, .27], [.105, .46], [.105, .55], [.19, .58], [.19, .62], [.13, .65], [.17, .69], [.17, .73], [.12, .83], [.045, .92], [0, .95]]),
    ball(.045, 0, .943),
  ])
  const queen = combine([
    lathe([...foot, [.17, .27], [.115, .49], [.115, .59], [.20, .62], [.20, .66], [.16, .69], [.23, .76], [.26, .83], [.19, .855], [.13, .79], [0, .79]]),
    ...Array.from({ length: 8 }, (_, index) => {
      const angle = index * Math.PI / 4
      return ball(.047, Math.sin(angle) * .224, .855, Math.cos(angle) * .224)
    }),
    ball(.092, 0, .85, 0, 1.15),
    ball(.04, 0, .972),
  ])
  const king = combine([
    lathe([...foot, [.17, .28], [.12, .50], [.12, .64], [.20, .68], [.20, .72], [.15, .75], [.20, .80], [.19, .86], [.105, .91], [0, .92]]),
    new CylinderGeometry(.064, .075, .10, 16).translate(0, .955, 0),
    box(.08, .20, .08, 0, 1.06, 0),
    box(.22, .075, .08, 0, 1.09, 0),
  ])

  // Keep the taller pieces readable without obscuring neighbouring squares in the overhead view.
  king.scale(1, .90, 1)
  queen.scale(1, .96, 1)
  bishop.scale(1, .97, 1)
  rook.scale(1, .94, 1)
  knight.scale(1, 1.03, 1)
  pawn.scale(.9, .88, .9)
  return { p: pawn, r: rook, n: knight, b: bishop, q: queen, k: king }
}
