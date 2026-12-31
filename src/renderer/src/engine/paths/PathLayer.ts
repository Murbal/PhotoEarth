import {
  BlendingState,
  BoundingSphere,
  Buffer,
  BufferUsage,
  Cartesian2,
  Cartesian3,
  Cartesian4,
  ComponentDatatype,
  DepthFunction,
  DrawCommand,
  IndexDatatype,
  Intersect,
  Matrix4,
  Pass,
  PrimitiveType,
  RenderState,
  ShaderProgram,
  ShaderSource,
  VertexArray,
  type Cartographic,
  type CesiumContext,
  type CesiumFrameState,
  type PerspectiveFrustum,
  type Scene
} from 'cesium'
import { PATH_TILE_ZOOM } from '@shared/paths'
import type { PathTile, PlaceTileRequest, Result } from '@shared/types'
import { COURSE_STEP, courseOf, groundAlong, joinLines, meetHeights, ribbon, RIBBON_STRIDE, type PathCourse, type PlanLine } from '../../lib/paths'
import { RateLimiter, tileAt, tileKey, type TileCoord } from '../../lib/placeLabels'
import { appState } from '../../store/appStore'
import { LocalFrame, yieldToMain } from '../shadows/HeightField'
import { PATH_FS, PATH_VS } from './shaders'

/** How far from the camera paths are drawn (meters): as far as the trees. */
export const PATHS_REACH = 3000
/** Above this height over the ground (meters) no paths are drawn. */
const MAX_AGL = 3000
/** The lines are collected again when the camera has moved this far from where they were (meters). */
const RECENTER = 750
const FRAME_REACH = 30000
const RETRY_MS = 30_000
const MAX_TILES = 200
/** Tile requests per minute at most, as for the place names: a guard against runaway requests. */
const MAX_PER_MINUTE = 120
/** Points of lines at most, nearest lines first: cities have far more footpaths than anyone can read. */
const MAX_POINTS = 60_000
/** After the camera stops, heights are read within this time (ms). */
const SETTLE_MS = 500
/** Reading heights pauses for input and rendering after this much work (ms). */
const SLICE_MS = 4
/** What has been read so far is drawn this often (ms). */
const DRAW_MS = 400
/** A height is read again once the camera has come this much closer: finer tiles have loaded. */
const CLOSER = 0.5
/** Heights are read at every nth point: every one nearby, one in 24 m at the far end. */
const strideAt = (distance: number): number => Math.max(1, Math.min(6, Math.round((distance * 0.01) / COURSE_STEP)))

/** Bends are drawn as curves this close to the camera (meters); farther away the points are close enough. */
const FINE_WITHIN = 200

interface Sample {
  height: number
  /** How far the camera was. */
  distance: number
}

/**
 * Footpaths and tracks from OpenStreetMap vector tiles, as smooth ribbons on the ground. Their
 * heights are read from the loaded surface while the camera rests, nearest first, with the trees
 * and roofs modeled in it taken off (lib/paths.ts): painted onto that surface instead, a line
 * climbs over every crown. Trees in front show it more faintly; hills hide it.
 *
 * Has to come after the trees in the scene's primitives, to be drawn over them.
 */
export class PathLayer {
  show = true
  private enabled = false
  private source = ''
  private frame: LocalFrame | null = null
  private centre: { x: number; y: number } | null = null
  private loading = false
  private retryAt = 0
  private readonly tiles = new Map<string, Promise<Result<PathTile>>>()
  private courses: PathCourse[] = []
  /** Surface heights read so far, by place in the frame (cells of COURSE_STEP). */
  private readonly samples = new Map<string, Sample>()
  private readonly limiter = new RateLimiter(MAX_PER_MINUTE, 60_000)
  private request = 0
  private run = 0
  private moving = false
  private settleTimer: number | null = null
  /** New vertices for the next frame. */
  private pending: ReturnType<typeof ribbon> | null = null
  private vertexArray: VertexArray | null = null
  private commands: DrawCommand[] = []
  private programs: ShaderProgram[] = []
  private readonly params = new Cartesian4()
  private readonly cameraAt = new Cartesian2()
  private readonly modelMatrix = new Matrix4()
  private readonly removePreRender: () => void
  private destroyed = false

