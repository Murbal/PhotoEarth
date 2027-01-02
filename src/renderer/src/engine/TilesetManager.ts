import {
  Cartesian2,
  Cartesian3,
  Cesium3DTileset,
  CustomShader,
  IonResource,
  LightingModel,
  Matrix4,
  type Resource,
  ShadowMode,
  TextureUniform,
  UniformType,
  type Camera,
  type Scene
} from 'cesium'
import { classifyIonError } from '@shared/apiErrors'
import type { ApiCheck } from '@shared/types'
import { SKY_LIGHT, type PreviewLight } from '../lib/lightPreview'
import { RECEIVER_GLSL } from './shadows/shaders'
import type { ShadowBinding } from './shadows/ShadowCompute'
import { ContentGate } from './ContentGate'
import { ELEVATION_RECEIVER_GLSL, ELEVATION_UNIFORMS, type ElevationBinding } from './ElevationLayer'
import { casterVisible, installFastTiles } from './FastTiles'
import { LIGHT_POLLUTION_RECEIVER_GLSL, LIGHT_POLLUTION_UNIFORMS, type LightPollutionBinding } from './LightPollution'
import { distanceLodDensity, MotionLod } from './MotionLod'
import { RECEIVER_UNIFORMS } from './TerrainShadows'
import { VIEWSHED_RECEIVER_GLSL } from './viewshed/shaders'
import type { ViewshedBinding } from './viewshed/ViewshedCompute'
import { WEATHER_RECEIVER_GLSL, WEATHER_UNIFORMS, type WeatherBinding } from './WeatherLayer'
import { VIEWSHED_RECEIVER_UNIFORMS } from './ViewshedTool'
import { installTileRequests } from './TileRequests'
import { httpStatusOf, responseTextOf } from './util'

/** Shadowed surfaces keep this much of their color: a cool skylight tint. */
export const SHADOW_TINT = Cartesian3.fromArray(SKY_LIGHT)

/**
 * The tileset's shader. Google's tiles are unlit (lighting is baked into the photos), so
 * this applies the simulated sun itself: heightmap terrain shadows (RECEIVER_GLSL) and
 * night/twilight dimming, plus the light pollution overlay (LIGHT_POLLUTION_RECEIVER_GLSL),
 * the weather layer (WEATHER_RECEIVER_GLSL), elevation (ELEVATION_RECEIVER_GLSL) and the viewshed
 * visibility overlay (VIEWSHED_RECEIVER_GLSL) on top. It publishes the factor it applied (pe_F0 + (pe_F1 − pe_F0)·vis) so the patched shadow-map receive shader
 * can fold detail shadows into it.
 */
