import {
  Cartesian3,
  Cartesian4,
  Credit,
  Matrix4,
  Transforms,
  UrlTemplateImageryProvider,
  WebMercatorTilingScheme,
  type CreditDisplay,
  type ImageryLayer,
  type Scene
} from 'cesium'
import type { HikingTrailsSettings } from '@shared/types'
import { anchorTerms, HIKING_TRAILS, levelTransform, planTrails, TRAIL_LEVELS, worldMercator, type TrailView } from '../lib/hikingTrails'
import { appState } from '../store/appStore'
import { MosaicLevel, type MosaicLayer } from './MosaicLevel'

/** Wait after the camera stops, so a string of short moves loads tiles once. */
const SETTLE_MS = 400

/** What the 3D Tiles' shader reads for the trails (TilesetManager binds it). */
export interface HikingTrailsBinding {
  readonly levels: readonly MosaicLayer[]
  /** Per level, see levelTransform; all zero: not in use. */
  readonly transforms: readonly Cartesian4[]
  /** See anchorTerms. */
  readonly anchor: Cartesian4
  readonly eyeToLocal: Matrix4
  /** x: opacity (0: off). */
  readonly params: Cartesian4
}

const LEVELS = Array.from({ length: TRAIL_LEVELS }, (_, k) => k)

export const HIKING_TRAILS_UNIFORMS = {
  textures: LEVELS.map((k) => `u_htTexture${k}`),
  transforms: LEVELS.map((k) => `u_htTransform${k}`),
  anchor: 'u_htAnchor',
  eyeToLocal: 'u_htEyeToLocal',
  params: 'u_htParams'
} as const

/** The trails' color at a fragment, as linear straight-alpha color. Same steps as mercatorOffset. */
export const HIKING_TRAILS_RECEIVER_GLSL = /* glsl */ `
// Lays a level over the coarser ones, fading at its border. The colors are premultiplied.
vec4 pe_ht_level(sampler2D t, vec4 m, vec2 merc, vec4 under) {
  vec2 uv = m.xy + merc * m.zw;
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  // Sampled in every fragment, since mip selection needs derivatives across a quad.
  vec4 c = texture(t, clamp(uv, 0.0, 1.0));
  return m.z > 0.0 ? mix(under, c, clamp(edge / 0.05, 0.0, 1.0)) : under;
}

vec4 pe_hikingTrails(vec3 positionEC) {
  if (u_htParams.x <= 0.0) return vec4(0.0);
  vec3 enu = (u_htEyeToLocal * vec4(positionEC, 1.0)).xyz;
  float sinLat = u_htAnchor.x;
  float cosLat = u_htAnchor.y;
  float axis = u_htAnchor.z;
  float dx = enu.z * cosLat - enu.y * sinLat;
  float dz = enu.y * cosLat + enu.z * sinLat;
  float dp = (dx * (2.0 * axis + dx) + enu.x * enu.x) / (length(vec2(axis + dx, enu.x)) + axis);
  float dLat = atan(dz * cosLat - dp * sinLat, u_htAnchor.w + dp * cosLat + dz * sinLat);
  float halfLat = 0.5 * dLat;
  float d = 2.0 * (cosLat * cos(halfLat) - sinLat * sin(halfLat)) * sin(halfLat);
  float q = d / (1.0 - sinLat * (sinLat + d));
  float q2 = q * q;
  vec2 merc = vec2(atan(enu.x, axis + dx), -q * (1.0 + q2 * (1.0 / 3.0 + q2 / 5.0))) / czm_twoPi;
  vec4 c = vec4(0.0);
${[...LEVELS].reverse().map((k) => `  c = pe_ht_level(u_htTexture${k}, u_htTransform${k}, merc, c);`).join('\n')}
  if (c.a <= 0.0) return vec4(0.0);
  return vec4(czm_srgbToLinear(c.rgb / c.a), c.a * u_htParams.x);
}
`

/**
 * Marked hiking routes on the 3D view. On the terrain globe they are an imagery layer; on the
 * 3D Tiles, mosaics of tiles around the camera and the point it looks at (see planTrails),
 * which the tileset's shader drapes. They move along when the camera rests. Off costs nothing.
 */
