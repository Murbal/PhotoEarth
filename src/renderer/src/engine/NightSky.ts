import {
  BlendingState,
  Buffer,
  BufferUsage,
  Cartesian3,
  ComponentDatatype,
  ContextLimits,
  Credit,
  DrawCommand,
  Matrix3,
  Pass,
  PrimitiveType,
  RenderState,
  Sampler,
  SceneMode,
  ShaderProgram,
  ShaderSource,
  Texture,
  TextureMagnificationFilter,
  TextureMinificationFilter,
  TextureWrap,
  VertexArray,
  type CesiumContext,
  type CesiumFrameState,
  type Scene
} from 'cesium'
import type { NightSkySettings } from '@shared/types'
import milkyWayUrl from '../assets/milkyway-gal-8k.jpg'
import { moonEarthFixed } from '../lib/moon'
import {
  bvToRgb,
  directionToEcefPoint,
  eqjToFixedMatrix,
  fixedToGalacticMatrix,
  nakedEyePlanets,
  nightSkyVisibility,
  raDecToEqj,
  type Mat3RowMajor
} from '../lib/nightSky'
import {
  BRIGHT_STARS,
  CONSTELLATIONS,
  DEEP_SKY_OBJECTS,
  getConstellationSegments,
  getStarCatalog
} from '../lib/starCatalog'
import {
  LABELS_FS,
  LABELS_VS,
  LINES_FS,
  LINES_VS,
  MILKY_WAY_FS,
  MILKY_WAY_VS,
  STARS_FS,
  STARS_VS
} from './nightSkyShaders'

const DEG = Math.PI / 180
const MAX_VISIBLE_LABELS = 96
const PLANET_COUNT = 5
const RETICLE_STEPS = 32
const MOON_RING_RADIUS_DEG = 0.5
const MOON_RING_RADIUS_RAD = MOON_RING_RADIUS_DEG * DEG
const LABEL_FONT_FAMILY = "'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, Inter, Roboto, sans-serif"

interface AtlasEntry {
  readonly id: string
  readonly text: string
  readonly priority: number
  readonly minFovDeg: number
  /** J2000 unit direction (mutated in-place for live planets). */
  dirEqj: [number, number, number]
  /** Vertical CSS-pixel offset from the projected point (positive = above). */
  readonly offsetY: number
  /** Label box in CSS pixels. */
  readonly width: number
  readonly height: number
  /** UV rect in the texture atlas (WebGL flipY=true: v0 is bottom, v1 is top). */
  readonly u0: number
  readonly v0: number
  readonly u1: number
  readonly v1: number
  readonly alpha: number
  readonly isPlanet?: boolean
  readonly isMoon?: boolean
}

interface LabelSpec {
  id: string
  text: string
  priority: number
  minFovDeg: number
  dirEqj: [number, number, number]
  offsetY: number
  font: string
  color: string
  alpha: number
  isPlanet?: boolean
  isMoon?: boolean
}

interface CompositeCommand {
  derivedCommands: Record<string, unknown>
  shaderProgram: ShaderProgram | undefined
  execute(context: CesiumContext, passState?: unknown): void
}

/**
 * Astronomically accurate 3D night sky renderer for Cesium:
 *
 * 1. Replaces `scene.skyBox` (drawn in Pass.ENVIRONMENT before SkyAtmosphere, Sun, Moon and
 *    all terrain/3D tiles) with:
 *    - The 8K NASA SVS / Gaia DR2 Galactic Milky Way sky dome in true IAU Galactic coordinates,
 *    - 5,044 Hipparcos/XHIP vector stars + 5 live naked-eye planets with Planckian B-V colors.
 * 2. Registers a companion environment overlay command (drawn after SkyAtmosphere & Moon, still
 *    before terrain, globe and 3D tiles so mountains, ridges and buildings occlude it pixel-for-
 *    pixel with zero CPU raycasting) with:
 *    - Geodesic IAU constellation stick-figures,
 *    - Galactic Core (Sagittarius A*) reticle,
 *    - Crisp, screen-decluttered GPU sky labels (Galactic Core, Orion, M42, M31, Pleiades,
 *      constellations, bright stars and live planets).
 */
export class NightSky {
  private readonly scene: Scene
  private readonly credit = new Credit('Star map: NASA SVS / ESA Gaia DR2 · Catalog: XHIP / IAU (d3-celestial)')
  private settings: NightSkySettings = { enabled: true, constellations: true, labels: true, moonLabel: true, brightness: 1.25 }
  private sunAltitude = 45
  private flatLighting = false
  private utcMs = Date.now()
  private planetsUtcMs = Number.NaN
  private moonUtcMs = Number.NaN
  private moonWc: [number, number, number] = [384_400_000, 0, 0]
  private moonDirWc: [number, number, number] = [1, 0, 0]
  private moonRingDir: [number, number, number] = [0, 0, 0]

  private eqjToFixedRow: Mat3RowMajor = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  private readonly eqjToFixed = Matrix3.clone(Matrix3.IDENTITY)
  private readonly fixedToGal = Matrix3.clone(Matrix3.IDENTITY)
  private readonly cameraUp = new Cartesian3(0, 0, 1)

  private mwAlpha = 0
  private starsAlpha = 0
  private guidesAlpha = 0
  private darkGuidesAlpha = 0