function createTilesetShader(
  binding: ShadowBinding,
  viewshed: ViewshedBinding,
  lightPollution: LightPollutionBinding,
  weather: WeatherBinding,
  elevation: ElevationBinding
): CustomShader {
  const dummy = new TextureUniform({ typedArray: new Uint8Array(4), width: 1, height: 1 })
  const shader = new CustomShader({
    lightingModel: LightingModel.UNLIT,
    uniforms: {
      u_daylight: { type: UniformType.FLOAT, value: 1 },
      u_nightTint: { type: UniformType.VEC3, value: new Cartesian3(0.09, 0.11, 0.17) },
      // Slope light preview: (on, clay), and the sunlight's color times its strength.
      u_pePreview: { type: UniformType.VEC2, value: new Cartesian2(0, 0) },
      u_peSunlight: { type: UniformType.VEC3, value: new Cartesian3(0, 0, 0) },
      u_peShadowTint: { type: UniformType.VEC3, value: SHADOW_TINT },
      u_peMask0: { type: UniformType.SAMPLER_2D, value: dummy },
      u_peMask1: { type: UniformType.SAMPLER_2D, value: dummy },
      u_peMask2: { type: UniformType.SAMPLER_2D, value: dummy },
      u_peRect0: { type: UniformType.VEC4, value: binding.rects[0] },
      u_peRect1: { type: UniformType.VEC4, value: binding.rects[1] },
      u_peRect2: { type: UniformType.VEC4, value: binding.rects[2] },
      u_peParams: { type: UniformType.VEC4, value: binding.params },
      u_peEyeToLocal: { type: UniformType.MAT4, value: Matrix4.clone(Matrix4.IDENTITY) },
      u_vsMask0: { type: UniformType.SAMPLER_2D, value: dummy },
      u_vsMask1: { type: UniformType.SAMPLER_2D, value: dummy },
      u_vsMask2: { type: UniformType.SAMPLER_2D, value: dummy },
      u_vsRect0: { type: UniformType.VEC4, value: viewshed.rects[0] },
      u_vsRect1: { type: UniformType.VEC4, value: viewshed.rects[1] },
      u_vsRect2: { type: UniformType.VEC4, value: viewshed.rects[2] },
      u_vsParams: { type: UniformType.VEC4, value: viewshed.params },
      u_vsStyle: { type: UniformType.VEC4, value: viewshed.style },
      u_vsEyeToLocal: { type: UniformType.MAT4, value: Matrix4.clone(Matrix4.IDENTITY) },
      u_lpTexture0: { type: UniformType.SAMPLER_2D, value: dummy },
      u_lpTexture1: { type: UniformType.SAMPLER_2D, value: dummy },
      u_lpRect0: { type: UniformType.VEC4, value: lightPollution.levels[0].rect },
      u_lpRect1: { type: UniformType.VEC4, value: lightPollution.levels[1].rect },
      u_lpParams: { type: UniformType.VEC4, value: lightPollution.params },
      u_wxTexture: { type: UniformType.SAMPLER_2D, value: dummy },
      u_wxRect: { type: UniformType.VEC4, value: weather.rect },
      u_wxParams: { type: UniformType.VEC4, value: weather.params },
      u_elCamera: { type: UniformType.VEC4, value: elevation.camera },
      u_elParams: { type: UniformType.VEC4, value: elevation.params }
    },
    fragmentShaderText: /* glsl */ `
      ${RECEIVER_GLSL}
      ${LIGHT_POLLUTION_RECEIVER_GLSL}
      ${WEATHER_RECEIVER_GLSL}
      ${ELEVATION_RECEIVER_GLSL}
      ${VIEWSHED_RECEIVER_GLSL}
      vec3 pe_F0 = vec3(1.0);
      vec3 pe_F1 = vec3(1.0);
      float pe_terrainVis = 1.0;
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        float vis = pe_terrainVisibility(fsInput.attributes.positionEC);
        vec3 night = u_nightTint * 3.0;
        pe_F0 = mix(night, u_peShadowTint, u_daylight);
        vec3 lit = vec3(1.0);
        // Google's tiles have no normals: the triangle's own, turned toward the camera.
        vec3 p = fsInput.attributes.positionEC;
        vec3 face = cross(dFdx(p), dFdy(p));
        if (u_pePreview.x > 0.5) {
          float size = length(face);
          vec3 n = size > 0.0 ? face / size : normalize(-p);
          if (dot(n, p) > 0.0) n = -n;
          lit = u_peShadowTint + u_peSunlight * max(dot(n, czm_sunDirectionEC), 0.0);
          if (u_pePreview.y > 0.5) material.diffuse = vec3(0.4);
        }
        pe_F1 = mix(night, lit, u_daylight);
        pe_terrainVis = vis;
        material.diffuse *= pe_F0 + (pe_F1 - pe_F0) * vis;
        // Over the shading, so the overlay reads as its legend whatever the light.
        vec4 lp = pe_lightPollution(fsInput.attributes.positionWC);
        material.diffuse = mix(material.diffuse, lp.rgb, lp.a);
        vec4 wx = pe_weather(fsInput.attributes.positionWC);
        material.diffuse = mix(material.diffuse, czm_srgbToLinear(wx.rgb), wx.a);
        vec4 el = pe_elevation(fsInput.attributes.positionEC);
        material.diffuse = mix(material.diffuse, czm_srgbToLinear(el.rgb), el.a);
        vec4 vs = pe_viewshedOverlay(fsInput.attributes.positionEC);
        if (vs.a > 0.0) {
          material.diffuse = mix(material.diffuse, vs.rgb, vs.a);
        }
      }
    `
  })
  // The receiver uniforms read the live bindings. Models copy uniformMap when they build their
  // draw commands, so this must happen before the shader is assigned to the tileset.
  const map = (shader as unknown as { uniformMap: Record<string, () => unknown> }).uniformMap
  const fallback = () => (shader as unknown as { _defaultTexture: unknown })._defaultTexture
  RECEIVER_UNIFORMS.masks.forEach((name, k) => (map[name] = () => binding.masks[k] ?? fallback()))
  RECEIVER_UNIFORMS.rects.forEach((name, k) => (map[name] = () => binding.rects[k]))
  map[RECEIVER_UNIFORMS.params] = () => binding.params
  map[RECEIVER_UNIFORMS.eyeToLocal] = () => binding.eyeToLocal
  VIEWSHED_RECEIVER_UNIFORMS.masks.forEach((name, k) => (map[name] = () => viewshed.masks[k] ?? fallback()))
  VIEWSHED_RECEIVER_UNIFORMS.rects.forEach((name, k) => (map[name] = () => viewshed.rects[k]))
  map[VIEWSHED_RECEIVER_UNIFORMS.params] = () => viewshed.params
  map[VIEWSHED_RECEIVER_UNIFORMS.style] = () => viewshed.style
  map[VIEWSHED_RECEIVER_UNIFORMS.eyeToLocal] = () => viewshed.eyeToLocal
  LIGHT_POLLUTION_UNIFORMS.textures.forEach((name, k) => (map[name] = () => lightPollution.levels[k].texture ?? fallback()))
  LIGHT_POLLUTION_UNIFORMS.rects.forEach((name, k) => (map[name] = () => lightPollution.levels[k].rect))
  map[LIGHT_POLLUTION_UNIFORMS.params] = () => lightPollution.params
  map[WEATHER_UNIFORMS.texture] = () => weather.texture ?? fallback()
  map[WEATHER_UNIFORMS.rect] = () => weather.rect
  map[WEATHER_UNIFORMS.params] = () => weather.params
  map[ELEVATION_UNIFORMS.camera] = () => elevation.camera
  map[ELEVATION_UNIFORMS.params] = () => elevation.params
  // Every tile reads the same values: evaluate them once per frame (vite/cesium.ts).
  for (const [name, read] of Object.entries(map)) (read as { sharedKey?: string }).sharedKey = `tiles:${name}`
  return shader
}

