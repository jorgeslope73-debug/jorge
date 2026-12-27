import { useEffect, useRef } from 'react'
import type { Color, Move, PieceSymbol, Square } from 'chess.js'
import {
  DepthTexture, HalfFloatType, LinearMipmapLinearFilter, ShaderMaterial, WebGLRenderTarget,
  ACESFilmicToneMapping, AmbientLight, BackSide, BoxGeometry, CanvasTexture, CircleGeometry,
  Color as ThreeColor, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, OrthographicCamera, PCFShadowMap, PerspectiveCamera, PlaneGeometry, Raycaster,
  RingGeometry, Scene, Shape, ShapeGeometry, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three'
import type { BufferGeometry, Material } from 'three'
import { makePieceGeometries } from './threePieces'
import { isCinematicCapture, motionDuration } from './boardMotion'
import type { BoardMotion } from './boardMotion'

type Chessman = { square: Square; color: Color; type: PieceSymbol }
type Journey = { from: Square; to: Square; color: Color; type: PieceSymbol; promotion?: PieceSymbol }

export type Board3DState = {
  board: (Chessman | null)[][]
  flipped: boolean
  myTurn: boolean
  selected: Square | null
  legalMoves: Move[]
  lastPieces: Journey[]
  trace: Journey[]
  checked: Square | null
  focused: Square | null
  motion: BoardMotion | null
  movingPieces: Journey[]
  introRound: number | null
}

type MovingMesh = { mesh: Mesh; start: Vector3; end: Vector3; promotion?: PieceSymbol }
export type Board3DProps = {
  state: Board3DState
  onReady: (ready: boolean) => void
  onPick: (square: Square) => void
  onFinished: (id: string) => void
  onIntroFinished: (round: number) => void
}

const light = new ThreeColor('#d2c9dd')
const dark = new ThreeColor('#80738f')
const gold = new ThreeColor('#f3cb76')
const activeFrame = new ThreeColor('#13c863')
const normalFrame = new ThreeColor('#493952')
const introDuration = 2850
function smooth(t: number) {
  const p = Math.min(1, Math.max(0, t))
  return p * p * (3 - 2 * p)
}

function world(square: Square, flipped: boolean) {
  const col = square.charCodeAt(0) - 97
  const row = 8 - Number(square[1])
  return new Vector3(flipped ? 3.5 - col : col - 3.5, 0, flipped ? 3.5 - row : row - 3.5)
}

function squareAt(row: number, col: number, flipped: boolean): Square {
  return `${'abcdefgh'[flipped ? 7 - col : col]}${flipped ? row + 1 : 8 - row}` as Square
}

function plane<G extends BufferGeometry, M extends Material>(geometry: G, material: M, y = 0) {
  const mesh = new Mesh(geometry, material)
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = y
  return mesh
}

function coordinateTexture(flipped: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1024
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas no disponible.')
  ctx.font = 'bold 25px system-ui, sans-serif'
  ctx.textBaseline = 'top'
  for (let row = 0; row < 8; row++) {
    ctx.fillStyle = row % 2 ? '#f8f2ff' : '#554363'
    ctx.textAlign = 'left'
    ctx.fillText(String(flipped ? row + 1 : 8 - row), 8, row * 128 + 7)
  }
  for (let col = 0; col < 8; col++) {
    ctx.fillStyle = (7 + col) % 2 ? '#f8f2ff' : '#554363'
    ctx.textAlign = 'right'
    ctx.fillText('abcdefgh'[flipped ? 7 - col : col], (col + 1) * 128 - 8, 995)
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

// A narrow inverted-hull contour keeps the silhouettes visible on both tile colours.
function outlineMaterial(color: string) {
  const material = new MeshBasicMaterial({ color, side: BackSide, toneMapped: false })
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = vec3(position) + normal * 0.016;')
  }
  return material
}

// One depth-aware lens pass, used only while the capture camera is close.
class CaptureFocus {
  private backdrop = new ThreeColor(0x362e46) // Compensate for tone mapping in the lens pass.
  private target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter,
    depthTexture: new DepthTexture(1, 1),
  })
  private uniforms = {
    picture: { value: this.target.texture },
    depths: { value: this.target.depthTexture },
    planes: { value: new Vector2() },
    focus: { value: new Vector2() },
    blur: { value: new Vector2() },
  }
  private lens = new ShaderMaterial({
    uniforms: this.uniforms, depthTest: false, depthWrite: false,
    vertexShader: `
      varying vec2 coord;
      void main() {
        coord = uv;
        gl_Position = vec4(position.xy, 0., 1.);
      }`,
    fragmentShader: `
      uniform sampler2D picture, depths;
      uniform vec2 planes, focus, blur;
      varying vec2 coord;
      float distanceAt(vec2 p) {
        float z = texture2D(depths, p).x;
        return planes.x * planes.y / mix(planes.y, planes.x, z);
      }
      void main() {
        float depth = distanceAt(coord);
        float offset = max(focus.x - depth, depth - focus.y);
        float radius = smoothstep(0., 1.65, offset);
        float lod = max(0., log2(max(1., radius * blur.x * float(textureSize(picture, 0).x) * .24)));
        vec3 color = textureLod(picture, coord, lod).rgb;
        float weight = 1.;
        if (radius > .015) {
          // A spiral disc. Reject focused foreground samples to avoid halos.
          vec2 dir = vec2(1., 0.);
          for (int i = 0; i < 24; i++) {
            dir = mat2(-.73737, .67549, -.67549, -.73737) * dir;
            vec2 p = coord + dir * blur * radius * sqrt((float(i) + .5) / 24.);
            float w = depth > focus.y ? smoothstep(focus.y, focus.y + .4, distanceAt(p)) : 1.;
            color += textureLod(picture, p, lod).rgb * w;
            weight += w;
          }
        }
        gl_FragColor = vec4(color / weight, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
  private quad = new Mesh(new PlaneGeometry(2, 2), this.lens)
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private size = new Vector2()

  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, strength: number,
    attacker: Vector3, defender: Vector3) {
    const size = renderer.getDrawingBufferSize(this.size)
    size.multiplyScalar(Math.min(1, 1080 / Math.max(size.x, size.y))).floor()
    this.target.setSize(size.x, size.y)
    this.uniforms.planes.value.set(camera.near, camera.far)
    const radius = Math.min(size.x, size.y) * .023 * strength
    this.uniforms.blur.value.set(radius / size.x, radius / size.y)
    const background = scene.background
    renderer.setRenderTarget(this.target)
    scene.background = this.backdrop
    try {
      renderer.render(scene, camera)
    } finally {
      scene.background = background
      renderer.setRenderTarget(null)
    }
    // Project the centres of both pieces onto the optical axis, including jumps.
    const m = camera.matrixWorldInverse.elements
    const depth = (p: Vector3) => -(m[2] * p.x + m[6] * (p.y + .48) + m[10] * p.z + m[14])
    const a = depth(attacker), b = depth(defender)
    this.uniforms.focus.value.set(Math.min(a, b) - .42, Math.max(a, b) + .42)
    renderer.render(this.quad, this.camera)
  }

  dispose() {
    this.target.dispose()
    this.lens.dispose()
    this.quad.geometry.dispose()
  }
}

class ChessScene {
  private captureFocus?: CaptureFocus
  private renderer: WebGLRenderer
  private surface: HTMLDivElement
  private finish: (id: string) => void
  private finishIntro: (round: number) => void
  private ready: () => void
  private fail: () => void
  private scene = new Scene()
  private camera = new OrthographicCamera(-4.5, 4.5, 4.5, -4.5, .1, 50)
  private raycaster = new Raycaster()
  private models = makePieceGeometries()
  private modelGeometry = this.models.relief
  private introGeometry = this.models.flight
  private lightDirection = new Vector3()
  private rimLight = new DirectionalLight('#d4e4ff', 1.15)
  private softLight = new DirectionalLight('#fff0d6', .74)
  private pieceMaterial = {
    w: new MeshStandardMaterial({ color: '#ecd5ab', roughness: .31, metalness: 0 }),
    b: new MeshStandardMaterial({ color: '#41465a', roughness: .28, metalness: .05 }),
  }
  private outlineMaterial = { w: outlineMaterial('#69533f'), b: outlineMaterial('#252734') }
  private ghostMaterial = {
    w: new MeshStandardMaterial({ color: '#f3e5cd', transparent: true, opacity: .33, depthWrite: false, roughness: .5 }),
    b: new MeshStandardMaterial({ color: '#332944', transparent: true, opacity: .35, depthWrite: false, roughness: .5 }),
  }
  private tileGeometry = new PlaneGeometry(1, 1)
  private tiles: Mesh<PlaneGeometry, MeshStandardMaterial>[] = []
  private frameMaterial = new MeshStandardMaterial({ color: normalFrame, roughness: .49, metalness: .10 })
  private frameGeometry = new BoxGeometry(8.42, .34, 8.42)
  private rimGeometry = new BoxGeometry(8.47, .08, 8.47)
  private rimMaterial = new MeshStandardMaterial({ color: '#32263c', roughness: .41, metalness: .2 })
  private labelsGeometry = new PlaneGeometry(8, 8)
  private labels = [coordinateTexture(false), coordinateTexture(true)]
  private labelsMaterial = new MeshBasicMaterial({ map: this.labels[0], transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 })
  private labelMesh = plane(this.labelsGeometry, this.labelsMaterial, .008)
  private dotGeometry = new CircleGeometry(.125, 24)
  private ringGeometry = new RingGeometry(.393, .443, 36)
  private markerMaterial = new MeshBasicMaterial({ color: '#2c2342', transparent: true, opacity: .65, depthWrite: false })
  private focusMaterial = new MeshBasicMaterial({ color: '#fff2b0', transparent: true, opacity: .85, depthWrite: false })
  private arrowGeometry = new BoxGeometry(1, .014, .072)
  private arrowMaterial = new MeshBasicMaterial({ color: '#574066', transparent: true, opacity: .64, depthWrite: false })
  private arrowHeadGeometry: ShapeGeometry
  private pieces = new Group()
  private overlays = new Group()
  private moves = new Group()
  private pickable: Mesh[] = []
  private moving: MovingMesh[] = []
  private captured: Mesh | null = null
  private capturePosition = new Vector3()
  private captureDirection = new Vector3()
  private impactGeometry = new RingGeometry(.46, .52, 48)
  private impactMaterial = new MeshBasicMaterial({ color: '#ffdfa0', transparent: true, opacity: 0, depthWrite: false })
  private impactRing = plane(this.impactGeometry, this.impactMaterial, .035)
  private closeCamera = new PerspectiveCamera(35, 1, .05, 500)
  private captureYaw = 0
  private captureTilt = 70
  private cameraTarget = new Vector3()
  private observer: ResizeObserver
  private state: Board3DState | null = null
  private introRound: number | null = null
  private introStart: number | null = null
  private introFrameTime: number | null = null
  private introFinishedRound: number | null = null
  private animationStart: number | null = null
  private animationId: string | null = null
  private finishedId: string | null = null
  private raf = 0
  private disposed = false
  private failed = false
  private firstFrame = false
  private width = 0
  private height = 0

  constructor(surface: HTMLDivElement, renderer: WebGLRenderer, finish: (id: string) => void, finishIntro: (round: number) => void, ready: () => void, fail: () => void) {
    // All rendering is on demand. No game loop runs while the position is static.
    this.renderer = renderer
    this.surface = surface
    this.finish = finish
    this.finishIntro = finishIntro
    this.ready = ready
    this.fail = fail
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    // Paint the backdrop with the scene so the grid cannot show through the tilted view.
    renderer.setClearColor(0x211a2c, 1)
    renderer.outputColorSpace = SRGBColorSpace
    renderer.toneMapping = ACESFilmicToneMapping
    renderer.toneMappingExposure = .96
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = PCFShadowMap
    renderer.domElement.className = 'chess-3d-canvas'
    renderer.domElement.setAttribute('aria-hidden', 'true')
    renderer.domElement.addEventListener('webglcontextlost', this.contextLost)
    surface.appendChild(renderer.domElement)

    const hemi = new HemisphereLight('#f6f4ff', '#b69e99', .92)
    this.scene.add(hemi, new AmbientLight('#ffffff', .20))
    const key = new DirectionalLight('#ffe8ca', 2.55)
    key.position.set(-5, 10, 5)
    key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    key.shadow.intensity = .78
    key.shadow.radius = 2.2
    key.shadow.camera.left = -6
    key.shadow.camera.right = 6
    key.shadow.camera.top = 6
    key.shadow.camera.bottom = -6
    key.shadow.camera.near = .5
    key.shadow.camera.far = 25
    key.shadow.normalBias = .018
    key.shadow.bias = -.00012
    this.scene.add(key)
    this.scene.add(this.rimLight, this.softLight)

    const base = new Mesh(this.frameGeometry, this.frameMaterial)
    base.position.y = -.20
    base.receiveShadow = true
    this.scene.add(base)
    const rim = new Mesh(this.rimGeometry, this.rimMaterial)
    rim.position.y = -.38
    this.scene.add(rim)
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const material = new MeshStandardMaterial({ color: (row + col) % 2 === 0 ? light : dark, roughness: .54 })
        const tile = plane(this.tileGeometry, material)
        tile.position.set(col - 3.5, 0, row - 3.5)
        tile.receiveShadow = true
        this.tiles.push(tile)
        this.scene.add(tile)
      }
    }
    const arrow = new Shape()
    arrow.moveTo(-.15, -.17)
    arrow.lineTo(.20, 0)
    arrow.lineTo(-.15, .17)
    arrow.closePath()
    this.arrowHeadGeometry = new ShapeGeometry(arrow)
    this.impactRing.visible = false
    this.scene.add(this.labelMesh, this.pieces, this.overlays, this.moves, this.impactRing)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(surface)
    this.resize()
  }

  private contextLost = (event: Event) => {
    event.preventDefault()
    this.handleError()
  }

  private handleError() {
    if (this.failed || this.disposed) return
    this.failed = true
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.fail()
  }

  private resize() {
    if (this.disposed || this.failed) return
    const width = Math.max(1, this.surface.clientWidth)
    const height = Math.max(1, this.surface.clientHeight)
    if (this.width === width && this.height === height) return
    this.width = width
    this.height = height
    this.renderer.setSize(width, height, false)
    this.requestRender()
  }

  private createPiece(piece: { color: Color; type: PieceSymbol }, ghost = false) {
    const flight = !ghost && ((this.introRound !== null && this.introFinishedRound !== this.introRound) || isCinematicCapture(this.state?.motion ?? null))
    const geometry = flight ? this.introGeometry[piece.type] : this.modelGeometry[piece.type]
    const mesh = new Mesh(geometry, ghost ? this.ghostMaterial[piece.color] : this.pieceMaterial[piece.color])
    mesh.castShadow = !ghost
    mesh.receiveShadow = !ghost
    if (!ghost) {
      const outline = new Mesh(geometry, this.outlineMaterial[piece.color])
      outline.name = 'piece-outline'
      mesh.add(outline)
      // Cinematics start/end in the relief pose, not in an upright pop.
      if (flight && this.introRound === null) this.morphPiece(mesh, 1)
    }
    return mesh
  }

  private morphPiece(mesh: Mesh, amount: number) {
    if (mesh.morphTargetInfluences) mesh.morphTargetInfluences[0] = amount
    const outline = mesh.getObjectByName('piece-outline')
    if (outline instanceof Mesh && outline.morphTargetInfluences) outline.morphTargetInfluences[0] = amount
  }

  private addMarker(square: Square, capture: boolean, focused = false) {
    const mesh = plane(capture || focused ? this.ringGeometry : this.dotGeometry, focused ? this.focusMaterial : this.markerMaterial, .018)
    mesh.position.copy(world(square, this.state!.flipped))
    mesh.position.y = .018
    this.overlays.add(mesh)
  }

  private addTrace(piece: Journey) {
    const state = this.state!
    const start = world(piece.from, state.flipped)
    const end = world(piece.to, state.flipped)
    const ghost = this.createPiece(piece, true)
    ghost.position.copy(start)
    ghost.renderOrder = 2
    this.overlays.add(ghost)
    const direction = end.clone().sub(start)
    const length = direction.length()
    if (length < .1) return
    direction.normalize()
    const arrow = new Mesh(this.arrowGeometry, this.arrowMaterial)
    arrow.position.copy(start).addScaledVector(direction, length / 2)
    arrow.position.y = .027
    arrow.scale.x = Math.max(.1, length - .70)
    arrow.rotation.y = -Math.atan2(direction.z, direction.x)
    this.overlays.add(arrow)
    const head = plane(this.arrowHeadGeometry, this.arrowMaterial, .03)
    head.position.copy(end).addScaledVector(direction, -.40)
    head.position.y = .03
    head.rotation.z = Math.atan2(-direction.z, direction.x)
    this.overlays.add(head)
  }

  // Choose a clear broadside view once, not a new angle as the attacker moves.
  private chooseCaptureAngle(start: Vector3, end: Vector3) {
    const centre = start.clone().lerp(end, .5)
    const side = Math.atan2(end.z - start.z, start.x - end.x)
    const span = start.distanceTo(end) / 2
    let best = Infinity
    for (const offset of [.16, -.16, .37, -.37, 0]) {
      for (const reverse of [0, Math.PI]) {
        const a = side + offset + reverse
        const yaw = Math.atan2(Math.sin(a), Math.cos(a))
        let obstruction = 0
        let score = Math.abs(yaw) * .17 + Math.abs(offset - .16) * .45
        for (const piece of this.pieces.children) {
          const x = piece.position.x - centre.x, z = piece.position.z - centre.z
          const depth = x * Math.sin(yaw) + z * Math.cos(yaw)
          const across = Math.abs(x * Math.cos(yaw) - z * Math.sin(yaw))
          if (depth > 0 && depth < 3 && across < span + .65) {
            score += 3 - depth
            obstruction = Math.max(obstruction, smooth((3 - depth) / 2))
          }
        }
        if (score < best) {
          best = score
          this.captureYaw = yaw
          // Raise the camera in crowded positions, keeping foreground pieces upright.
          this.captureTilt = 70 - 22 * obstruction
        }
      }
    }
  }

  update(state: Board3DState) {
    if (this.disposed || this.failed) return
    try {
      this.state = state
      if (state.introRound !== this.introRound) {
        this.introRound = state.introRound
        this.introStart = null
        this.introFrameTime = null
      }
      const id = state.motion?.id ?? null
      if (id !== this.animationId) {
        this.animationId = id
        this.animationStart = null
        this.finishedId = null
      }
      this.frameMaterial.color.copy(state.myTurn ? activeFrame : normalFrame)
      // Keep the turn indicator bright even on the shaded side of the board.
      this.frameMaterial.emissive.set(state.myTurn ? '#00813a' : 0)
      this.rimMaterial.color.set(state.myTurn ? '#36fa83' : '#32263c')
      this.rimMaterial.emissive.set(state.myTurn ? '#00a547' : 0)
      this.labelsMaterial.map = this.labels[state.flipped ? 1 : 0]
      this.pieces.clear()
      this.overlays.clear()
      this.moves.clear()
      this.pickable = []
      this.moving = []
      this.captured = null
      this.impactRing.visible = false
      const last = new Set(state.lastPieces.flatMap(move => [move.from, move.to]))
      const inFlight = new Set(state.movingPieces.map(piece => piece.to))
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          const square = squareAt(r, c, state.flipped)
          const tile = this.tiles[r * 8 + c]
          tile.userData.square = square
          tile.material.color.copy((r + c) % 2 === 0 ? light : dark)
          if (last.has(square)) tile.material.color.lerp(gold, .56)
          if (state.checked === square) tile.material.color.set('#df8492')
          if (state.selected === square) tile.material.color.set('#c5a1ef')
          this.pickable.push(tile)
          const piece = state.board[r]?.[c]
          if (!piece || inFlight.has(square)) continue
          const mesh = this.createPiece(piece)
          mesh.position.copy(world(square, state.flipped))
          mesh.userData.square = square
          this.pieces.add(mesh)
          this.pickable.push(mesh)
        }
      }
      for (const legal of state.legalMoves) this.addMarker(legal.to, Boolean(legal.captured))
      if (state.focused) this.addMarker(state.focused, false, true)
      for (const piece of state.trace) this.addTrace(piece)
      if (state.motion) {
        for (const piece of state.movingPieces) {
          const mesh = this.createPiece(piece)
          const start = world(piece.from, state.flipped)
          const end = world(piece.to, state.flipped)
          mesh.position.copy(start)
          this.moves.add(mesh)
          this.moving.push({ mesh, start, end, promotion: piece.promotion })
        }
        const move = state.motion.move
        if (move.captured) {
          const captureSquare = move.isEnPassant() ? `${move.to[0]}${move.from[1]}` as Square : move.to
          const mesh = this.createPiece({ type: move.captured, color: move.color === 'w' ? 'b' : 'w' })
          this.capturePosition.copy(world(captureSquare, state.flipped))
          this.captureDirection.copy(world(move.to, state.flipped)).sub(world(move.from, state.flipped)).normalize()
          mesh.position.copy(this.capturePosition)
          this.moves.add(mesh)
          this.captured = mesh
          this.chooseCaptureAngle(this.moving[0].start, this.capturePosition)
        }
      }
      this.requestRender()
    } catch { this.handleError() }
  }

  private requestRender() {
    if (this.raf || this.failed || this.disposed) return
    this.raf = requestAnimationFrame(this.render)
  }

  private lightShot(yaw: number, close: number) {
    // Cross-light the close-up from opposite sides of the lens. Blend back
    // to fixed board lighting so the pieces stay readable between turns.
    const sin = Math.sin(yaw), cos = Math.cos(yaw)
    this.rimLight.position.set(6, 6, -7).lerp(this.lightDirection.set(7 * cos - 6 * sin, 3, -7 * sin - 6 * cos), close)
    this.softLight.position.set(0, 5, 9).lerp(this.lightDirection.set(-6 * cos + 8 * sin, 4, 6 * sin + 8 * cos), close)
    this.rimLight.intensity = 1.15 + 1.6 * close
    this.softLight.intensity = .74 + .65 * close
  }

  private render = (time: number) => {
    this.raf = 0
    if (this.disposed || this.failed || !this.state) return
    try {
      const motion = this.state.motion
      const cinematic = isCinematicCapture(motion)
      const firstMotionFrame = Boolean(motion && this.animationStart === null)
      if (firstMotionFrame) this.animationStart = time
      const t = motion ? Math.min(1, Math.max(0, (time - this.animationStart!) / motionDuration(motion))) : 0
      // Settle on both stationary pieces before moving. Hold the landing
      // until the defender has fallen, then reverse the camera move.
      const dive = cinematic ? smooth(t / .26) * (1 - smooth((t - .78) / .22)) : 0
      const relief = 1 - smooth(dive / .7)
      const attacker = this.moving[0]
      const distance = cinematic && attacker ? attacker.start.distanceTo(attacker.end) : 0
      const facing = -Math.cos(this.captureYaw) * this.captureDirection.x +
        Math.sin(this.captureYaw) * this.captureDirection.z
      const knightYaw = this.captureYaw + (facing < 0 ? (this.captureYaw > 0 ? -Math.PI : Math.PI) : 0)
      const travel = Math.min(1, Math.max(0, cinematic ? (t - .32) / .36 : (t - .12) / .64))
      const approach = 1 - .63 / Math.max(1, distance)
      const advance = cinematic
        ? approach * smooth((t - .32) / .23) + (1 - approach) * smooth((t - .55) / .13)
        : smooth(travel)
      const impact = cinematic ? smooth((t - .56) / .15) : 0
      for (const { mesh, start, end, promotion } of this.moving) {
        mesh.position.copy(start).lerp(end, advance)
        mesh.position.y = cinematic
          ? (motion?.move.piece === 'n' ? 1.04 : .17) * Math.sin(Math.PI * smooth((t - .32) / .26))
          : Math.sin(Math.PI * travel) * .33
        const promotedGeometry = promotion && (cinematic ? this.introGeometry[promotion] : this.modelGeometry[promotion])
        if (promotedGeometry && travel > .93 && mesh.geometry !== promotedGeometry) {
          mesh.geometry = promotedGeometry
          mesh.updateMorphTargets()
          const outline = mesh.getObjectByName('piece-outline')
          if (outline instanceof Mesh) {
            outline.geometry = mesh.geometry
            outline.updateMorphTargets()
          }
        }
        if (cinematic) {
          this.morphPiece(mesh, relief)
          // Turn the knight's profile towards the opponent during the descent.
          if ((promotedGeometry && mesh.geometry === promotedGeometry ? promotion : motion?.move.piece) === 'n') {
            mesh.rotation.y = knightYaw * dive
          }
        }
      }
      if (this.captured) {
        const scale = 1 - (cinematic ? smooth((t - .67) / .10) : Math.min(1, Math.max(0, (travel - .65) / .35)))
        this.captured.scale.setScalar(Math.max(.001, scale))
        this.captured.visible = scale > .005
        if (cinematic) {
          this.morphPiece(this.captured, relief)
          if (motion?.move.captured === 'n') {
            this.captured.rotation.y = (knightYaw + (knightYaw > 0 ? -Math.PI : Math.PI)) * dive
          }
          // A restrained piece reaction, always in the actual capture square
          // (which differs from the destination for en passant).
          this.captured.position.copy(this.capturePosition).addScaledVector(this.captureDirection, .76 * impact)
          this.captured.position.y = Math.sin(1.48 * impact) * .28 * scale
          this.captured.rotation.x = this.captureDirection.z * 1.48 * impact
          this.captured.rotation.z = -this.captureDirection.x * 1.48 * impact
          const wave = Math.min(1, Math.max(0, (t - .56) / .19))
          this.impactRing.visible = wave > 0 && wave < 1
          this.impactRing.position.copy(this.capturePosition)
          this.impactRing.position.y = .035
          this.impactRing.scale.setScalar(.78 + 1.5 * wave)
          this.impactMaterial.opacity = .78 * (1 - wave) ** 2
        }
      }
      const intro = this.introRound !== null && this.introFinishedRound !== this.introRound
      const firstIntroFrame = intro && this.introStart === null
      if (firstIntroFrame) this.introStart = time
      else if (intro && this.introFrameTime !== null) {
        // Never skip most of the flyover because of shader compilation or a
        // temporarily stalled GPU. Limit advancement across an unusually slow frame.
        this.introStart! += Math.max(0, time - this.introFrameTime - 500)
      }
      if (intro) this.introFrameTime = time
      const progress = intro ? Math.min(1, Math.max(0, (time - this.introStart!) / introDuration)) : 1
      let viewSize = 4.34
      let camera: OrthographicCamera | PerspectiveCamera = this.camera
      if (intro && progress < 1) {
        // Sweep from a close, low diagonal view over the player’s pieces,
        // travel towards the centre and then climb smoothly to the overhead view.
        const glide = smooth(progress)
        const climb = smooth((progress - .14) / .86)
        const angle = 72 * (1 - climb) * Math.PI / 180
        const azimuth = (-49 * (1 - glide) + 24 * Math.sin(Math.PI * progress)) * Math.PI / 180
        this.lightShot(azimuth, 1 - climb)
        const target = new Vector3(1.7 * (1 - glide), .20 * (1 - climb), 2.45 * (1 - glide))
        this.camera.up.set(0, 1, 0)
        this.camera.position.set(
          target.x + 13 * Math.sin(angle) * Math.sin(azimuth),
          target.y + 13 * Math.cos(angle),
          target.z + 13 * Math.sin(angle) * Math.cos(azimuth),
        )
        this.camera.lookAt(target)
        viewSize = 2.65 + 1.69 * smooth((progress - .08) / .87)
      } else if (cinematic && dive > 0 && attacker) {
        const target = this.cameraTarget.copy(attacker.mesh.position)
        target.lerp(this.capturePosition, .5 * (1 - impact))
        const separation = Math.hypot(attacker.mesh.position.x - this.capturePosition.x,
          attacker.mesh.position.z - this.capturePosition.z)
        const jump = motion?.move.piece === 'n' ? attacker.mesh.position.y : 0
        target.multiplyScalar(dive)
        target.y = (.51 + .36 * jump) * dive
        // Frame the actual separation, including long diagonals and en passant.
        const halfShot = Math.max(1.12 + .45 * jump, .56 * separation + .75)
        viewSize += (halfShot - viewSize) * dive
        const yaw = this.captureYaw * dive
        this.lightShot(yaw, dive)
        const tilt = this.captureTilt * Math.PI / 180 * dive
        const radius = viewSize / (.0003 + .32 * dive)
        const sin = Math.sin(yaw), cos = Math.cos(yaw)
        camera = this.closeCamera
        camera.aspect = this.width / this.height
        camera.fov = 2 * Math.atan(viewSize / (radius * Math.min(1, camera.aspect))) * 180 / Math.PI
        camera.near = Math.max(.05, radius - 16)
        camera.far = radius + 24
        camera.up.set(-sin * Math.cos(tilt), Math.sin(tilt), -cos * Math.cos(tilt))
        camera.position.set(sin * Math.sin(tilt), Math.cos(tilt), cos * Math.sin(tilt))
          .multiplyScalar(radius).add(target)
        camera.lookAt(target)
        camera.updateProjectionMatrix()
      } else {
        this.lightShot(0, 0)
        // Exact overhead for ordinary moves and after the capture cinematic.
        this.camera.position.set(0, 13, 0)
        this.camera.up.set(0, 0, -1)
        this.camera.lookAt(0, 0, 0)
      }
      if (intro) {
        const introRelief = smooth((progress - .53) / .42)
        for (const piece of this.pieces.children) if (piece instanceof Mesh) this.morphPiece(piece, introRelief)
      } else if (cinematic) {
        for (const piece of this.pieces.children) if (piece instanceof Mesh) this.morphPiece(piece, relief)
      }
      const ratio = this.width / this.height
      const halfHeight = viewSize / Math.min(1, ratio)
      const halfWidth = halfHeight * ratio
      this.camera.left = -halfWidth
      this.camera.right = halfWidth
      this.camera.top = halfHeight
      this.camera.bottom = -halfHeight
      this.camera.updateProjectionMatrix()
      if (camera === this.closeCamera && dive > .35 && attacker &&
          (this.renderer.extensions?.has('EXT_color_buffer_float') || this.renderer.extensions?.has('EXT_color_buffer_half_float'))) {
        this.captureFocus ??= new CaptureFocus()
        this.captureFocus.render(this.renderer, this.scene, this.closeCamera, smooth((dive - .35) / .65),
          attacker.mesh.position, this.capturePosition)
      } else {
        this.renderer.render(this.scene, camera)
      }
      if (firstMotionFrame) this.animationStart = performance.now()
      if (firstIntroFrame) {
        // The first draw may compile shaders. Start counting only once drawn.
        this.introStart = performance.now()
        this.introFrameTime = this.introStart
      }
      // A context alone is not enough: reveal the board only after the actual
      // position has been rendered successfully into its canvas.
      if (!this.firstFrame) {
        this.firstFrame = true
        this.ready()
      }
      if (intro && progress < 1) this.requestRender()
      else if (intro && this.introRound !== null) {
        this.introFinishedRound = this.introRound
        this.finishIntro(this.introRound)
      }
      if (motion && t < 1) this.requestRender()
      else if (motion && this.finishedId !== motion.id) {
        this.finishedId = motion.id
        this.finish(motion.id)
      }
    } catch { this.handleError() }
  }

  pick(clientX: number, clientY: number): Square | null {
    if (this.failed || this.disposed || !this.state || this.state.motion) return null
    // A tap on the flyover skips it rather than selecting a square in perspective.
    if (this.introRound !== null && this.introFinishedRound !== this.introRound) {
      this.introFrameTime = performance.now()
      this.introStart = this.introFrameTime - introDuration
      this.requestRender()
      return null
    }
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    this.raycaster.setFromCamera(new Vector2(
      (clientX - rect.left) / rect.width * 2 - 1,
      -(clientY - rect.top) / rect.height * 2 + 1,
    ), this.camera)
    // The nearest real mesh wins, so tapping a piece's head also selects its own square.
    const hit = this.raycaster.intersectObjects(this.pickable, false)[0]
    return (hit?.object.userData.square as Square | undefined) ?? null
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.observer.disconnect()
    cancelAnimationFrame(this.raf)
    this.renderer.domElement.removeEventListener('webglcontextlost', this.contextLost)
    for (const tile of this.tiles) tile.material.dispose()
    for (const geometry of [
      ...Object.values(this.modelGeometry), ...Object.values(this.introGeometry), this.tileGeometry, this.frameGeometry,
      this.rimGeometry, this.labelsGeometry, this.dotGeometry, this.ringGeometry,
      this.arrowGeometry, this.arrowHeadGeometry, this.impactGeometry,
    ]) geometry.dispose()
    for (const material of [
      ...Object.values(this.pieceMaterial), ...Object.values(this.ghostMaterial), ...Object.values(this.outlineMaterial),
      this.frameMaterial, this.rimMaterial, this.labelsMaterial, this.markerMaterial,
      this.focusMaterial, this.arrowMaterial, this.impactMaterial,
    ]) material.dispose()
    for (const texture of this.labels) texture.dispose()
    this.scene.traverse(object => {
      if (object instanceof DirectionalLight) object.shadow.map?.dispose()
    })
    this.captureFocus?.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }
}

export default function Board3D({ state, onReady, onPick, onFinished, onIntroFinished }: Board3DProps) {
  const surface = useRef<HTMLDivElement>(null)
  const scene = useRef<ChessScene | null>(null)
  const finished = useRef(onFinished)
  const introFinished = useRef(onIntroFinished)

  useEffect(() => { finished.current = onFinished }, [onFinished])
  useEffect(() => { introFinished.current = onIntroFinished }, [onIntroFinished])
  useEffect(() => {
    if (!surface.current) return
    let current: ChessScene | null = null
    let renderer: WebGLRenderer | null = null
    try {
      renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
      current = new ChessScene(surface.current, renderer, id => finished.current(id), round => introFinished.current(round), () => onReady(true), () => {
        onReady(false)
        current?.dispose()
        scene.current = null
      })
      scene.current = current
    } catch {
      if (current) current.dispose()
      else if (renderer) {
        renderer.dispose()
        renderer.forceContextLoss()
        renderer.domElement.remove()
      }
      scene.current = null
      onReady(false)
    }
    return () => { current?.dispose(); scene.current = null }
  }, [onReady])
  useEffect(() => { scene.current?.update(state) }, [state])

  return <div ref={surface} className="chess-3d-surface" aria-hidden="true" onClick={event => {
    const square = scene.current?.pick(event.clientX, event.clientY)
    if (square) onPick(square)
  }} />
}
