import { Material, Matrix4, type Scene } from 'cesium'
import { ELEVATION_RECEIVER_GLSL, ELEVATION_UNIFORMS, type ElevationBinding } from './ElevationLayer'
import { RECEIVER_GLSL } from './shadows/shaders'
import { RECEIVER_UNIFORMS, type TerrainShadows } from './TerrainShadows'
import { VIEWSHED_RECEIVER_GLSL } from './viewshed/shaders'
import { VIEWSHED_RECEIVER_UNIFORMS, type ViewshedTool } from './ViewshedTool'
import { WEATHER_RECEIVER_GLSL, WEATHER_UNIFORMS, type WeatherBinding } from './WeatherLayer'

/**
 * The terrain globe's overlays, for when it stands in for the 3D Tiles (none loaded, or
 * unavailable): heightmap terrain shadows, the weather, elevation and the viewshed, the same layers
 * the 3D Tiles get from their custom shader. The result alpha-blends over the draped imagery.
 */
export const GLOBE_SHADER = /* glsl */ `
${RECEIVER_GLSL}
${VIEWSHED_RECEIVER_GLSL}
${WEATHER_RECEIVER_GLSL}
${ELEVATION_RECEIVER_GLSL}
void pe_over(inout vec3 color, inout float alpha, vec3 src, float srcAlpha) {
  float outAlpha = srcAlpha + alpha * (1.0 - srcAlpha);
  if (outAlpha > 0.0) {
    color = (src * srcAlpha + color * alpha * (1.0 - srcAlpha)) / outAlpha;
  }
  alpha = outAlpha;
}

czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec3 color = vec3(0.65);
  float alpha = clay;

  if (shadowOpacity > 0.0) {
    float vis = pe_terrainVisibility(-materialInput.positionToEyeEC);
    // Faces turned away from the sun are already dark from globe lighting.
    float facing = smoothstep(0.0, 0.12, dot(normalize(materialInput.normalEC), normalize(czm_lightDirectionEC)));
    pe_over(color, alpha, vec3(0.02, 0.03, 0.08), (1.0 - vis) * facing * shadowOpacity);
  }

  vec4 wx = pe_weather((czm_inverseView * vec4(-materialInput.positionToEyeEC, 1.0)).xyz);
  if (wx.a > 0.0) {
    pe_over(color, alpha, wx.rgb, wx.a);
  }

  vec4 el = pe_elevation(-materialInput.positionToEyeEC);
  if (el.a > 0.0) {
    pe_over(color, alpha, el.rgb, el.a);
  }

  vec4 vs = pe_viewshedOverlay(-materialInput.positionToEyeEC);
  if (vs.a > 0.0) {
    pe_over(color, alpha, vs.rgb, vs.a);
  }

  material.diffuse = color;
  material.alpha = alpha;
  return material;
}
`

/**
 * The weather and elevation alone, for terrain without surface normals, such as the smooth globe
 * there is without a Cesium ion token. Cesium leaves out a material whose source names normals there.
 */
export const GLOBE_BARE_SHADER = /* glsl */ `
${WEATHER_RECEIVER_GLSL}
${ELEVATION_RECEIVER_GLSL}
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec4 wx = pe_weather((czm_inverseView * vec4(-materialInput.positionToEyeEC, 1.0)).xyz);
  // One overlay shows at a time.
  vec4 el = pe_elevation(-materialInput.positionToEyeEC);
  material.diffuse = el.a > 0.0 ? el.rgb : wx.rgb;
  material.alpha = max(el.a, wx.a);
  return material;
}
`

/** How dark terrain shadows are on the globe (0–1 black overlay). */
const SHADOW_OPACITY = 0.55

/** Initial values for the receiver uniforms; TerrainShadows keeps them current. */
function receiverUniforms(shadows: TerrainShadows): Record<string, unknown> {
  const b = shadows.binding
  const placeholder = document.createElement('canvas')
  placeholder.width = 1
  placeholder.height = 1
  const out: Record<string, unknown> = {
    // A plain array declares a mat4 (a Matrix4 instance isn't recognized as one).
    [RECEIVER_UNIFORMS.eyeToLocal]: Matrix4.toArray(Matrix4.IDENTITY),
    [RECEIVER_UNIFORMS.params]: b.params
  }
  RECEIVER_UNIFORMS.masks.forEach((name) => (out[name] = placeholder))
  RECEIVER_UNIFORMS.rects.forEach((name, k) => (out[name] = b.rects[k]))
  return out
}