export interface TilesetEvents {
  onError: (check: ApiCheck) => void
  onReady: () => void
  onProgress: (pending: number) => void
}

/** This many failed tiles within the window are an outage; fewer are normal on flaky networks. */
const OUTAGE_FAILURES = 8
const OUTAGE_WINDOW_MS = 30_000

/** What to tell the user when tiles stop loading while the scene is up. */
function classifyTileFailure(status: number): ApiCheck {
  if (status === 429) return { status: 'quota', message: 'The 3D Tiles server is limiting requests. Wait a while, then retry.' }
  if (status) return { status: 'forbidden', message: 'The 3D Tiles server refused a request; the session may have expired. Retry starts a new one.' }
  return navigator.onLine
    ? { status: 'error', message: 'Several tiles failed to load. Check your connection, then retry.' }
    : { status: 'offline', message: 'You appear to be offline. What has already loaded stays on screen.' }
}

/**
 * Memory for tiles that aren't in view, so that turning back or returning needs no loading. One
 * Ultra view takes 0.7–1 GB. Computers with 16 GB and more keep about three of them; not more,
 * because it is graphics memory (the app needs 1 GB besides) and some cards have only 4 GB.
 */
const GB = 1024 ** 3
export function tileCacheBytes(deviceMemoryGb: number | undefined): number {
  return deviceMemoryGb !== undefined && deviceMemoryGb >= 16 ? 2.5 * GB : 1.5 * GB
}

