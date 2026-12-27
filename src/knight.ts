import {
  DirectionalLight, ExtrudeGeometry, Group, HemisphereLight, LatheGeometry,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, OrthographicCamera, Scene,
  Shape, SRGBColorSpace, Texture, Vector2, WebGLRenderer,
} from 'three'

// Trace the crest in the 512px app icon's coordinates. The two faces carry
// its artwork, while the polished bevels and turned plinth give it depth.
function crest() {
  const shape = new Shape()
  shape.moveTo(184, 338)
  shape.quadraticCurveTo(182, 328, 166, 321)
  shape.bezierCurveTo(169, 270, 236, 244, 226, 203)
  shape.quadraticCurveTo(181, 201, 177, 226)
  shape.lineTo(155, 230)
  shape.lineTo(138, 216)
  shape.lineTo(137, 191)
  shape.lineTo(177, 145)
  shape.lineTo(181, 131)
  shape.lineTo(224, 99)
  shape.lineTo(221, 65)
  shape.quadraticCurveTo(243, 70, 256, 85)
  shape.quadraticCurveTo(286, 86, 311, 99)
  shape.lineTo(319, 116)
  shape.lineTo(328, 121)
  shape.lineTo(353, 158)
  shape.lineTo(349, 178)
  shape.lineTo(354, 185)
  shape.lineTo(363, 227)
  shape.lineTo(349, 246)
  shape.lineTo(340, 287)
  shape.quadraticCurveTo(299, 304, 313, 338)
  shape.closePath()
  const geometry = new ExtrudeGeometry(shape, {
    depth: 66, bevelSize: 2, bevelThickness: 5, bevelSegments: 3, curveSegments: 16,
  })
  geometry.rotateX(Math.PI).translate(-248, 252, 33)
  return geometry
}

export function openingKnight(icon: HTMLImageElement) {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setSize(648, 864, false)
  const scene = new Scene()
  const camera = new OrthographicCamera(-159, 159, 212, -212, 1, 1500)
  camera.position.set(0, 52, 1000)
  camera.lookAt(0, 0, 0)
  const texture = new Texture(icon)
  texture.colorSpace = SRGBColorSpace
  texture.needsUpdate = true
  const gilt = new MeshBasicMaterial({ map: texture })
  const edge = new MeshStandardMaterial({ color: '#ffac35', metalness: .42, roughness: .31 })
  const head = crest()
  const base = new LatheGeometry([
    [0, 438], [103, 438], [106, 435], [106, 415], [100, 412], [100, 397],
    [98, 392], [90, 385], [77, 375], [70, 367], [66, 358], [66, 347],
    [72, 346], [72, 336], [69, 335], [0, 335],
  ].map(([r, y]) => new Vector2(r, 252 - y)), 64)
  for (const geometry of [head, base]) {
    const { position, uv } = geometry.attributes
    for (let i = 0; i < position.count; i++) {
      uv.setXY(i, (248 + position.getX(i)) / icon.naturalWidth, 1 - (252 - position.getY(i)) / icon.naturalHeight)
    }
  }
  const knight = new Group()
  knight.add(new Mesh(head, [gilt, edge]), new Mesh(base, gilt))
  const key = new DirectionalLight('#fff0cb', 3)
  scene.add(knight, key, new HemisphereLight('#fff1cf', '#a65321', 1.6))
  return {
    frame(progress: number) {
      knight.rotation.y = -.78 + .86 * progress
      key.position.set(-4 + 5 * progress, 4, 3)
      renderer.render(scene, camera)
      return renderer.domElement
    },
    dispose() {
      head.dispose()
      base.dispose()
      texture.dispose()
      gilt.dispose()
      edge.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
