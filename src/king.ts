import {
  Scene, OrthographicCamera, WebGLRenderer, Mesh, MeshStandardMaterial,
  DirectionalLight, HemisphereLight, ACESFilmicToneMapping,
} from 'three'
import { makePieceGeometries } from './chess/threePieces'

export function openingKing() {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setSize(360, 640, false)
  renderer.toneMapping = ACESFilmicToneMapping
  const scene = new Scene()
  const camera = new OrthographicCamera(-.405, .405, .72, -.72, .1, 10)
  camera.position.set(0, 1.24, 5)
  camera.lookAt(0, .6, 0)
  const geometry = makePieceGeometries().flight.k
  const material = new MeshStandardMaterial({ color: '#ffc16b', metalness: .48, roughness: .31 })
  const king = new Mesh(geometry, material)
  scene.add(king, new HemisphereLight('#fff1cf', '#885474', 1.25))
  function light(color: string, power: number, x: number, y: number, z: number) {
    const source = new DirectionalLight(color, power)
    source.position.set(x, y, z)
    scene.add(source)
    return source
  }
  const key = light('#fff4da', 3.6, -3, 4, 3)
  light('#ffd690', 5, 3, 2, -2)
  light('#dfdeff', 1.3, 4, 1, 2)
  return {
    frame(progress: number) {
      king.rotation.y = -1.12 + 1.52 * progress
      key.position.x = -4 + 5 * progress
      renderer.render(scene, camera)
      return renderer.domElement
    },
    dispose() {
      geometry.dispose()
      material.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