/** Our additions to Cesium's tileset (vite/cesium.ts). */
interface TilesetHooks {
  contentGate?: ContentGate['acquire']
  distanceLodDensity?: (camera: Camera) => number | undefined
  /** The detail at rest, for preloading a flight's destination. */
  restingScreenSpaceError?: number
  /** Whether a tile is replaced by its children only once those outside the view are loaded too. */
  waitForOffScreenTiles?: boolean
  /** Load and draw nothing finer where a ridge hides the ground (FastTiles). */
  coarseWhereHidden?: boolean
}

/** Cesium ion asset ID for Google Photorealistic 3D Tiles. */
const GOOGLE_3D_TILES_ION_ASSET = 2275207

/**
 * Google Photorealistic 3D Tiles, streamed via Cesium ion. The mesh is both what you see
 * and the shadow caster: its geometry already contains Google's elevation.
 */
export class TilesetManager {
  tileset: Cesium3DTileset | null = null
  private generation = 0
  /** When recent tiles failed, and which problems were already reported since the last load. */
  private failedAt: number[] = []
  private readonly reported = new Set<ApiCheck['status']>()
  private visible = true
  private sse = 16
  private moving = false
  private shadows = true
  private readonly shader: CustomShader
  private readonly gate: ContentGate
  /** Whether the motion that is going on is, or began as, a flight. */
  private flown = false
  private readonly motion = new MotionLod()
  private frameStart = 0

  constructor(
    private readonly scene: Scene,
    private readonly events: TilesetEvents,
    binding: ShadowBinding,
    viewshedBinding: ViewshedBinding,
    lightPollutionBinding: LightPollutionBinding,
    weatherBinding: WeatherBinding,
    elevationBinding: ElevationBinding
  ) {
    this.shader = createTilesetShader(binding, viewshedBinding, lightPollutionBinding, weatherBinding, elevationBinding)
    this.gate = new ContentGate(scene)
    installFastTiles()
    installTileRequests(scene)
    scene.casterVisible = casterVisible
    scene.preUpdate.addEventListener(() => {
      this.frameStart = performance.now()
      this.updateWaiting()
    })
    scene.postRender.addEventListener(() => {
      if (this.moving && this.tileset && this.motion.frame(performance.now() - this.frameStart)) this.applyDetail()
    })
  }

  /** Starts a new Cesium ion session. The tileset already on screen stays until the new one is ready. */
  async load(token: string | null): Promise<void> {
    if (!token) return this.unload()
    return this.loadFrom(() => IonResource.fromAssetId(GOOGLE_3D_TILES_ION_ASSET, { accessToken: token }))
  }

  /** Loads tiles from any source; test builds give it made-up ones (testWorld.ts). */
  async loadFrom(source: () => Promise<Resource>): Promise<void> {
    const generation = ++this.generation
    try {
      const resource = await source()
      if (generation !== this.generation) return
      const tileset = await Cesium3DTileset.fromUrl(resource, {
        // Google requires its attributions to be visible on screen, not in a lightbox.
        showCreditsOnScreen: true,
        cacheBytes: tileCacheBytes((navigator as { deviceMemory?: number }).deviceMemory),
        maximumCacheOverflowBytes: GB,
        maximumScreenSpaceError: this.moving ? this.sse * this.motion.detail.sse : this.sse,
        enableCollision: true,
        // Keep CPU copies of tile geometry for picking (collision, surface heights, ray
        // casts). Without them every pick reads buffers back from the GPU and stalls the
        // frame; vite/cesium.ts makes Cesium honor this on WebGL 2.
        enablePick: true,
        shadows: this.shadows ? ShadowMode.ENABLED : ShadowMode.DISABLED,
        dynamicScreenSpaceError: true,
        foveatedScreenSpaceError: true,
        preloadFlightDestinations: true
      })
      if (generation !== this.generation) {
        tileset.destroy()
        return
      }
      tileset.show = this.visible
      tileset.customShader = this.shader
      const hooks = tileset as unknown as TilesetHooks
      hooks.contentGate = this.gate.acquire
      hooks.coarseWhereHidden = true
      // At rest: undefined, which leaves Cesium's own value.
      hooks.distanceLodDensity = (camera) =>
        this.moving
          ? distanceLodDensity(this.motion.detail.density, camera.positionWC, camera.directionWC, camera.positionCartographic.height)
          : undefined
      tileset.loadProgress.addEventListener((pending: number, processing: number) => {
        this.events.onProgress(pending + processing)
      })
      tileset.tileFailed.addEventListener((err: { message?: string }) => {
        if (generation === this.generation) this.onTileFailed(err.message ?? '')
      })
      this.removeTileset()
      this.failedAt = []
      this.reported.clear()
      this.scene.primitives.add(tileset)
      this.tileset = tileset
      this.applyDetail()
      this.events.onReady()
    } catch (error) {
      if (generation !== this.generation) return
      this.events.onError(classifyIonError(httpStatusOf(error), responseTextOf(error), navigator.onLine))
    }
  }