/** Initial values for the viewshed receiver uniforms; ViewshedTool keeps them current. */
function viewshedReceiverUniforms(viewshed: ViewshedTool): Record<string, unknown> {
  const b = viewshed.binding
  const placeholder = document.createElement('canvas')
  placeholder.width = 1
  placeholder.height = 1
  const out: Record<string, unknown> = {
    [VIEWSHED_RECEIVER_UNIFORMS.eyeToLocal]: Matrix4.toArray(Matrix4.IDENTITY),
    [VIEWSHED_RECEIVER_UNIFORMS.params]: b.params,
    [VIEWSHED_RECEIVER_UNIFORMS.style]: b.style
  }
  VIEWSHED_RECEIVER_UNIFORMS.masks.forEach((name) => (out[name] = placeholder))
  VIEWSHED_RECEIVER_UNIFORMS.rects.forEach((name, k) => (out[name] = b.rects[k]))
  return out
}

/** Initial values for the weather and elevation uniforms; `syncOverlays` puts in the live ones. */
function overlayUniforms(weather: WeatherBinding, elevation: ElevationBinding): Record<string, unknown> {
  const placeholder = document.createElement('canvas')
  placeholder.width = 1
  placeholder.height = 1
  return {
    [WEATHER_UNIFORMS.texture]: placeholder,
    [WEATHER_UNIFORMS.rect]: weather.rect,
    [WEATHER_UNIFORMS.params]: weather.params,
    [ELEVATION_UNIFORMS.camera]: elevation.camera,
    [ELEVATION_UNIFORMS.params]: elevation.params
  }
}

export class GlobeMaterial {
  private material: Material | null = null
  private bareMaterial: Material | null = null

  constructor(
    private readonly scene: Scene,
    private readonly shadows: TerrainShadows,
    private readonly viewshed: ViewshedTool,
    private readonly weather: WeatherBinding,
    private readonly elevation: ElevationBinding
  ) {}

  private ensureMaterial(): Material {
    if (this.material) return this.material
    this.material = new Material({
      translucent: false,
      fabric: {
        type: 'PhotoEarthGlobe',
        uniforms: {
          shadowOpacity: 0,
          clay: 0,
          ...receiverUniforms(this.shadows),
          ...viewshedReceiverUniforms(this.viewshed),
          ...overlayUniforms(this.weather, this.elevation)
        },
        source: GLOBE_SHADER
      }
    })
    this.shadows.bindMaterial(this.material)
    this.viewshed.bindMaterial(this.material)
    return this.material
  }

  /**
   * `globeShown`: the globe is the 3D view right now. `terrainShadows` / `viewshedActive`: those
   * layers have something to draw. `clay`: plain gray instead of
   * the map, for the slope light preview. Without any, the globe goes without a material.
   */
  apply(globeShown: boolean, terrainShadows: boolean, viewshedActive: boolean, clay: boolean): void {
    const globe = this.scene.globe
    const overlaid = this.weather.params.x > 0 || this.elevation.params.x > 0
    if (!globeShown || (!terrainShadows && !viewshedActive && !clay && !overlaid)) {
      if (globe.material) globe.material = undefined as unknown as Material
      this.scene.requestRender()
      return
    }
    let m: Material
    if (this.scene.terrainProvider.hasVertexNormals) {
      m = this.ensureMaterial()
      ;(m.uniforms as Record<string, unknown>).shadowOpacity = terrainShadows ? SHADOW_OPACITY : 0
      ;(m.uniforms as Record<string, unknown>).clay = clay ? 1 : 0
    } else {
      m = this.bareMaterial ??= new Material({
        translucent: false,
        fabric: { type: 'PhotoEarthGlobeBare', uniforms: overlayUniforms(this.weather, this.elevation), source: GLOBE_BARE_SHADER }
      })
    }
    this.syncOverlays(m)
    if (globe.material !== m) globe.material = m
    this.scene.requestRender()
  }

  /** A material starts with copies of its values; this hands it the live ones. */
  private syncOverlays(m: Material): void {
    const u = m.uniforms as Record<string, unknown>
    if (this.weather.texture) u[WEATHER_UNIFORMS.texture] = this.weather.texture
    u[WEATHER_UNIFORMS.rect] = this.weather.rect
    u[WEATHER_UNIFORMS.params] = this.weather.params
    u[ELEVATION_UNIFORMS.camera] = this.elevation.camera
    u[ELEVATION_UNIFORMS.params] = this.elevation.params
  }
}
