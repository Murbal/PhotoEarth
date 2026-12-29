import {
  Cartesian2,
  Cartesian3,
  Cesium3DTileset,
  CustomShader,
  IonResource,
  LightingModel,
  Matrix4,
  ShadowMode,
  TextureUniform,
  UniformType,
  type Scene
} from 'cesium'
import { classifyIonError } from '@shared/apiErrors'
import type { ApiCheck } from '@shared/types'
import { SKY_LIGHT, type PreviewLight } from '../lib/lightPreview'
import { RECEIVER_GLSL } from './shadows/shaders'
import type { ShadowBinding } from './shadows/ShadowCompute'
import { ContentGate } from './ContentGate'
import { HIKING_TRAILS_RECEIVER_GLSL, HIKING_TRAILS_UNIFORMS, type HikingTrailsBinding } from './HikingTrails'
import { LIGHT_POLLUTION_RECEIVER_GLSL, LIGHT_POLLUTION_UNIFORMS, type LightPollutionBinding } from './LightPollution'
import { RECEIVER_UNIFORMS } from './TerrainShadows'
import { VIEWSHED_RECEIVER_GLSL } from './viewshed/shaders'
import type { ViewshedBinding } from './viewshed/ViewshedCompute'
import { VIEWSHED_RECEIVER_UNIFORMS } from './ViewshedTool'
import { httpStatusOf, responseTextOf } from './util'

/** Shadowed surfaces keep this much of their color: a cool skylight tint. */
export const SHADOW_TINT = Cartesian3.fromArray(SKY_LIGHT)

/**
 * The tileset's shader. Google's tiles are unlit (lighting is baked into the photos), so
 * this applies the simulated sun itself: heightmap terrain shadows (RECEIVER_GLSL) and
 * night/twilight dimming, plus the light pollution overlay (LIGHT_POLLUTION_RECEIVER_GLSL)
 * and the viewshed visibility overlay (VIEWSHED_RECEIVER_GLSL) on top, then the hiking trails
 * (HIKING_TRAILS_RECEIVER_GLSL). It publishes the
 * factor it applied (pe_F0 + (pe_F1 − pe_F0)·vis) so the patched shadow-map receive shader
 * can fold detail shadows into it.
 */