  /** Reports an outage once per problem; the scene stays, with holes where tiles are missing. */
  private onTileFailed(message: string): void {
    const now = performance.now()
    this.failedAt = this.failedAt.filter((t) => now - t < OUTAGE_WINDOW_MS)
    this.failedAt.push(now)
    const status = Number(/\b(?:401|403|429)\b/.exec(message)?.[0] ?? 0)
    if (!status && this.failedAt.length < OUTAGE_FAILURES) return
    const check = classifyTileFailure(status)
    if (this.reported.has(check.status)) return
    this.reported.add(check.status)
    this.events.onError(check)
  }

  /** Removes the tileset and drops a load still under way. */
  unload(): void {
    this.generation++
    this.removeTileset()
  }

  private removeTileset(): void {
    if (this.tileset) {
      this.scene.primitives.remove(this.tileset)
      this.tileset = null
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    if (this.tileset) this.tileset.show = visible
  }

  setScreenSpaceError(sse: number): void {
    this.sse = sse
    this.applyDetail()
  }

  /**
   * While the camera moves, settle for somewhat coarser tiles (their parents, which are
   * already loaded), the farther away the more: fewer tiles to traverse, draw and cast shadows
   * from each frame. MotionLod picks how much coarser. Full detail is back as soon as the
   * camera stops.
   */
  setMoving(moving: boolean): void {
    if (moving === this.moving) return
    this.moving = moving
    if (moving) this.motion.start()
    this.applyDetail()
    this.gate.setMoving(moving)
  }

  /**
   * In motion, tiles just outside the view may come into it in the next frame, and the picture
   * would turn coarse at the edge without them. A flight closes in on its destination instead, and
   * would arrive with a coarse picture that waits for them (the motion ends a little later).
   */
  private updateWaiting(): void {
    this.flown = this.moving && (this.flown || this.scene.camera._currentFlight !== undefined)
    if (this.tileset) (this.tileset as TilesetHooks).waitForOffScreenTiles = this.moving && !this.flown
  }

  private applyDetail(): void {
    if (!this.tileset) return
    this.tileset.maximumScreenSpaceError = this.moving ? this.sse * this.motion.detail.sse : this.sse
    ;(this.tileset as TilesetHooks).restingScreenSpaceError = this.sse
    this.updateWaiting()
  }

  setShadows(enabled: boolean): void {
    this.shadows = enabled
    if (this.tileset) this.tileset.shadows = enabled ? ShadowMode.ENABLED : ShadowMode.DISABLED
  }

  /** Slope light preview (null: off), on the photo or on plain clay. */
  setLightPreview(light: PreviewLight | null, clay: boolean): void {
    this.shader.setUniform('u_pePreview', new Cartesian2(light ? 1 : 0, clay ? 1 : 0))
    if (light) this.shader.setUniform('u_peSunlight', Cartesian3.fromArray(light.sun))
  }

  /** 1 = full daylight, 0 = night. */
  setDaylight(factor: number): void {
    this.shader.setUniform('u_daylight', factor)
  }
}