  // Background skybox resources (Milky Way + Stars + Planets)
  private mwImage: HTMLImageElement | null = null
  private mwImageReady = false
  private mwTexture: Texture | null = null
  private mwCommand: DrawCommand | null = null
  private starsCommand: DrawCommand | null = null
  private planetsBuffer: Buffer | null = null
  private planetsCommand: DrawCommand | null = null
  private planetsData = new Float32Array(PLANET_COUNT * 7)
  private planetsDirty = true

  // Overlay resources (Constellation lines + Core & Moon reticles + GPU sky labels)
  private linesCommand: DrawCommand | null = null
  private coreGuideCommand: DrawCommand | null = null
  private moonGuideBuffer: Buffer | null = null
  private moonGuideData = new Float32Array(RETICLE_STEPS * 2 * 7)
  private moonGuideCommand: DrawCommand | null = null
  private labelAtlas: Texture | null = null
  private labelEntries: AtlasEntry[] = []
  private readonly planetEntries = new Map<string, AtlasEntry>()
  private labelBuffer: Buffer | null = null
  private labelData = new Float32Array(MAX_VISIBLE_LABELS * 6 * 5)
  private labelsCommand: DrawCommand | null = null

  private initialized = false
  private overlayQueued = false
  private destroyed = false

  private readonly skyBoxAdapter: {
    show: boolean
    update: (frameState: CesiumFrameState) => CompositeCommand | undefined
    isDestroyed: () => boolean
    destroy: () => undefined
  }
  private readonly skyBoxComposite: CompositeCommand
  private readonly overlayComposite: CompositeCommand

  constructor(scene: Scene) {
    this.scene = scene

    this.skyBoxComposite = {
      derivedCommands: {},
      shaderProgram: undefined,
      execute: (context, passState) => this.executeBackground(context, passState)
    }

    this.overlayComposite = {
      derivedCommands: {},
      shaderProgram: undefined,
      execute: (context, passState) => this.executeOverlay(context, passState)
    }

    this.skyBoxAdapter = {
      show: true,
      update: (frameState) => this.updateForFrame(frameState),
      isDestroyed: () => this.destroyed,
      destroy: () => undefined
    }

    // Replace Cesium's default blurry skybox with our astronomical renderer.
    const previous = scene.skyBox
    ;(scene as unknown as { skyBox: unknown }).skyBox = this.skyBoxAdapter
    if (previous && !previous.isDestroyed()) previous.destroy()

    this.loadMilkyWayImage()
  }

  configure(settings: NightSkySettings): void {
    this.settings = { ...settings }
    this.refreshVisibility()
    this.scene.requestRender()
  }

  /** Updates the celestial frame, planets and twilight fade for the simulated instant. */
  setState(utcMs: number, sunAltitudeDeg: number, flatLighting: boolean): void {
    this.utcMs = utcMs
    this.sunAltitude = sunAltitudeDeg
    this.flatLighting = flatLighting

    this.eqjToFixedRow = eqjToFixedMatrix(utcMs)
    Matrix3.fromRowMajorArray(this.eqjToFixedRow, this.eqjToFixed)
    Matrix3.fromRowMajorArray(fixedToGalacticMatrix(utcMs), this.fixedToGal)

    // Planets move < 1 arcminute over 10 minutes; update whenever time shifts by ≥ 5 min.
    if (!Number.isFinite(this.planetsUtcMs) || Math.abs(utcMs - this.planetsUtcMs) >= 300_000) {
      this.planetsUtcMs = utcMs
      this.updatePlanets(utcMs)
    }

    // Moon moves ~0.5°/h; keep its ECEF position exact for every simulated instant.
    if (utcMs !== this.moonUtcMs) {
      this.moonUtcMs = utcMs
      this.moonWc = moonEarthFixed(utcMs)
    }

    this.refreshVisibility()
    this.scene.requestRender()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.overlayComposite.shaderProgram = undefined
    this.skyBoxComposite.shaderProgram = undefined
    if (this.mwImage) {
      this.mwImage.onload = null
      this.mwImage.onerror = null
      this.mwImage = null
    }
    this.mwTexture?.destroy()
    this.labelAtlas?.destroy()
    this.destroyCommand(this.mwCommand, false)
    this.destroyCommand(this.starsCommand, true)
    this.destroyCommand(this.planetsCommand, true)
    this.destroyCommand(this.linesCommand, true)
    this.destroyCommand(this.coreGuideCommand, true)
    this.destroyCommand(this.moonGuideCommand, true)
    this.destroyCommand(this.labelsCommand, true)
    this.mwTexture = null
    this.labelAtlas = null
    this.mwCommand = null
    this.starsCommand = null
    this.planetsCommand = null
    this.planetsBuffer = null
    this.linesCommand = null
    this.coreGuideCommand = null
    this.moonGuideCommand = null
    this.moonGuideBuffer = null
    this.labelsCommand = null
    this.labelBuffer = null
  }

  private destroyCommand(cmd: DrawCommand | null, destroyVertexArray: boolean): void {
    if (!cmd) return
    if (destroyVertexArray) {
      const va = (cmd as unknown as { vertexArray?: VertexArray }).vertexArray
      if (va && !va.isDestroyed()) va.destroy()
    }
    if (cmd.shaderProgram && !cmd.shaderProgram.isDestroyed()) cmd.shaderProgram.destroy()
  }