  constructor(
    private readonly scene: Scene,
    private readonly fetch: (request: PlaceTileRequest) => Promise<Result<PathTile>>,
    private readonly daylight: () => number,
    /** Height of the loaded surface at a place (radians). */
    private readonly surfaceHeight: (position: Cartographic) => number | undefined,
    /** Whether the surface in view has loaded in full detail. */
    private readonly surfaceLoaded: () => boolean,
    private readonly onAttribution: (attribution: string) => void
  ) {
    this.removePreRender = scene.preRender.addEventListener(() => this.follow())
  }

  configure(source: string, enabled: boolean): void {
    if (source !== this.source) {
      this.source = source
      this.tiles.clear()
      this.reset()
    }
    this.enabled = enabled
    if (!enabled) this.reset()
    this.scene.requestRender()
  }

  setMoving(moving: boolean): void {
    this.moving = moving
    if (this.settleTimer !== null) window.clearTimeout(this.settleTimer)
    this.settleTimer = null
    if (moving) this.run++
    else {
      this.settleTimer = window.setTimeout(() => this.settled(), SETTLE_MS)
      // follow() waited for this.
      this.scene.requestRender()
    }
  }

  /** The camera rests and the surface around it has loaded: read the heights it needs. */
  settled(): void {
    void this.read()
  }

  /** The surface changed between the 3D tiles and the globe. */
  surfaceChanged(): void {
    this.samples.clear()
    this.build()
    this.settled()
  }

  private get visible(): boolean {
    const agl = appState().camera?.heightAgl ?? null
    return this.enabled && !this.destroyed && this.scene.verticalExaggeration === 1 && (agl === null || agl <= MAX_AGL)
  }

  /** Collects the lines around the camera when it has moved. Cheap when nothing changes. */
  private follow(): void {
    if (!this.visible) return
    const { camera } = this.scene
    const c = camera.positionCartographic
    if (this.frame) {
      const p = this.frame.toLocal(c.longitude, c.latitude)
      if (Math.hypot(p.x, p.y) > FRAME_REACH) this.reset()
    }
    if (!this.frame) {
      this.frame = new LocalFrame(c.longitude, c.latitude)
      Matrix4.clone(this.frame.enuToFixed, this.modelMatrix)
    }
    const at = this.frame.toLocal(c.longitude, c.latitude)
    this.cameraAt.x = at.x
    this.cameraAt.y = at.y
    const { drawingBufferHeight, pixelRatio } = this.scene
    this.params.x = drawingBufferHeight / (2 * Math.tan((camera.frustum as PerspectiveFrustum).fovy! / 2))
    this.params.y = pixelRatio
    this.params.z = 0.35 + 0.65 * this.daylight()
    this.params.w = PATHS_REACH
    // Lines show once their heights are read, which waits for the camera to rest: so can this.
    if (this.moving || this.loading || performance.now() < this.retryAt) return
    if (!this.centre || Math.hypot(at.x - this.centre.x, at.y - this.centre.y) > RECENTER) void this.load(at.x, at.y)
  }

  private async load(x: number, y: number): Promise<void> {
    const frame = this.frame!
    const id = this.request
    const wanted = this.tilesOver(frame, x, y, PATHS_REACH)
    const fresh = Math.min(MAX_PER_MINUTE, wanted.filter((t) => !this.tiles.has(tileKey(t))).length)
    const wait = this.limiter.wait(fresh, performance.now())
    if (wait > 0) return this.retryIn(wait)
    this.limiter.record(fresh, performance.now())
    this.loading = true
    try {
      const tiles = await Promise.all(wanted.map((t) => this.tile(t)))
      if (id !== this.request) return
      if (!tiles.every((t) => t.ok)) this.retryIn(RETRY_MS)
      if (!tiles.some((t) => t.ok)) return
      const lines: PlanLine[] = []
      for (const tile of tiles) {
        if (!tile.ok) continue
        for (const { kind, bridge, points } of tile.data.lines) {
          const line: PlanLine = { kind, points: [], bridge: [] }
          for (let i = 0; i < points.length; i += 2) {
            const p = frame.toLocal((points[i] * Math.PI) / 180, (points[i + 1] * Math.PI) / 180)
            line.points.push(p.x, p.y)
            line.bridge.push(bridge)
          }
          lines.push(line)
        }
      }
      await yieldToMain()
      if (id !== this.request) return
      const near = joinLines(lines)
        .map(courseOf)
        .filter((c) => c !== null)
        .map((course) => {
          let distance = Infinity
          for (let i = 0; i < course.n; i++) distance = Math.min(distance, Math.hypot(course.x[i] - x, course.y[i] - y))
          return { course, distance }
        })
        .filter((c) => c.distance < PATHS_REACH)
        .sort((a, b) => a.distance - b.distance)
      let points = 0
      this.courses = near.filter(({ course }) => (points += course.n) <= MAX_POINTS).map(({ course }) => course)
      this.centre = { x, y }
      this.build()
      if (!this.moving) void this.read()
    } finally {
      if (id === this.request) this.loading = false
    }
  }

