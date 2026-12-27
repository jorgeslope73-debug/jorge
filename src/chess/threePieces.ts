import {
  BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, LatheGeometry,
  Shape, SphereGeometry, Vector2,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { PieceSymbol } from 'chess.js'

// Original, lightweight Staunton-inspired models. Every piece is one shared mesh geometry.
type Profile = [number, number][]
const foot: Profile = [
  [0, 0], [.26, 0], [.30, .025], [.32, .065], [.315, .095],
  [.27, .13], [.24, .15], [.24, .18], [.26, .20], [.22, .225],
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
  shape.lineTo(-.34, .48)
  shape.quadraticCurveTo(-.39, .53, -.29, .64)
  shape.lineTo(-.15, .76)
  shape.lineTo(-.13, .93)
  shape.lineTo(-.025, .81)
  shape.lineTo(.065, .91)
  shape.lineTo(.13, .77)
  shape.quadraticCurveTo(.29, .68, .25, .40)
  shape.quadraticCurveTo(.27, .27, .21, .19)
  shape.closePath()
  const head = new ExtrudeGeometry(shape, {
    depth: .28, bevelEnabled: true, bevelSize: .025, bevelThickness: .022,
    bevelSegments: 2, curveSegments: 12, steps: 1,
  }).translate(0, 0, -.14)
  // Round the shading on both flat cheeks without changing the silhouette.
  const { position, normal } = head.attributes
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(normal.getZ(i)) < .999) continue
    normal.setXYZ(i, 1.45 * position.getX(i), 1.25 * (position.getY(i) - .55), normal.getZ(i))
  }
  head.normalizeNormals()
  return head
}

// The head is a carved 3D mitre with an unmistakable diagonal opening.
function mitre() {
  const shape = new Shape()
  shape.moveTo(-.145, .64)
  shape.quadraticCurveTo(-.26, .72, -.19, .84)
  shape.quadraticCurveTo(-.13, .94, 0, 1.095)
  shape.lineTo(.145, .93)
  shape.lineTo(.015, .835)
  shape.lineTo(.067, .795)
  shape.lineTo(.189, .885)
  shape.quadraticCurveTo(.27, .73, .145, .64)
  shape.closePath()
  return new ExtrudeGeometry(shape, {
    depth: .255, bevelEnabled: true, bevelSize: .018, bevelThickness: .018,
    bevelSegments: 2, curveSegments: 14, steps: 1,
  }).translate(0, 0, -.1275)
}

export function makePieceGeometries(): { relief: Record<PieceSymbol, BufferGeometry>; flight: Record<PieceSymbol, BufferGeometry> } {
  const pawn = combine([
    lathe([...foot, [.17, .27], [.12, .39], [.11, .46], [.16, .49], [.16, .52], [.10, .55], [0, .55]]),
    ball(.155, 0, .64),
  ])
  const rook = combine([
    lathe([...foot, [.22, .28], [.20, .43], [.21, .55], [.25, .58], [.245, .65], [.22, .69], [0, .69]]),
    box(.57, .13, .57, 0, .72, 0),
    ...[-.185, .185].flatMap(x => [-.185, .185].map(z => box(.19, .22, .19, x, .865, z))),
  ])
  const knight = combine([
    lathe([...foot, [.25, .26], [.24, .29], [0, .29]]),
    horse(),
  ])
  const bishop = combine([
    lathe([...foot, [.17, .27], [.105, .46], [.105, .55], [.19, .58], [.19, .62], [.13, .65], [0, .65]]),
    mitre(),
  ])
  const queen = combine([
    lathe([...foot, [.17, .27], [.115, .49], [.115, .59], [.20, .62], [.20, .66], [.16, .69], [.23, .76], [.29, .83], [.275, .86], [.17, .79], [0, .79]]),
    ...Array.from({ length: 5 }, (_, index) => {
      const angle = index * 2 * Math.PI / 5
      return new CylinderGeometry(.020, .083, .26, 8).translate(0, .965, .24).rotateY(angle)
    }),
    ball(.115, 0, .88, 0, 1.25),
    ball(.055, 0, 1.035),
  ])
  const king = combine([
    lathe([...foot, [.17, .28], [.12, .50], [.12, .64], [.20, .68], [.20, .72], [.15, .75], [.20, .80], [.19, .86], [.105, .91], [0, .92]]),
    new CylinderGeometry(.064, .075, .10, 16).translate(0, .955, 0),
    box(.14, .33, .13, 0, 1.10, 0),
    box(.43, .14, .13, 0, 1.15, 0),
  ])

  // Keep the taller pieces readable without obscuring neighbouring squares in the overhead view.
  king.scale(1, .96, 1)
  queen.scale(1, .99, 1)
  bishop.scale(1, .94, 1)
  rook.scale(1, .90, 1)
  knight.scale(1, 1.01, 1)
  pawn.scale(.84, .82, .84)
  // Present real, shaded 3D reliefs to the overhead camera. A normal upright
  // chessman is almost circular from above; this local pose retains the familiar
  // front silhouette without tilting or distorting the board/cell coordinates.
  const models: Record<PieceSymbol, BufferGeometry> = { p: pawn, r: rook, n: knight, b: bishop, q: queen, k: king }
  const flight = {} as Record<PieceSymbol, BufferGeometry>
  const heights: Record<PieceSymbol, number> = { p: .69, r: .84, n: .89, b: .87, q: .91, k: .92 }
  for (const [type, geometry] of Object.entries(models) as [PieceSymbol, BufferGeometry][]) {
    const upright = geometry.clone()
    geometry.rotateX(-72 * Math.PI / 180)
    geometry.computeBoundingBox()
    const bounds = geometry.boundingBox!
    const width = bounds.max.x - bounds.min.x
    const depth = bounds.max.z - bounds.min.z
    const scale = Math.min(.81 / width, heights[type] / depth)
    // Reduce relief depth to keep cast shadows local and preserve a stable footprint.
    geometry.scale(scale, scale * .53, scale)
    geometry.computeBoundingBox()
    const posed = geometry.boundingBox!
    geometry.translate(-(posed.min.x + posed.max.x) / 2, .015 - posed.min.y, -(posed.min.z + posed.max.z) / 2)
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    // The flyover uses upright models. A GPU morph makes a seamless transition
    // to the exact same relief geometry used during the overhead game.
    upright.morphAttributes.position = [geometry.getAttribute('position').clone()]
    upright.morphAttributes.normal = [geometry.getAttribute('normal').clone()]
    upright.computeBoundingBox()
    upright.computeBoundingSphere()
    flight[type] = upright
  }
  return { relief: models, flight }
}