  private refreshVisibility(): void {
    const vis = nightSkyVisibility(this.sunAltitude, this.flatLighting)
    this.darkGuidesAlpha = vis.guides
    if (!this.settings.enabled) {
      this.mwAlpha = 0
      this.starsAlpha = 0
      this.guidesAlpha = 0
      return
    }
    this.mwAlpha = vis.milkyWay
    this.starsAlpha = vis.stars
    this.guidesAlpha = vis.guides
  }

  private loadMilkyWayImage(): void {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      if (this.destroyed) return
      this.mwImageReady = true
      this.scene.requestRender()
    }
    img.onerror = () => {
      this.mwImageReady = false
    }
    img.src = milkyWayUrl
    this.mwImage = img
  }

  private updatePlanets(utcMs: number): void {
    const planets = nakedEyePlanets(utcMs)
    for (let i = 0; i < planets.length && i < PLANET_COUNT; i++) {
      const p = planets[i]
      const off = i * 7
      this.planetsData[off] = p.dirEqj[0]
      this.planetsData[off + 1] = p.dirEqj[1]
      this.planetsData[off + 2] = p.dirEqj[2]
      this.planetsData[off + 3] = p.color[0]
      this.planetsData[off + 4] = p.color[1]
      this.planetsData[off + 5] = p.color[2]
      this.planetsData[off + 6] = p.mag
      const entry = this.planetEntries.get(p.id)
      if (entry) {
        entry.dirEqj[0] = p.dirEqj[0]
        entry.dirEqj[1] = p.dirEqj[1]
        entry.dirEqj[2] = p.dirEqj[2]
      }
    }
    this.planetsDirty = true
  }

  private updateForFrame(frameState: CesiumFrameState): CompositeCommand | undefined {
    if (this.destroyed) return undefined
    if (frameState.mode !== SceneMode.SCENE3D && frameState.mode !== SceneMode.MORPHING) return undefined
    if (!frameState.passes.render) return undefined

    const context = frameState.context
    if (!this.initialized) this.initResources(context)

    if (this.mwImageReady && !this.mwTexture && this.mwImage) {
      this.uploadMilkyWayTexture(context, this.mwImage)
      this.mwImage.onload = null
      this.mwImage.onerror = null
      this.mwImage = null
    }

    if (this.planetsDirty && this.planetsBuffer) {
      this.planetsBuffer.copyFromArrayView(this.planetsData)
      this.planetsDirty = false
    }

    // Update camera zenith vector in ECEF for subtle horizon extinction.
    Cartesian3.normalize(this.scene.camera.positionWC, this.cameraUp)

    // Queue the companion overlay pass once into Cesium's environment panorama command list
    // (runs after SkyAtmosphere & Moon, still before all terrain, globe & 3D tiles).
    if (!this.overlayQueued && this.linesCommand?.shaderProgram) {
      this.overlayComposite.shaderProgram = this.linesCommand.shaderProgram
      frameState.panoramaCommandList.push(this.overlayComposite)
      this.overlayQueued = true
    }

    if (this.settings.enabled && (this.mwAlpha > 0.01 || this.starsAlpha > 0.01)) {
      frameState.creditDisplay.addCreditToNextFrame(this.credit)
    }

    return this.skyBoxComposite
  }

  private uploadMilkyWayTexture(context: CesiumContext, img: HTMLImageElement): void {
    const maxDim = ContextLimits.maximumTextureSize || 4096
    let source: HTMLImageElement | HTMLCanvasElement = img
    if (img.naturalWidth > maxDim || img.naturalHeight > maxDim) {
      const scale = Math.min(maxDim / img.naturalWidth, maxDim / img.naturalHeight)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(256, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(128, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        source = canvas
      }
    }
    const maxAnisotropy = Math.max(1, Math.min(ContextLimits.maximumTextureFilterAnisotropy || 1, 8))
    const tex = new Texture({
      context,
      source,
      flipY: true,
      sampler: new Sampler({
        wrapS: TextureWrap.REPEAT,
        wrapT: TextureWrap.CLAMP_TO_EDGE,
        minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
        maximumAnisotropy: maxAnisotropy
      })
    })
    tex.generateMipmap()
    this.mwTexture = tex
  }

  // ───────────────────────────── GPU resource setup ─────────────────────────────

  private initResources(context: CesiumContext): void {
    this.initialized = true
    const noDepthOpaque = RenderState.fromCache({
      depthTest: { enabled: false },
      depthMask: false,
      blending: BlendingState.DISABLED
    })
    const noDepthAdditive = RenderState.fromCache({
      depthTest: { enabled: false },
      depthMask: false,
      blending: BlendingState.ADDITIVE_BLEND
    })
    const noDepthAlpha = RenderState.fromCache({
      depthTest: { enabled: false },
      depthMask: false,
      blending: BlendingState.ALPHA_BLEND
    })

    // 1. Milky Way fullscreen sky dome
    const mwShader = ShaderProgram.fromCache({
      context,
      vertexShaderSource: new ShaderSource({ sources: [MILKY_WAY_VS] }),
      fragmentShaderSource: new ShaderSource({ sources: [MILKY_WAY_FS] }),
      attributeLocations: { position: 0, textureCoordinates: 1 }
    })
    this.mwCommand = new DrawCommand({
      vertexArray: context.getViewportQuadVertexArray(),
      primitiveType: PrimitiveType.TRIANGLES,
      pass: Pass.ENVIRONMENT,
      renderState: noDepthOpaque,
      shaderProgram: mwShader,
      uniformMap: {
        u_milkyWay: () => this.mwTexture ?? context.defaultTexture,
        u_fixedToGal: () => this.fixedToGal,
        u_cameraUp: () => this.cameraUp,
        u_alpha: () => this.mwAlpha,
        u_brightness: () => this.settings.brightness,
        u_hasTexture: () => (this.mwTexture ? 1.0 : 0.0)
      },
      owner: this
    })
    this.skyBoxComposite.shaderProgram = mwShader

    // 2. Crisp vector Hipparcos stars + live planets
    const starsShader = ShaderProgram.fromCache({
      context,
      vertexShaderSource: new ShaderSource({ sources: [STARS_VS] }),
      fragmentShaderSource: new ShaderSource({ sources: [STARS_FS] }),
      attributeLocations: { a_dirEqj: 0, a_colorMag: 1 }
    })
    const catalog = getStarCatalog()
    const starVerts = new Float32Array(catalog.count * 7)
    for (let i = 0; i < catalog.count; i++) {
      const [r, g, b] = bvToRgb(catalog.bv[i])
      const vOff = i * 7
      starVerts[vOff] = catalog.dirEqj[i * 3]
      starVerts[vOff + 1] = catalog.dirEqj[i * 3 + 1]
      starVerts[vOff + 2] = catalog.dirEqj[i * 3 + 2]
      starVerts[vOff + 3] = r
      starVerts[vOff + 4] = g
      starVerts[vOff + 5] = b
      starVerts[vOff + 6] = catalog.mag[i]
    }
    const starBuf = Buffer.createVertexBuffer({
      context,
      typedArray: starVerts,
      usage: BufferUsage.STATIC_DRAW
    })
    const starVa = new VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: starBuf, componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 0, strideInBytes: 28 },
        { index: 1, vertexBuffer: starBuf, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 12, strideInBytes: 28 }
      ]
    })
    const starUniforms = {
      u_eqjToFixed: () => this.eqjToFixed,
      u_cameraUp: () => this.cameraUp,
      u_alpha: () => this.starsAlpha,
      u_brightness: () => this.settings.brightness
    }
    this.starsCommand = new DrawCommand({
      vertexArray: starVa,
      primitiveType: PrimitiveType.POINTS,
      count: catalog.count,
      pass: Pass.ENVIRONMENT,
      renderState: noDepthAdditive,
      shaderProgram: starsShader,
      uniformMap: starUniforms,
      owner: this
    })

    // Live planets vertex buffer (5 points)
    this.planetsBuffer = Buffer.createVertexBuffer({
      context,
      typedArray: this.planetsData,
      usage: BufferUsage.DYNAMIC_DRAW
    })
    const planetsVa = new VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: this.planetsBuffer, componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 0, strideInBytes: 28 },
        { index: 1, vertexBuffer: this.planetsBuffer, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 12, strideInBytes: 28 }
      ]
    })
    this.planetsCommand = new DrawCommand({
      vertexArray: planetsVa,
      primitiveType: PrimitiveType.POINTS,
      count: PLANET_COUNT,
      pass: Pass.ENVIRONMENT,
      renderState: noDepthAdditive,
      shaderProgram: starsShader,
      uniformMap: starUniforms,
      owner: this
    })

    // 3. Geodesic IAU constellation stick-figures
    const linesShader = ShaderProgram.fromCache({
      context,
      vertexShaderSource: new ShaderSource({ sources: [LINES_VS] }),
      fragmentShaderSource: new ShaderSource({ sources: [LINES_FS] }),
      attributeLocations: { a_dirEqj: 0, a_colorAlpha: 1 }
    })
    const constLineData = buildConstellationLines()
    const lineBuf = Buffer.createVertexBuffer({
      context,
      typedArray: constLineData,
      usage: BufferUsage.STATIC_DRAW
    })
    const lineVa = new VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: lineBuf, componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 0, strideInBytes: 28 },
        { index: 1, vertexBuffer: lineBuf, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 12, strideInBytes: 28 }
      ]
    })
    const lineUniforms = {
      u_eqjToFixed: () => this.eqjToFixed,
      u_cameraUp: () => this.cameraUp,
      u_alpha: () => this.guidesAlpha
    }
    this.linesCommand = new DrawCommand({
      vertexArray: lineVa,
      primitiveType: PrimitiveType.LINES,
      count: constLineData.length / 7,
      pass: Pass.ENVIRONMENT,
      renderState: noDepthAlpha,
      shaderProgram: linesShader,
      uniformMap: lineUniforms,
      owner: this
    })

    // 4. Galactic Core reticle (subtle lavender ring around Sagittarius A*)
    const coreGuideData = buildCoreReticle()
    const coreBuf = Buffer.createVertexBuffer({
      context,
      typedArray: coreGuideData,
      usage: BufferUsage.STATIC_DRAW
    })
    const coreVa = new VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: coreBuf, componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 0, strideInBytes: 28 },
        { index: 1, vertexBuffer: coreBuf, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 12, strideInBytes: 28 }
      ]
    })
    this.coreGuideCommand = new DrawCommand({
      vertexArray: coreVa,
      primitiveType: PrimitiveType.LINES,
      count: coreGuideData.length / 7,
      pass: Pass.ENVIRONMENT,
      renderState: noDepthAlpha,
      shaderProgram: linesShader,
      uniformMap: lineUniforms,
      owner: this
    })

    // 4b. Moon finder ring (subtle lunar silver-blue ring around Cesium's rendered Moon once dark)
    this.moonGuideBuffer = Buffer.createVertexBuffer({
      context,
      sizeInBytes: this.moonGuideData.byteLength,
      usage: BufferUsage.DYNAMIC_DRAW
    })
    const moonVa = new VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: this.moonGuideBuffer, componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 0, strideInBytes: 28 },
        { index: 1, vertexBuffer: this.moonGuideBuffer, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 12, strideInBytes: 28 }
      ]
    })
    this.moonGuideCommand = new DrawCommand({
      vertexArray: moonVa,
      primitiveType: PrimitiveType.LINES,
      count: RETICLE_STEPS * 2,
      pass: Pass.ENVIRONMENT,
      renderState: noDepthAlpha,
      shaderProgram: linesShader,
      uniformMap: {
        u_eqjToFixed: () => Matrix3.IDENTITY,
        u_cameraUp: () => this.cameraUp,
        u_alpha: () => this.darkGuidesAlpha
      },
      owner: this
    })

    // 5. Crisp GPU sky label atlas & dynamic billboard quad buffer
    this.buildLabelAtlas(context, noDepthAlpha)

    // Ensure planet label directions match the latest state immediately after atlas build.
    if (Number.isFinite(this.planetsUtcMs)) {
      this.updatePlanets(this.planetsUtcMs)
    }
  }

  private buildLabelAtlas(context: CesiumContext, renderState: RenderState): void {
    const specs: LabelSpec[] = []

    // Tier 0: Moon (live topocentric ECEF direction; wins decluttering so it is never hidden by stars)
    specs.push({
      id: 'moon',
      text: 'Moon',
      priority: -1,
      minFovDeg: 180,
      dirEqj: [1, 0, 0],
      offsetY: 16,
      font: `600 12px ${LABEL_FONT_FAMILY}`,
      color: '#dce8ff',
      alpha: 0.98,
      isMoon: true
    })

    // Tier 1: Galactic Core
    const core = DEEP_SKY_OBJECTS.find((d) => d.id === 'sgr-a')
    if (core) {
      specs.push({
        id: core.id,
        text: 'Galactic Core',
        priority: 0,
        minFovDeg: 180,
        dirEqj: raDecToEqj(core.ra, core.dec),
        offsetY: 16,
        font: `600 12px ${LABEL_FONT_FAMILY}`,
        color: '#e9d5ff',
        alpha: 0.96
      })
    }

    // Tier 1: Naked-eye planets
    const planetDefs: Array<{ id: string; name: string }> = [
      { id: 'venus', name: 'Venus' },
      { id: 'jupiter', name: 'Jupiter' },
      { id: 'mars', name: 'Mars' },
      { id: 'saturn', name: 'Saturn' },
      { id: 'mercury', name: 'Mercury' }
    ]
    for (const p of planetDefs) {
      specs.push({
        id: `planet-${p.id}`,
        text: p.name,
        priority: 1,
        minFovDeg: 180,
        dirEqj: [1, 0, 0],
        offsetY: 12,
        font: `600 11.5px ${LABEL_FONT_FAMILY}`,
        color: '#fde68a',
        alpha: 0.95,
        isPlanet: true
      })
    }

    // Tier 1-2: Deep-sky astrophotography landmarks
    for (const dso of DEEP_SKY_OBJECTS) {
      if (dso.id === 'sgr-a') continue
      specs.push({
        id: dso.id,
        text: dso.shortName,
        priority: dso.priority === 1 ? 2 : 4,
        minFovDeg: dso.priority === 1 ? 120 : 65,
        dirEqj: raDecToEqj(dso.ra, dso.dec),
        offsetY: 11,
        font: `500 11px ${LABEL_FONT_FAMILY}`,
        color: dso.kind === 'pole' ? '#cbd5e1' : '#a5f3fc',
        alpha: dso.priority === 1 ? 0.9 : 0.8
      })
    }

    // Tier 2: IAU Constellations (uppercase subtle tracked labels)
    for (const c of CONSTELLATIONS) {
      specs.push({
        id: `con-${c.id}`,
        text: c.name.toUpperCase(),
        priority: c.rank === 1 ? 3 : c.rank === 2 ? 6 : 8,
        minFovDeg: c.rank === 1 ? 180 : c.rank === 2 ? 75 : 42,
        dirEqj: raDecToEqj(c.ra, c.dec),
        offsetY: 0,
        font: c.rank === 1 ? `600 10.5px ${LABEL_FONT_FAMILY}` : `500 9.5px ${LABEL_FONT_FAMILY}`,
        color: c.rank === 1 ? '#93c5fd' : '#7dd3fc',
        alpha: c.rank === 1 ? 0.82 : c.rank === 2 ? 0.68 : 0.56
      })
    }

    // Tier 3: Iconic named bright stars
    for (const s of BRIGHT_STARS) {
      const bright = s.mag <= 1.25 || s.name === 'Polaris'
      specs.push({
        id: `star-${s.name}`,
        text: s.name,
        priority: bright ? 5 : 7,
        minFovDeg: bright ? 95 : 42,
        dirEqj: raDecToEqj(s.ra, s.dec),
        offsetY: 10,
        font: `500 10.5px ${LABEL_FONT_FAMILY}`,
        color: '#e2e8f0',
        alpha: bright ? 0.82 : 0.72
      })
    }

    specs.sort((a, b) => a.priority - b.priority)

    const dpr = 2
    const atlasW = 1024
    const padX = 6
    const padY = 4
    const measureCanvas = document.createElement('canvas')
    const mctx = measureCanvas.getContext('2d')
    if (!mctx) return

    // Shelf-pack labels in CSS pixels, then render at 2× DPR for sharp retina text.
    const placed: Array<{ spec: LabelSpec; x: number; y: number; w: number; h: number }> = []
    let cx = 2
    let cy = 2
    let rowH = 0
    for (const spec of specs) {
      mctx.font = spec.font
      const textW = Math.ceil(mctx.measureText(spec.text).width)
      const w = textW + padX * 2
      const h = 16 + padY
      if (cx + w + 2 > atlasW) {
        cx = 2
        cy += rowH + 2
        rowH = 0
      }
      placed.push({ spec, x: cx, y: cy, w, h })
      cx += w + 2
      if (h > rowH) rowH = h
    }
    const rawH = cy + rowH + 4
    let atlasH = 256
    while (atlasH < rawH && atlasH < 2048) atlasH *= 2

    const canvas = document.createElement('canvas')
    canvas.width = atlasW * dpr
    canvas.height = atlasH * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'

    this.labelEntries = []
    this.planetEntries.clear()
    for (const p of placed) {
      const centerX = p.x + p.w / 2
      const centerY = p.y + p.h / 2
      ctx.font = p.spec.font
      ctx.lineWidth = 3.2
      ctx.strokeStyle = 'rgba(4, 8, 18, 0.88)'
      ctx.strokeText(p.spec.text, centerX, centerY)
      ctx.fillStyle = p.spec.color
      ctx.fillText(p.spec.text, centerX, centerY)

      // Texture flipY=true flips Y so canvas y=0 maps to v=1 and canvas y=atlasH maps to v=0.
      const entry: AtlasEntry = {
        id: p.spec.id,
        text: p.spec.text,
        priority: p.spec.priority,
        minFovDeg: p.spec.minFovDeg,
        dirEqj: p.spec.dirEqj,
        offsetY: p.spec.offsetY,
        width: p.w,
        height: p.h,
        u0: p.x / atlasW,
        u1: (p.x + p.w) / atlasW,
        v1: 1 - p.y / atlasH,
        v0: 1 - (p.y + p.h) / atlasH,
        alpha: p.spec.alpha,
        isPlanet: p.spec.isPlanet,
        isMoon: p.spec.isMoon
      }
      this.labelEntries.push(entry)
      if (p.spec.isPlanet) {
        this.planetEntries.set(p.spec.id.replace('planet-', ''), entry)
      }
    }

    this.labelAtlas = new Texture({
      context,
      source: canvas,
      flipY: true,
      sampler: new Sampler({
        wrapS: TextureWrap.CLAMP_TO_EDGE,
        wrapT: TextureWrap.CLAMP_TO_EDGE,
        minificationFilter: TextureMinificationFilter.LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR
      })
    })

    const labelsShader = ShaderProgram.fromCache({
      context,
      vertexShaderSource: new ShaderSource({ sources: [LABELS_VS] }),
      fragmentShaderSource: new ShaderSource({ sources: [LABELS_FS] }),
      attributeLocations: { a_ndc: 0, a_uv: 1, a_alpha: 2 }
    })
    this.labelBuffer = Buffer.createVertexBuffer({
      context,
      sizeInBytes: this.labelData.byteLength,
      usage: BufferUsage.STREAM_DRAW
    })
    const labelVa = new VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: this.labelBuffer, componentsPerAttribute: 2, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 0, strideInBytes: 20 },
        { index: 1, vertexBuffer: this.labelBuffer, componentsPerAttribute: 2, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 8, strideInBytes: 20 },
        { index: 2, vertexBuffer: this.labelBuffer, componentsPerAttribute: 1, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: 16, strideInBytes: 20 }
      ]
    })
    this.labelsCommand = new DrawCommand({
      vertexArray: labelVa,
      primitiveType: PrimitiveType.TRIANGLES,
      count: 0,
      pass: Pass.ENVIRONMENT,
      renderState,
      shaderProgram: labelsShader,
      uniformMap: {
        u_atlas: () => this.labelAtlas ?? context.defaultTexture,
        u_alpha: () => this.darkGuidesAlpha
      },
      owner: this
    })
  }

  // ───────────────────────────── Render execution ─────────────────────────────

  private executeBackground(context: CesiumContext, passState?: unknown): void {
    if (this.destroyed) return
    this.mwCommand?.execute(context, passState)
    if (this.starsAlpha > 0.002) {
      this.starsCommand?.execute(context, passState)
      this.planetsCommand?.execute(context, passState)
    }
  }

  private executeOverlay(context: CesiumContext, passState?: unknown): void {
    if (this.destroyed || this.darkGuidesAlpha <= 0.002) return
    const showSkyGuides = this.settings.enabled && this.guidesAlpha > 0.002
    const showSkyLabels = showSkyGuides && this.settings.labels
    const showMoonLabel = this.settings.moonLabel
    if (showSkyGuides && this.settings.constellations) {
      this.linesCommand?.execute(context, passState)
    }
    if (showSkyLabels) {
      this.coreGuideCommand?.execute(context, passState)
    }
    if (showMoonLabel) {
      const camPos = this.scene.camera.positionWC
      this.moonDirWc = directionToEcefPoint(this.moonWc, [camPos.x, camPos.y, camPos.z])
      this.renderMoonRing(context, passState)
    }
    if (showSkyLabels || showMoonLabel) {
      this.renderLabels(context, passState, showSkyLabels, showMoonLabel)
    }
  }

  private renderMoonRing(context: CesiumContext, passState?: unknown): void {
    if (!this.moonGuideCommand || !this.moonGuideBuffer) return
    const [mx, my, mz] = this.moonDirWc
    const altSin = mx * this.cameraUp.x + my * this.cameraUp.y + mz * this.cameraUp.z
    if (altSin < -0.06) return
    if (
      Math.abs(mx - this.moonRingDir[0]) > 1e-6 ||
      Math.abs(my - this.moonRingDir[1]) > 1e-6 ||
      Math.abs(mz - this.moonRingDir[2]) > 1e-6
    ) {
      writeRingReticle(this.moonGuideData, mx, my, mz, MOON_RING_RADIUS_RAD, 0.78, 0.87, 1.0, 0.68, RETICLE_STEPS)
      this.moonGuideBuffer.copyFromArrayView(this.moonGuideData)
      this.moonRingDir = [mx, my, mz]
    }
    this.moonGuideCommand.execute(context, passState)
  }

  private renderLabels(context: CesiumContext, passState: unknown, showSkyLabels: boolean, showMoonLabel: boolean): void {
    if (!this.labelsCommand || !this.labelBuffer || this.labelEntries.length === 0) return
    const width = this.scene.canvas.clientWidth
    const height = this.scene.canvas.clientHeight
    if (width <= 0 || height <= 0) return

    const camera = this.scene.camera
    const view = camera.viewMatrix
    const proj = camera.frustum.projectionMatrix
    const p0 = proj[0]
    const p5 = proj[5]
    const p8 = proj[8]
    const p9 = proj[9]
    // Vertical FOV in degrees from projection matrix: p5 = 1 / tan(fovy / 2).
    const fovYDeg = p5 > 1e-4 ? (2 * Math.atan(1 / p5)) / DEG : 60
    // Keep the Moon label cleanly above the lunar finder ring (and ~0.27° Moon disc) at any focal length.
    const moonRingPx = (MOON_RING_RADIUS_DEG / Math.max(fovYDeg, 0.5)) * height
    const moonOffsetY = Math.max(16, moonRingPx + 12)

    const m = this.eqjToFixedRow
    const upX = this.cameraUp.x
    const upY = this.cameraUp.y
    const upZ = this.cameraUp.z
    const invW = 2 / width
    const invH = 2 / height

    const placedBoxes: Array<[number, number, number, number]> = []
    let count = 0
    const out = this.labelData
    const pad = 6

    for (let i = 0; i < this.labelEntries.length && count < MAX_VISIBLE_LABELS; i++) {
      const e = this.labelEntries[i]
      if (e.isMoon) {
        if (!showMoonLabel) continue
      } else if (!showSkyLabels) {
        continue
      }
      if (fovYDeg > e.minFovDeg) continue

      let wx: number
      let wy: number
      let wz: number
      if (e.isMoon) {
        wx = this.moonDirWc[0]
        wy = this.moonDirWc[1]
        wz = this.moonDirWc[2]
      } else {
        const [ex0, ey0, ez0] = e.dirEqj
        // EQJ -> ECEF
        wx = m[0] * ex0 + m[1] * ey0 + m[2] * ez0
        wy = m[3] * ex0 + m[4] * ey0 + m[5] * ez0
        wz = m[6] * ex0 + m[7] * ey0 + m[8] * ez0
      }

      // Skip objects well below the geometric horizon so they don't consume declutter slots.
      const altSin = wx * upX + wy * upY + wz * upZ
      if (altSin < -0.04) continue

      // ECEF -> camera eye space (rotation only)
      const eyeX = view[0] * wx + view[4] * wy + view[8] * wz
      const eyeY = view[1] * wx + view[5] * wy + view[9] * wz
      const eyeZ = view[2] * wx + view[6] * wy + view[10] * wz
      if (eyeZ >= -1e-4) continue

      const invNegZ = 1 / -eyeZ
      const ndcX = (p0 * eyeX + p8 * eyeZ) * invNegZ
      const ndcY = (p5 * eyeY + p9 * eyeZ) * invNegZ
      if (ndcX < -1.05 || ndcX > 1.05 || ndcY < -1.05 || ndcY > 1.05) continue

      // Screen box in CSS pixels (origin bottom-left to match NDC Y-up)
      const cx = (ndcX * 0.5 + 0.5) * width
      const cy = (ndcY * 0.5 + 0.5) * height + (e.isMoon ? moonOffsetY : e.offsetY)
      const hw = e.width * 0.5
      const hh = e.height * 0.5
      const x0 = cx - hw
      const x1 = cx + hw
      const y0 = cy - hh
      const y1 = cy + hh
      if (x0 < 4 || x1 > width - 4 || y0 < 4 || y1 > height - 4) continue

      // Greedy priority decluttering
      let overlaps = false
      for (let j = 0; j < placedBoxes.length; j++) {
        const b = placedBoxes[j]
        if (x0 - pad < b[2] && x1 + pad > b[0] && y0 - pad < b[3] && y1 + pad > b[1]) {
          overlaps = true
          break
        }
      }
      if (overlaps) continue
      placedBoxes.push([x0, y0, x1, y1])

      const horizonFade = altSin < 0.03 ? Math.max(0, (altSin + 0.04) / 0.07) : 1
      const alpha = e.alpha * horizonFade

      const nx0 = x0 * invW - 1
      const nx1 = x1 * invW - 1
      const ny0 = y0 * invH - 1
      const ny1 = y1 * invH - 1
      const base = count * 30
      // Triangle 1: BL, BR, TR
      out[base] = nx0; out[base + 1] = ny0; out[base + 2] = e.u0; out[base + 3] = e.v0; out[base + 4] = alpha
      out[base + 5] = nx1; out[base + 6] = ny0; out[base + 7] = e.u1; out[base + 8] = e.v0; out[base + 9] = alpha
      out[base + 10] = nx1; out[base + 11] = ny1; out[base + 12] = e.u1; out[base + 13] = e.v1; out[base + 14] = alpha
      // Triangle 2: BL, TR, TL
      out[base + 15] = nx0; out[base + 16] = ny0; out[base + 17] = e.u0; out[base + 18] = e.v0; out[base + 19] = alpha
      out[base + 20] = nx1; out[base + 21] = ny1; out[base + 22] = e.u1; out[base + 23] = e.v1; out[base + 24] = alpha
      out[base + 25] = nx0; out[base + 26] = ny1; out[base + 27] = e.u0; out[base + 28] = e.v1; out[base + 29] = alpha
      count++
    }

    if (count === 0) return
    const vertexCount = count * 6
    this.labelBuffer.copyFromArrayView(out.subarray(0, vertexCount * 5))
    this.labelsCommand.count = vertexCount
    this.labelsCommand.execute(context, passState)
  }
}