function createTilesetShader(binding: ShadowBinding, viewshed: ViewshedBinding, lightPollution: LightPollutionBinding, trails: HikingTrailsBinding): CustomShader {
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
      u_peExaggeration: { type: UniformType.VEC2, value: binding.exaggeration },
      u_vsMask0: { type: UniformType.SAMPLER_2D, value: dummy },
      u_vsMask1: { type: UniformType.SAMPLER_2D, value: dummy },
      u_vsMask2: { type: UniformType.SAMPLER_2D, value: dummy },
      u_vsRect0: { type: UniformType.VEC4, value: viewshed.rects[0] },
      u_vsRect1: { type: UniformType.VEC4, value: viewshed.rects[1] },
      u_vsRect2: { type: UniformType.VEC4, value: viewshed.rects[2] },
      u_vsParams: { type: UniformType.VEC4, value: viewshed.params },
      u_vsStyle: { type: UniformType.VEC4, value: viewshed.style },
      u_vsEyeToLocal: { type: UniformType.MAT4, value: Matrix4.clone(Matrix4.IDENTITY) },
      u_vsExaggeration: { type: UniformType.VEC2, value: viewshed.exaggeration },
      u_lpTexture0: { type: UniformType.SAMPLER_2D, value: dummy },
      u_lpTexture1: { type: UniformType.SAMPLER_2D, value: dummy },
      u_lpRect0: { type: UniformType.VEC4, value: lightPollution.levels[0].rect },
      u_lpRect1: { type: UniformType.VEC4, value: lightPollution.levels[1].rect },
      u_lpParams: { type: UniformType.VEC4, value: lightPollution.params },
      ...Object.fromEntries(HIKING_TRAILS_UNIFORMS.textures.map((name) => [name, { type: UniformType.SAMPLER_2D, value: dummy }])),
      ...Object.fromEntries(HIKING_TRAILS_UNIFORMS.transforms.map((name, k) => [name, { type: UniformType.VEC4, value: trails.transforms[k] }])),
      [HIKING_TRAILS_UNIFORMS.anchor]: { type: UniformType.VEC4, value: trails.anchor },
      [HIKING_TRAILS_UNIFORMS.eyeToLocal]: { type: UniformType.MAT4, value: Matrix4.clone(Matrix4.IDENTITY) },
      [HIKING_TRAILS_UNIFORMS.params]: { type: UniformType.VEC4, value: trails.params }
    },
    fragmentShaderText: /* glsl */ `
      ${RECEIVER_GLSL}
      ${LIGHT_POLLUTION_RECEIVER_GLSL}
      ${VIEWSHED_RECEIVER_GLSL}
      ${HIKING_TRAILS_RECEIVER_GLSL}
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
        vec4 vs = pe_viewshedOverlay(fsInput.attributes.positionEC);
        if (vs.a > 0.0) {
          material.diffuse = mix(material.diffuse, vs.rgb, vs.a);
        }
        // On top and unshaded, so the trails can be followed at night and over other overlays.
        vec4 ht = pe_hikingTrails(fsInput.attributes.positionEC);
        material.diffuse = mix(material.diffuse, ht.rgb, ht.a);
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
  map[RECEIVER_UNIFORMS.exaggeration] = () => binding.exaggeration
  VIEWSHED_RECEIVER_UNIFORMS.masks.forEach((name, k) => (map[name] = () => viewshed.masks[k] ?? fallback()))
  VIEWSHED_RECEIVER_UNIFORMS.rects.forEach((name, k) => (map[name] = () => viewshed.rects[k]))
  map[VIEWSHED_RECEIVER_UNIFORMS.params] = () => viewshed.params
  map[VIEWSHED_RECEIVER_UNIFORMS.style] = () => viewshed.style
  map[VIEWSHED_RECEIVER_UNIFORMS.eyeToLocal] = () => viewshed.eyeToLocal
  map[VIEWSHED_RECEIVER_UNIFORMS.exaggeration] = () => viewshed.exaggeration
  LIGHT_POLLUTION_UNIFORMS.textures.forEach((name, k) => (map[name] = () => lightPollution.levels[k].texture ?? fallback()))
  LIGHT_POLLUTION_UNIFORMS.rects.forEach((name, k) => (map[name] = () => lightPollution.levels[k].rect))
  map[LIGHT_POLLUTION_UNIFORMS.params] = () => lightPollution.params
  HIKING_TRAILS_UNIFORMS.textures.forEach((name, k) => (map[name] = () => trails.levels[k].texture ?? fallback()))
  HIKING_TRAILS_UNIFORMS.transforms.forEach((name, k) => (map[name] = () => trails.transforms[k]))
  map[HIKING_TRAILS_UNIFORMS.anchor] = () => trails.anchor
  map[HIKING_TRAILS_UNIFORMS.eyeToLocal] = () => trails.eyeToLocal
  map[HIKING_TRAILS_UNIFORMS.params] = () => trails.params
  return shader
}

export interface TilesetEvents {
  onError: (check: ApiCheck) => void
  onReady: () => void
  onProgress: (pending: number) => void
}

/** Cesium ion asset ID for Google Photorealistic 3D Tiles. */
const GOOGLE_3D_TILES_ION_ASSET = 2275207

/**
 * Google Photorealistic 3D Tiles, streamed via Cesium ion. The mesh is both what you see
 * and the shadow caster: its geometry already contains Google's elevation.
 */
/** Screen-space error multiplier while the camera moves (see setMoving). */
const MOVING_SSE_FACTOR = 1.5

export class TilesetManager {
  tileset: Cesium3DTileset | null = null
  private generation = 0
  private failures = 0
  private visible = true
  private sse = 16
  private moving = false
  private shadows = true
  private readonly shader: CustomShader
  private readonly gate: ContentGate

  constructor(
    private readonly scene: Scene,
    private readonly events: TilesetEvents,
    binding: ShadowBinding,
    viewshedBinding: ViewshedBinding,
    lightPollutionBinding: LightPollutionBinding,
    hikingTrailsBinding: HikingTrailsBinding
  ) {
    this.shader = createTilesetShader(binding, viewshedBinding, lightPollutionBinding, hikingTrailsBinding)
    this.gate = new ContentGate(scene)
  }

  async load(token: string | null): Promise<void> {
    const generation = ++this.generation
    this.unload()
    if (!token) return
    this.failures = 0
    try {
      const resource = await IonResource.fromAssetId(GOOGLE_3D_TILES_ION_ASSET, { accessToken: token })
      if (generation !== this.generation) return
      const tileset = await Cesium3DTileset.fromUrl(resource, {
        // Google requires its attributions to be visible on screen, not in a lightbox.
        showCreditsOnScreen: true,
        cacheBytes: 1536 * 1024 * 1024,
        maximumCacheOverflowBytes: 1024 * 1024 * 1024,
        maximumScreenSpaceError: this.moving ? this.sse * MOVING_SSE_FACTOR : this.sse,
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
      ;(tileset as unknown as { contentGate?: () => Promise<void> }).contentGate = this.gate.acquire
      tileset.loadProgress.addEventListener((pending: number, processing: number) => {
        this.events.onProgress(pending + processing)
      })
      tileset.tileFailed.addEventListener((err: { message?: string }) => this.onTileFailed(err))
      this.scene.primitives.add(tileset)
      this.tileset = tileset
      this.events.onReady()
    } catch (error) {
      if (generation !== this.generation) return
      this.events.onError(classifyIonError(httpStatusOf(error), responseTextOf(error), navigator.onLine))
    }
  }

  private onTileFailed(err: { message?: string }): void {
    this.failures++
    const message = err.message ?? ''
    // Individual tile failures are normal on flaky networks; report persistent ones.
    if (this.failures === 8 || /401|403|429/.test(message)) {
      const status = /429/.test(message) ? 429 : /401/.test(message) ? 401 : /403/.test(message) ? 403 : 0
      this.events.onError(classifyIonError(status || undefined, message, navigator.onLine))
    }
  }

  unload(): void {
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
    this.applyScreenSpaceError()
  }

  /**
   * While the camera moves, settle for somewhat coarser tiles (their parents, which are
   * already loaded): fewer tiles to traverse, draw and cast shadows from each frame. Full
   * detail is back as soon as the camera stops.
   */
  setMoving(moving: boolean): void {
    if (moving === this.moving) return
    this.moving = moving
    this.applyScreenSpaceError()
    this.gate.setMoving(moving)
  }

  private applyScreenSpaceError(): void {
    if (this.tileset) this.tileset.maximumScreenSpaceError = this.moving ? this.sse * MOVING_SSE_FACTOR : this.sse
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