  /** Asks for the lines again after this long (ms), even if nothing else draws a frame by then. */
  private retryIn(ms: number): void {
    this.retryAt = performance.now() + ms
    const id = this.request
    window.setTimeout(() => {
      if (id === this.request) this.scene.requestRender()
    }, ms + 50)
  }

  private sampleKey(x: number, y: number): string {
    return `${Math.floor(x / COURSE_STEP)},${Math.floor(y / COURSE_STEP)}`
  }

  /** Reads the surface below the lines in view, nearest first. */
  private async read(): Promise<void> {
    const run = ++this.run
    const { frame } = this
    if (!this.visible || !frame || this.moving || this.courses.length === 0 || !this.surfaceLoaded()) return
    const { camera } = this.scene
    const c = camera.positionCartographic
    const at = frame.toLocal(c.longitude, c.latitude)
    const volume = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC)
    const eye = Matrix4.multiplyByPoint(frame.fixedToEnu, camera.positionWC, new Cartesian3())
    const ground = c.height - (appState().camera?.heightAgl ?? 0)
    const wanted: Array<{ x: number; y: number; distance: number }> = []
    const sphere = new BoundingSphere(new Cartesian3(), 40)
    for (const course of this.courses) {
      for (let i = 0; i < course.n; i++) {
        const x = course.x[i]
        const y = course.y[i]
        const flat = Math.hypot(x - at.x, y - at.y)
        if (flat > PATHS_REACH) continue
        const known = this.samples.get(this.sampleKey(x, y))
        const distance = Math.hypot(flat, eye.z - ground)
        if (i % strideAt(distance) !== 0 && i !== course.n - 1) continue
        if (known && distance > known.distance * CLOSER) continue
        // How high the place is isn't known yet: anywhere from well below to well above the ground here.
        sphere.radius = 40 + flat * 0.5
        Matrix4.multiplyByPoint(this.modelMatrix, new Cartesian3(x, y, (known?.height ?? ground) - (x * x + y * y) / (2 * frame.radius)), sphere.center)
        if (volume.computeVisibility(sphere) !== Intersect.OUTSIDE) wanted.push({ x, y, distance })
      }
    }
    wanted.sort((a, b) => a.distance - b.distance)
    let sliceStart = performance.now()
    let drawnAt = sliceStart
    let changed = false
    for (const { x, y, distance } of wanted) {
      const height = this.surfaceHeight(frame.toCartographic(x, y))
      if (height !== undefined) {
        this.samples.set(this.sampleKey(x, y), { height, distance })
        changed = true
      }
      const now = performance.now()
      if (now - sliceStart < SLICE_MS) continue
      if (changed && now - drawnAt > DRAW_MS) {
        this.build()
        changed = false
        drawnAt = performance.now()
      }
      await yieldToMain()
      if (run !== this.run || frame !== this.frame) break
      sliceStart = performance.now()
    }
    if (changed && frame === this.frame) this.build()
  }

  /** Lines on the ground from what has been read. */
  private build(): void {
    if (!this.frame) return
    const ground = this.courses.map((c) => {
      const surface = new Float64Array(c.n)
      for (let i = 0; i < c.n; i++) surface[i] = this.samples.get(this.sampleKey(c.x[i], c.y[i]))?.height ?? NaN
      return groundAlong(surface, c.bridge)
    })
    meetHeights(this.courses, ground)
    const { x, y } = this.cameraAt
    this.pending = ribbon(this.courses, ground, this.frame.radius, (px, py) => Math.hypot(px - x, py - y) < FINE_WITHIN)
    this.scene.requestRender()
  }

  update(frameState: CesiumFrameState): void {
    if (!this.show || !this.visible || !this.frame || !frameState.passes.render) return
    if (this.pending) {
      this.upload(frameState.context, this.pending)
      this.pending = null
    }
    frameState.commandList.push(...this.commands)
  }

  private upload(context: CesiumContext, { vertices, indices }: ReturnType<typeof ribbon>): void {
    this.dispose()
    if (indices.length === 0) return
    const vertexBuffer = Buffer.createVertexBuffer({ context, typedArray: vertices, usage: BufferUsage.STATIC_DRAW })
    const strideInBytes = RIBBON_STRIDE * 4
    const attribute = (index: number) => ({ index, vertexBuffer, componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT, offsetInBytes: index * 12, strideInBytes })
    this.vertexArray = new VertexArray({
      context,
      attributes: [attribute(0), attribute(1), attribute(2)],
      indexBuffer: Buffer.createIndexBuffer({ context, typedArray: indices, usage: BufferUsage.STATIC_DRAW, indexDatatype: IndexDatatype.UNSIGNED_INT })
    })
    if (this.programs.length === 0) {
      this.programs = [[], ['PATH_HIDDEN']].map((defines) =>
        ShaderProgram.fromCache({
          context,
          vertexShaderSource: PATH_VS,
          fragmentShaderSource: new ShaderSource({ sources: [PATH_FS], defines }),
          attributeLocations: { a_position: 0, a_direction: 1, a_side: 2 }
        })
      )
    }
    const boundingVolume = BoundingSphere.transform(BoundingSphere.fromVertices(vertices as unknown as number[], Cartesian3.ZERO, RIBBON_STRIDE), this.modelMatrix)
    this.commands = [DepthFunction.LESS_OR_EQUAL, DepthFunction.GREATER].map(
      (func, i) =>
        new DrawCommand({
          vertexArray: this.vertexArray,
          primitiveType: PrimitiveType.TRIANGLES,
          count: indices.length,
          renderState: RenderState.fromCache({ depthTest: { enabled: true, func }, depthMask: false, cull: { enabled: false }, blending: BlendingState.ALPHA_BLEND }),
          shaderProgram: this.programs[i],
          uniformMap: { u_path: () => this.params, u_pathCamera: () => this.cameraAt },
          modelMatrix: this.modelMatrix,
          boundingVolume,
          cull: true,
          pass: Pass.OPAQUE,
          castShadows: false,
          receiveShadows: false,
          owner: this
        })
    )
  }

  private tilesOver(frame: LocalFrame, cx: number, cy: number, half: number): TileCoord[] {
    const deg = (x: number, y: number): TileCoord => {
      const c = frame.toCartographic(x, y)
      return tileAt(PATH_TILE_ZOOM, { latitude: (c.latitude * 180) / Math.PI, longitude: (c.longitude * 180) / Math.PI })
    }
    const corners = [deg(cx - half, cy - half), deg(cx + half, cy - half), deg(cx - half, cy + half), deg(cx + half, cy + half)]
    const across = 2 ** PATH_TILE_ZOOM
    const x0 = corners[0].x
    // Around the antimeridian the columns start over.
    const xs = corners.map((c) => ((c.x - x0 + across * 1.5) % across) - across / 2)
    const ys = corners.map((c) => c.y)
    const out: TileCoord[] = []
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
      for (let x = Math.min(...xs); x <= Math.max(...xs); x++) out.push({ z: PATH_TILE_ZOOM, x: (x0 + x + across) % across, y })
    }
    return out
  }

  private tile(t: TileCoord): Promise<Result<PathTile>> {
    const key = tileKey(t)
    const known = this.tiles.get(key)
    if (known) return known
    const { source } = this
    const job = this.fetch({ source, ...t }).catch((): Result<PathTile> => ({ ok: false, error: { status: 'error', message: 'Paths could not be loaded.' } }))
    this.tiles.set(key, job)
    if (this.tiles.size > MAX_TILES) this.tiles.delete(this.tiles.keys().next().value!)
    void job.then((res) => {
      if (source !== this.source) return
      if (res.ok) this.onAttribution(res.data.attribution)
      else if (this.tiles.get(key) === job) this.tiles.delete(key)
    })
    return job
  }

  private reset(): void {
    this.request++
    this.run++
    this.frame = null
    this.centre = null
    this.loading = false
    this.retryAt = 0
    this.courses = []
    this.samples.clear()
    this.pending = null
    this.dispose()
  }

  private dispose(): void {
    // The vertex array owns its buffers.
    this.vertexArray?.destroy()
    this.vertexArray = null
    this.commands = []
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.setMoving(true)
    this.reset()
    this.destroyed = true
    this.removePreRender()
    for (const p of this.programs) p.destroy()
  }
}