// ───────────────────────────── Geometry builders ─────────────────────────────

/** Builds geodesic-subdivided IAU constellation stick-figure vertices: [x, y, z, r, g, b, a]. */
function buildConstellationLines(): Float32Array {
  const segs = getConstellationSegments()
  const verts: number[] = []
  for (const s of segs) {
    const a = raDecToEqj(s.ra1, s.dec1)
    const b = raDecToEqj(s.ra2, s.dec2)
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))
    const angleDeg = Math.acos(dot) / DEG
    const steps = Math.max(1, Math.ceil(angleDeg / 5))
    const alpha = s.rank === 1 ? 0.34 : s.rank === 2 ? 0.21 : 0.13
    const r = 0.56
    const g = 0.78
    const bl = 0.98
    let px = a[0]
    let py = a[1]
    let pz = a[2]
    for (let k = 1; k <= steps; k++) {
      const t = k / steps
      let qx = a[0] + (b[0] - a[0]) * t
      let qy = a[1] + (b[1] - a[1]) * t
      let qz = a[2] + (b[2] - a[2]) * t
      const len = Math.hypot(qx, qy, qz) || 1
      qx /= len
      qy /= len
      qz /= len
      verts.push(px, py, pz, r, g, bl, alpha, qx, qy, qz, r, g, bl, alpha)
      px = qx
      py = qy
      pz = qz
    }
  }
  return new Float32Array(verts)
}

