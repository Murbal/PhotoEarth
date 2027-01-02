import { Cartesian4, Cartographic, Ellipsoid, type Cartesian3, type Scene } from 'cesium'
import { ELEVATION_STOPS } from '../lib/elevation'
import { geoidUndulation } from '../lib/geoid'

/** What the shaders read for the overlay (TilesetManager and GlobeMaterial bind it). */
export interface ElevationBinding {
  /** xyz: the camera in units of the ellipsoid's radii; w: the square of its length, minus 1. */
  readonly camera: Cartesian4
  /** x: opacity (0: off), y: height of the sea above the ellipsoid, meters. */
  readonly params: Cartesian4
}

export const ELEVATION_UNIFORMS = { camera: 'u_elCamera', params: 'u_elParams' } as const

const f = (v: number): string => v.toFixed(4)
const color = (rgb: readonly number[]): string => `vec3(${rgb.map((c) => f(c / 255)).join(', ')})`

/**
 * The color of a point's height above sea level, as straight-alpha sRGB: the globe takes it as it
 * is, the 3D Tiles need it linear. The height comes from the drawn surface itself.
 */
export const ELEVATION_RECEIVER_GLSL = /* glsl */ `
vec4 pe_elevation(vec3 positionEC) {
  if (u_elParams.x <= 0.0) return vec4(0.0);
  // World coordinates only resolve about half a meter in 32 bits. The camera's own term is worked
  // out in 64, and what is added for the way from there to the point is small.
  vec3 way = czm_inverseViewRotation * positionEC;
  vec3 scaled = way * czm_ellipsoidInverseRadii;
  float excess = u_elCamera.w + 2.0 * dot(u_elCamera.xyz, scaled) + dot(scaled, scaled);
  float ratio = sqrt(max(1.0 + excess, 0.0));
  float radius = length(u_elCamera.xyz / czm_ellipsoidInverseRadii + way) / max(ratio, 0.0001);
  float h = radius * excess / (ratio + 1.0) - u_elParams.y;
  vec3 tone = ${color(ELEVATION_STOPS[0][1])};
${ELEVATION_STOPS.slice(1)
  .map(([meters, rgb], i) => {
    const from = ELEVATION_STOPS[i][0]
    return `  tone = mix(tone, ${color(rgb)}, clamp((h - ${f(from)}) / ${f(meters - from)}, 0.0, 1.0));`
  })
  .join('\n')}
  return vec4(tone, u_elParams.x);
}
`

/** The camera term of the shader, in 64 bits. */
export function elevationCamera(position: Cartesian3, result: Cartesian4): Cartesian4 {
  const { x, y, z } = Ellipsoid.WGS84.oneOverRadii
  const sx = position.x * x
  const sy = position.y * y
  const sz = position.z * z
  return Cartesian4.fromElements(sx, sy, sz, sx * sx + sy * sy + sz * sz - 1, result)
}

const scratch = new Cartographic()

/**
 * The elevation overlay: colors the ground by its height above sea level. The shaders read the
 * height off the surface they draw, so it loads nothing and is as detailed as the view.
 */
export class ElevationLayer {
  readonly binding: ElevationBinding = { camera: new Cartesian4(), params: new Cartesian4() }
  private readonly removePreRender: () => void

  constructor(private readonly scene: Scene) {
    this.removePreRender = scene.preRender.addEventListener(() => this.follow())
  }

  destroy(): void {
    this.removePreRender()
  }

  configure(on: boolean, opacity: number): void {
    const shown = on ? opacity : 0
    if (this.binding.params.x === shown) return
    this.binding.params.x = shown
    this.scene.requestRender()
  }

  private follow(): void {
    const { camera, params } = this.binding
    if (params.x <= 0) return
    const { positionWC } = this.scene.camera
    elevationCamera(positionWC, camera)
    // Sea level under the camera stands for the whole view: it changes by a few meters in 100 km.
    const c = Cartographic.fromCartesian(positionWC, Ellipsoid.WGS84, scratch) as Cartographic | undefined
    if (c) params.y = geoidUndulation((c.latitude * 180) / Math.PI, (c.longitude * 180) / Math.PI)
  }
}
