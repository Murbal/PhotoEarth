import { Cartesian2, Cartesian3, Cartesian4, Ellipsoid, Matrix4, PostProcessStage, type CesiumContext, type Scene } from 'cesium'
import { airLight, coverThreshold, extinction, FOG_VISIBILITY, hazeAtCamera } from '../lib/air'
import type { AirNow } from '../lib/airForecast'
import { geoidUndulation } from '../lib/geoid'
import { AIR_FS } from './airShaders'
import { RECEIVER_UNIFORMS } from './TerrainShadows'
import type { ShadowBinding } from './shadows/ShadowCompute'

/** The fog sets in over this depth below its top, and its top rises and falls by this much, meters. */
const FOG_EDGE = 45
const FOG_BILLOWS = 55
/** Below any ground: the layer has no underside. */
const NO_BASE = -1e5
/** From this cover on there are no gaps. */
const CLOSED = 0.97
/** Part of the light on the ground that is direct sun, taken away in the shadow of a cloud. */
const CLOUD_SHADOW = 0.5
const MOVING_STRIDE = 2.2
/** Where the preview fades out for a rising camera (meters): from orbit it would cover whole countries. */
const FADE_FROM = 25_000
const FADE_TO = 80_000
/** Light in the air without a simulated sun: plain daylight. */
const FLAT_ALTITUDE = 40

/**
 * The view keeps the ground visible at night, at a fraction of daylight. Fog is at least as bright
 * as that, or it would look like a hole. Haze isn't: it would drown the stars.
 */
const NIGHT_FOG = new Cartesian3(0.2, 0.22, 0.28)

const DEG = 180 / Math.PI

/**
 * Fog, low cloud and haze over the whole view, as a post-process stage: the 3D Tiles, the terrain globe, the
 * sky and the stars all get it alike. It only exists while something is switched on, so clear
 * air costs nothing.
 */
export class Air {
  private stage: PostProcessStage | null = null
  private now: AirNow | null = null
  private hidden = false
  private flat = false
  private moving = false
  private readonly air = new Cartesian2()
  private readonly up = new Cartesian3()
  private readonly fog = new Cartesian4()
  private readonly cloud = new Cartesian4()
  private haze = 0
  private readonly sky = new Cartesian3()
  private readonly fogSky = new Cartesian3()
  private readonly sun = new Cartesian3()
  private readonly removePreRender: () => void

  constructor(
    private readonly scene: Scene,
    private readonly shadows: ShadowBinding
  ) {
    this.setSun(FLAT_ALTITUDE, true)
    this.removePreRender = scene.preRender.addEventListener(() => this.update())
  }

  /** `hidden`: a data overlay is on, whose colors should read as its legend says. */
  configure(now: AirNow, hidden: boolean): void {
    this.now = now
    this.hidden = hidden
    const wanted = !hidden && (now.layer !== null || now.haze !== null)
    if (wanted && !this.stage) this.stage = this.scene.postProcessStages.add(this.createStage()) as PostProcessStage
    if (this.stage) this.stage.enabled = wanted
    this.scene.requestRender()
  }

  /** Broken cloud is drawn more coarsely while the camera moves. */
  setMoving(moving: boolean): void {
    if (this.moving === moving) return
    this.moving = moving
    if (this.stage?.enabled) this.scene.requestRender()
  }

  /** Sun altitude at the view, degrees. `flat`: no simulated sun. */
  setSun(altitude: number, flat: boolean): void {
    this.flat = flat
    const light = airLight(flat ? FLAT_ALTITUDE : altitude)
    Cartesian3.fromArray(light.sky, 0, this.sky)
    // Without a simulated sun there is no direction to light it from: evenly instead.
    if (flat) {
      Cartesian3.add(this.sky, Cartesian3.multiplyByScalar(Cartesian3.fromArray(light.sun), 0.4, new Cartesian3()), this.sky)
      Cartesian3.clone(Cartesian3.ZERO, this.sun)
    } else Cartesian3.fromArray(light.sun, 0, this.sun)
    Cartesian3.maximumByComponent(this.sky, NIGHT_FOG, this.fogSky)
  }

  destroy(): void {
    this.removePreRender()
    if (this.stage && !this.scene.isDestroyed()) this.scene.postProcessStages.remove(this.stage)
    this.stage = null
  }

  /** The camera's part of the uniforms, once per frame. */
  private update(): void {
    const now = this.now
    if (!this.stage?.enabled || !now || this.hidden) return
    const camera = this.scene.camera
    const position = camera.positionCartographic
    const normal = Ellipsoid.WGS84.geodeticSurfaceNormal(camera.positionWC, new Cartesian3())
    if (!position || !normal) return
    Matrix4.multiplyByPointAsVector(camera.viewMatrix, normal, this.up)
    this.air.x = position.height
    this.air.y = 1 / (2 * Cartesian3.magnitude(camera.positionWC))
    const fade = 1 - Math.min(1, Math.max(0, (position.height - FADE_FROM) / (FADE_TO - FADE_FROM)))
    const geoid = geoidUndulation(position.latitude * DEG, position.longitude * DEG)
    const stretch = this.scene.verticalExaggeration
    const base = this.scene.verticalExaggerationRelativeHeight
    const rendered = (msl: number) => (msl + geoid - base) * stretch + base
    const l = now.layer
    this.fog.y = l ? extinction(FOG_VISIBILITY[l.fogDensity]) * fade : 0
    if (l) {
      const aloft = l.fogBase !== null
      // Thin layers have flatter tops.
      const depth = aloft ? l.fogTop - l.fogBase! : Infinity
      this.fog.x = rendered(l.fogTop)
      this.fog.z = Math.min(FOG_EDGE, depth * 0.3) * stretch
      this.fog.w = Math.min(FOG_BILLOWS, depth * 0.3) * stretch
      this.cloud.x = aloft ? rendered(l.fogBase!) : NO_BASE
      this.cloud.y = l.fogCover >= CLOSED ? -1 : coverThreshold(l.fogCover)
      this.cloud.z = aloft ? 1 : 0
      this.cloud.w = this.flat ? 0 : CLOUD_SHADOW * fade
    }
    this.haze = now.haze !== null ? hazeAtCamera(now.haze * 1000, position.height - geoid) * fade : 0
  }

  private createStage(): PostProcessStage {
    const b = this.shadows
    const fallback = () => (this.scene as unknown as { context: CesiumContext }).context.defaultTexture
    const uniforms: Record<string, () => unknown> = {
      u_air: () => this.air,
      u_airUpEC: () => this.up,
      u_airStride: () => (this.moving ? MOVING_STRIDE : 1),
      u_fog: () => this.fog,
      u_cloud: () => this.cloud,
      u_haze: () => this.haze,
      u_airSky: () => this.sky,
      u_airFog: () => this.fogSky,
      u_airSun: () => this.sun,
      [RECEIVER_UNIFORMS.params]: () => (this.flat ? UNSHADED : b.params),
      [RECEIVER_UNIFORMS.eyeToLocal]: () => b.eyeToLocal,
      [RECEIVER_UNIFORMS.exaggeration]: () => b.exaggeration
    }
    RECEIVER_UNIFORMS.masks.forEach((name, k) => (uniforms[name] = () => b.masks[k] ?? fallback()))
    RECEIVER_UNIFORMS.rects.forEach((name, k) => (uniforms[name] = () => b.rects[k]))
    return new PostProcessStage({ name: 'photoearth_air', fragmentShader: AIR_FS, uniforms })
  }
}

const UNSHADED = new Cartesian4(0, 0, 1, 0)