export class HikingTrails {
  readonly binding: HikingTrailsBinding
  private readonly levels: readonly MosaicLevel[]
  /** Listed under "Data sources"; TrailsCredit also shows it on screen when the trails appear. */
  private readonly credit = new Credit(HIKING_TRAILS.imagery.credit, false)
  private readonly fixedToEnu = Matrix4.clone(Matrix4.IDENTITY)
  private anchor = { x: 0.5, y: 0.5 }
  private settings: HikingTrailsSettings = appState().settings.hikingTrails
  private layer: ImageryLayer | null = null
  private onTiles = false
  private timer: number | null = null
  private readonly removePreRender: () => void

  constructor(
    private readonly scene: Scene,
    private readonly creditDisplay: CreditDisplay,
    /** Where the view is now; null before the camera is known. */
    private readonly view: () => TrailView | null
  ) {
    this.levels = LEVELS.map(() => new MosaicLevel(scene, { scale: 1, missing: null, name: 'hiking trails' }, () => this.apply()))
    this.binding = {
      levels: this.levels,
      transforms: LEVELS.map(() => new Cartesian4()),
      anchor: new Cartesian4(0, 1, 1, 1),
      eyeToLocal: Matrix4.clone(Matrix4.IDENTITY),
      params: new Cartesian4()
    }
    this.removePreRender = scene.preRender.addEventListener(() => {
      if (this.onTiles) Matrix4.multiply(this.fixedToEnu, scene.camera.inverseViewMatrix, this.binding.eyeToLocal)
    })
  }

  destroy(): void {
    this.removePreRender()
    this.cancelTimer()
    this.removeLayer()
    this.levels.forEach((level) => level.release())
  }

  /** The trails are part of the view, so a picture of it must credit them. */
  get shown(): boolean {
    return this.layer !== null || this.binding.params.x > 0
  }

  /** Applies settings; `globeVisible`: the globe stands in for the 3D Tiles (else they are the view). */
  configure(settings: HikingTrailsSettings, globeVisible: boolean): void {
    this.settings = settings
    if (settings.enabled && globeVisible) {
      this.layer ??= this.addLayer()
      this.layer.alpha = settings.opacity
    } else this.removeLayer()
    const onTiles = settings.enabled && !globeVisible
    if (onTiles !== this.onTiles) {
      this.onTiles = onTiles
      // The globe layer credits itself.
      if (onTiles) {
        this.creditDisplay.addStaticCredit(this.credit)
        this.recenter()
      } else {
        this.creditDisplay.removeStaticCredit(this.credit)
        this.cancelTimer()
        this.levels.forEach((level) => level.release())
      }
    }
    this.apply()
  }

  /** The camera stopped: moves the mosaics along once it rests. */
  onViewSettled(): void {
    if (!this.onTiles) return
    this.cancelTimer()
    this.timer = window.setTimeout(() => {
      this.timer = null
      this.recenter()
    }, SETTLE_MS)
  }

  private cancelTimer(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
  }

  private addLayer(): ImageryLayer {
    const { url, tileSize, maximumLevel } = HIKING_TRAILS.imagery
    const provider = new UrlTemplateImageryProvider({
      url,
      tilingScheme: new WebMercatorTilingScheme(),
      tileWidth: tileSize,
      tileHeight: tileSize,
      maximumLevel,
      credit: this.credit
    })
    provider.errorEvent.addEventListener(() => undefined)
    return this.scene.imageryLayers.addImageryProvider(provider)
  }

  private removeLayer(): void {
    if (this.layer) this.scene.imageryLayers.remove(this.layer, true)
    this.layer = null
  }

  private recenter(): void {
    const view = this.view()
    if (!view) return
    this.anchor = worldMercator(view.longitude, view.latitude)
    Cartesian4.fromArray(anchorTerms(view.latitude), 0, this.binding.anchor)
    const origin = Cartesian3.fromDegrees(view.longitude, view.latitude)
    Matrix4.inverseTransformation(Transforms.eastNorthUpToFixedFrame(origin), this.fixedToEnu)
    planTrails(view).forEach((plan, k) => this.levels[k].show(HIKING_TRAILS, plan))
    this.apply()
  }

  /** Points the shader at the current mosaics. */
  private apply(): void {
    const { params, transforms } = this.binding
    this.levels.forEach(({ texture, rect }, k) => {
      if (texture) Cartesian4.fromArray(levelTransform([rect.x, rect.y, rect.z, rect.w], this.anchor), 0, transforms[k])
      else Cartesian4.clone(Cartesian4.ZERO, transforms[k])
    })
    params.x = this.onTiles && this.levels.some((level) => level.texture) ? this.settings.opacity : 0
    this.scene.requestRender()
  }
}