/** Writes a ring of line segments around unit vector (cx, cy, cz) into `out` as [x, y, z, r, g, b, a]. */
function writeRingReticle(
  out: Float32Array,
  cx: number,
  cy: number,
  cz: number,
  radiusRad: number,
  r: number,
  g: number,
  b: number,
  a: number,
  steps: number
): void {
  const ref: [number, number, number] = Math.abs(cz) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  let ux = cy * ref[2] - cz * ref[1]
  let uy = cz * ref[0] - cx * ref[2]
  let uz = cx * ref[1] - cy * ref[0]
  const uLen = Math.hypot(ux, uy, uz) || 1
  ux /= uLen
  uy /= uLen
  uz /= uLen
  const vx = cy * uz - cz * uy
  const vy = cz * ux - cx * uz
  const vz = cx * uy - cy * ux

  const cosR = Math.cos(radiusRad)
  const sinR = Math.sin(radiusRad)

  let p1x = cx * cosR + ux * sinR
  let p1y = cy * cosR + uy * sinR
  let p1z = cz * cosR + uz * sinR
  for (let i = 0; i < steps; i++) {
    const ang = ((i + 1) / steps) * Math.PI * 2
    const ca = Math.cos(ang)
    const sa = Math.sin(ang)
    const p2x = cx * cosR + (ux * ca + vx * sa) * sinR
    const p2y = cy * cosR + (uy * ca + vy * sa) * sinR
    const p2z = cz * cosR + (uz * ca + vz * sa) * sinR
    const off = i * 14
    out[off] = p1x; out[off + 1] = p1y; out[off + 2] = p1z
    out[off + 3] = r; out[off + 4] = g; out[off + 5] = b; out[off + 6] = a
    out[off + 7] = p2x; out[off + 8] = p2y; out[off + 9] = p2z
    out[off + 10] = r; out[off + 11] = g; out[off + 12] = b; out[off + 13] = a
    p1x = p2x; p1y = p2y; p1z = p2z
  }
}

/** Builds a delicate 1.4° angular-radius reticle ring around Sagittarius A* (Galactic Core). */
function buildCoreReticle(): Float32Array {
  const core = DEEP_SKY_OBJECTS.find((d) => d.id === 'sgr-a')
  const [cx, cy, cz] = core ? raDecToEqj(core.ra, core.dec) : raDecToEqj(266.4168, -29.0078)
  const out = new Float32Array(RETICLE_STEPS * 2 * 7)
  writeRingReticle(out, cx, cy, cz, 1.4 * DEG, 0.78, 0.56, 0.99, 0.65, RETICLE_STEPS)
  return out
}
