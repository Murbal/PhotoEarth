import {
  BlendingState,
  BoundingSphere,
  Buffer,
  BufferUsage,
  Cartesian2,
  Cartesian3,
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
  type Cesium3DTileset,
  type CesiumContext,
  type CesiumFrameState,
  type PerspectiveFrustum,
  type Scene
} from 'cesium'
import { PATH_TILE_ZOOM } from '@shared/paths'
import type { PathTile, PlaceTileRequest, Result } from '@shared/types'
import { PathHeights } from '../../lib/pathHeights'
import {
  courseOf,
  groundAlong,
  joinLines,
  MAX_GAP,
  meetHeights,
  nearestLines,
  pathFocus,
  pathLevelAt,
  PATH_LEVELS,
  PATHS_MAX_AGL,
  pathsHeight,
  ribbon,
  RIBBON_STRIDE,
  type PathCourse,
  type PlanLine
} from '../../lib/paths'
import { RateLimiter, tileAt, tileKey, tilePosition, type TileCoord } from '../../lib/placeLabels'
import { appState } from '../../store/appStore'
import { LocalFrame, yieldToMain } from '../shadows/HeightField'
import { PATH_FS, PATH_VS } from './shaders'
import { forEachMesh, selectedTiles, type MeshTile } from './tileMeshes'

/** The lines are collected again when their focus has moved this share of their reach. */
const RECENTER = 0.25
const FRAME_REACH = 30000
const RETRY_MS = 30_000
/** Tiles for one place at most, nearest first: far north they are so small that the widest reach has over a thousand. */
const MAX_TILES = 200
const MAX_CACHED_TILES = 600
/** Requested at the same time, so the nearest arrive first on a slow connection and none time out waiting. */
const MAX_REQUESTS = 24
/** Tile requests per minute at most, a guard against runaway requests: from high up, one view takes over a hundred. */
const MAX_PER_MINUTE = 400
/** Points of lines at most, nearest lines first: cities have far more footpaths than anyone can read. */
const MAX_POINTS = 60_000
/** Reading heights pauses for input and rendering after this much work (ms). */
const SLICE_MS = 4
/** While tiles load, the heights on the new ones are read this often (ms). */
const READ_MS = 400
/** On the globe a height is read again once the camera has come this much closer: finer tiles have loaded. */
const CLOSER = 0.5
/** On the globe heights are read at every nth point of those `step` meters apart: every one nearby, one in 1 % of the distance farther out. */
const strideAt = (distance: number, step: number): number => Math.max(1, Math.min(MAX_GAP / 2, Math.round((distance * 0.01) / step)))

/** Bends are drawn as curves this close to the camera (meters); farther away the points are close enough. */
const FINE_WITHIN = 200

/** What lines were collected for. */
interface Area {
  /** Its focus in the frame (meters). */
  x: number
  y: number
  /** Index in PATH_LEVELS. */
  level: number
  /** How far out the lines are complete (meters). */
  reach: number
  /** Tiles that couldn't be loaded. */
  missing: number
}

/**
 * Footpaths and tracks from OpenStreetMap vector tiles, as smooth ribbons on the ground. Their
 * heights are read from the loaded surface while the camera rests, with the trees and roofs
 * modeled in it taken off (lib/paths.ts): painted onto that surface instead, a line climbs over
 * every crown. Trees in front show it more faintly; hills hide it.
 *
 * Waiting for all tiles in view to load would take ten seconds and more. So the lines first lie
 * on whatever tiles are on screen, and follow them as finer ones come in.
 *
 * Has to come after the trees in the scene's primitives, to be drawn over them.
 */
export class PathLayer {
  show = true
  private enabled = false
  private source = ''
  private frame: LocalFrame | null = null
  private area: Area | null = null
  /** What is being collected right now. */
  private loading: Pick<Area, 'x' | 'y' | 'level'> | null = null
  private retryAt = 0
  /** Nothing could be loaded: until the next try, nothing is asked for elsewhere either. */
  private blocked = false
  private readonly tiles = new Map<string, Promise<Result<PathTile>>>()
  private courses: PathCourse[] = []
  /** The surface heights read so far at the points of the courses. */
  private heights = new PathHeights([])
  /** The ground along each course, before they meet: estimated again where heights changed. */
  private grounds: Float64Array[] = []
  /** Tiles whose heights have been read. */
  private readTiles = new WeakSet<MeshTile>()
  private reading = false
  /** When heights were last read; -Infinity asks for it on the next frame. */
  private readAt = -Infinity
  /** The lines changed since they were last drawn. */
  private stale = false
  /** Where the camera was then: nearby, bends are drawn finer. */
  private readonly builtAt = new Cartesian2()
  private readonly limiter = new RateLimiter(MAX_PER_MINUTE, 60_000)
  private request = 0
  private run = 0
  private moving = false
  /** New vertices for the next frame, with the area they are for. */
  private pending: (ReturnType<typeof ribbon> & { area: Area }) | null = null
  private vertexArray: VertexArray | null = null
  private commands: DrawCommand[] = []
  private programs: ShaderProgram[] = []
  private readonly params = new Cartesian3()
  /** Focus and reach of the lines drawn: they fade out toward its edge. */
  private readonly drawnArea = new Cartesian3()
  private readonly cameraAt = new Cartesian2()
  private readonly modelMatrix = new Matrix4()
  private readonly removePreRender: () => void
  private destroyed = false

  constructor(
    private readonly scene: Scene,
    private readonly fetch: (request: PlaceTileRequest) => Promise<Result<PathTile>>,
    private readonly daylight: () => number,
    /** The 3D tiles, or null while the globe is the surface. */
    private readonly tileset: () => Cesium3DTileset | null,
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
    if (moving) this.run++
    else this.settled()
  }

  /** The camera rests, or the surface around it has loaded: read the heights that are new. */
  settled(): void {
    this.readAt = -Infinity
    this.scene.requestRender()
  }

  /** The surface changed between the 3D tiles and the globe. */
  surfaceChanged(): void {
    this.setCourses(this.courses)
    this.settled()
  }

  private setCourses(courses: PathCourse[]): void {
    this.run++
    this.courses = courses
    this.heights = new PathHeights(courses)
    this.grounds = courses.map((c) => new Float64Array(c.n).fill(NaN))
    this.readTiles = new WeakSet()
    this.stale = true
    this.readAt = -Infinity
  }

  private get visible(): boolean {
    const { camera, target } = appState()
    const agl = pathsHeight(camera, target)
    return this.enabled && !this.destroyed && this.scene.verticalExaggeration === 1 && (agl === null || agl <= PATHS_MAX_AGL)
  }

  /** Collects the lines in front of the camera when it has moved. Cheap when nothing changes. */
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
    // Both take work that would hold up frames while the camera moves.
    if (this.moving) return
    // The globe is only read once loaded, which settled() tells.
    const due = this.tileset() ? performance.now() - this.readAt >= READ_MS : this.readAt === -Infinity
    if (due && !this.reading && this.courses.length > 0) void this.read()
    const { area, loading } = this
    const view = this.viewed(at.x, at.y)
    const covers = (a: Pick<Area, 'x' | 'y' | 'level'>): boolean =>
      a.level === view.level && Math.hypot(view.x - a.x, view.y - a.y) <= PATH_LEVELS[a.level].reach * RECENTER
    if (loading && covers(loading)) return
    const moved = !area || !covers(area)
    if (performance.now() < this.retryAt && (this.blocked || !moved)) return
    if (moved) return void this.load(view.x, view.y, view.level)
    // Back where the lines are from already, before those for elsewhere arrived.
    if (loading) {
      this.request++
      this.loading = null
    }
    // Some of its tiles were missing.
    if (area.missing > 0) void this.load(area.x, area.y, area.level)
  }

  /** What the camera looks at from `x`, `y`, and the level for its height. */
  private viewed(x: number, y: number): Pick<Area, 'x' | 'y' | 'level'> {
    const { camera, target } = appState()
    const agl = pathsHeight(camera, target) ?? 0
    const level = pathLevelAt(agl, (this.loading ?? this.area)?.level ?? null)
    const { heading, pitch } = this.scene.camera
    const ahead = pathFocus(agl, pitch, PATH_LEVELS[level].reach)
    return { x: x + Math.sin(heading) * ahead, y: y + Math.cos(heading) * ahead, level }
  }

  /** Collects the lines around a place; takes over from a load still under way for another. */
  private async load(x: number, y: number, level: number): Promise<void> {
    const frame = this.frame!
    const { step } = PATH_LEVELS[level]
    const { wanted, reach } = this.tilesOver(frame, x, y, PATH_LEVELS[level].reach)
    const wait = this.limiter.wait(wanted.filter((t) => !this.tiles.has(tileKey(t))).length, performance.now())
    if (wait > 0) {
      this.blocked = true
      return this.retryIn(wait)
    }
    const id = ++this.request
    this.loading = { x, y, level }
    try {
      const tiles = await this.fetchAll(wanted, id)
      if (!tiles) return
      const missing = tiles.filter((t) => !t.ok).length
      this.blocked = missing === tiles.length
      if (missing > 0) this.retryIn(RETRY_MS)
      if (this.blocked) return
      const { area } = this
      // Trying again for missing tiles brought nothing new.
      if (area && area.x === x && area.y === y && area.level === level && area.missing === missing) return
      const lines: PlanLine[] = []
      let sliceStart = performance.now()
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
        if (performance.now() - sliceStart < SLICE_MS) continue
        await yieldToMain()
        if (id !== this.request) return
        sliceStart = performance.now()
      }
      const near = nearestLines(lines, x, y, reach, step, MAX_POINTS)
      await yieldToMain()
      if (id !== this.request) return
      const joined = joinLines(near.lines)
      await yieldToMain()
      if (id !== this.request) return
      const courses = joined.map((line) => courseOf(line, step)).filter((c) => c !== null)
      this.area = { x, y, level, reach: near.reach, missing }
      this.setCourses(courses)
      // The lines drawn so far stay until the new ones have heights.
      if (courses.length === 0) {
        this.pending = null
        this.dispose()
      }
      this.scene.requestRender()
    } finally {
      if (id === this.request) this.loading = null
    }
  }

  /** The tiles in this order, a few at a time; null once another load has taken over. */
  private async fetchAll(wanted: TileCoord[], id: number): Promise<Array<Result<PathTile>> | null> {
    const out: Array<Result<PathTile>> = new Array(wanted.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < wanted.length && id === this.request) {
        const k = next++
        out[k] = await this.tile(wanted[k])
      }
    }
    await Promise.all(Array.from({ length: MAX_REQUESTS }, worker))
    return id === this.request ? out : null
  }

  /** Asks for the lines again after this long (ms), even if nothing else draws a frame by then. */
  private retryIn(ms: number): void {
    this.retryAt = performance.now() + ms
    const id = this.request
    window.setTimeout(() => {
      if (id === this.request) this.scene.requestRender()
    }, ms + 50)
  }

  /** Reads the heights that are new, and draws the lines again if that changed them. */
  private async read(): Promise<void> {
    const run = ++this.run
    this.reading = true
    this.readAt = performance.now()
    try {
      const tileset = this.tileset()
      if (!(await (tileset ? this.readTileset(tileset, run) : this.readGlobe(run)))) return
      const { x, y } = this.cameraAt
      if (this.stale || this.heights.changed.size > 0 || Math.hypot(x - this.builtAt.x, y - this.builtAt.y) > FINE_WITHIN / 2) await this.build(run)
    } finally {
      this.reading = false
      // Asked for again meanwhile.
      if (this.readAt === -Infinity) this.scene.requestRender()
    }
  }

  /** Lets input and rendering through; false when the read should stop: the camera moves, or the lines are others. */
  private async pause(run: number): Promise<boolean> {
    await yieldToMain()
    return run === this.run
  }

  /** Reads the tiles on screen that haven't been yet. */
  private async readTileset(tileset: Cesium3DTileset, run: number): Promise<boolean> {
    const frame = this.frame!
    const { heights, readTiles } = this
    const centre = new Cartesian3()
    const toLocal = new Matrix4()
    let sliceStart = performance.now()
    for (const tile of [...selectedTiles(tileset)]) {
      if (readTiles.has(tile)) continue
      Matrix4.multiplyByPoint(frame.fixedToEnu, tile.boundingSphere.center, centre)
      const read =
        !heights.reaches(centre.x, centre.y, tile.boundingSphere.radius) ||
        forEachMesh(tile, (positions, indices, toFixed) => {
          Matrix4.multiply(frame.fixedToEnu, toFixed, toLocal)
          heights.readMesh(positions, indices, toLocal, frame.radius, tile.geometricError)
        })
      if (read) readTiles.add(tile)
      if (performance.now() - sliceStart < SLICE_MS) continue
      if (!(await this.pause(run))) return false
      sliceStart = performance.now()
    }
    return true
  }

  /** Reads the globe below the lines in view once it has loaded, nearest first. */
  private async readGlobe(run: number): Promise<boolean> {
    const frame = this.frame!
    const { heights } = this
    const area = this.area!
    const { step } = PATH_LEVELS[area.level]
    const { camera, globe } = this.scene
    if (!globe.tilesLoaded) return false
    const c = camera.positionCartographic
    const volume = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC)
    const ground = c.height - (appState().camera?.heightAgl ?? 0)
    const wanted: Array<{ course: number; point: number; x: number; y: number; distance: number }> = []
    const sphere = new BoundingSphere(new Cartesian3(), 40)
    this.courses.forEach((line, course) => {
      for (let point = 0; point < line.n; point++) {
        const x = line.x[point]
        const y = line.y[point]
        if (Math.hypot(x - area.x, y - area.y) > area.reach) continue
        const flat = Math.hypot(x - this.cameraAt.x, y - this.cameraAt.y)
        const distance = Math.hypot(flat, c.height - ground)
        if (point % strideAt(distance, step) !== 0 && point !== line.n - 1) continue
        if (distance > heights.errorAt(course, point) * CLOSER) continue
        // How high the place is isn't known yet: anywhere from well below to well above the ground here.
        sphere.radius = 40 + flat * 0.5
        Matrix4.multiplyByPoint(this.modelMatrix, new Cartesian3(x, y, ground - (x * x + y * y) / (2 * frame.radius)), sphere.center)
        if (volume.computeVisibility(sphere) !== Intersect.OUTSIDE) wanted.push({ course, point, x, y, distance })
      }
    })
    wanted.sort((a, b) => a.distance - b.distance)
    let sliceStart = performance.now()
    for (const { course, point, x, y, distance } of wanted) {
      const height = globe.getHeight(frame.toCartographic(x, y))
      if (height !== undefined) heights.set(course, point, height, distance)
      if (performance.now() - sliceStart < SLICE_MS) continue
      if (!(await this.pause(run))) return false
      sliceStart = performance.now()
    }
    return true
  }

  /** Lines on the ground from what has been read. */
  private async build(run: number): Promise<void> {
    const { courses, heights, grounds } = this
    const area = this.area!
    const { step } = PATH_LEVELS[area.level]
    let sliceStart = performance.now()
    for (const k of heights.changed) {
      grounds[k] = groundAlong(heights.surface[k], courses[k].bridge, step)
      heights.changed.delete(k)
      // What is done here stays; the rest follows when the camera rests again.
      this.stale = true
      if (performance.now() - sliceStart < SLICE_MS) continue
      if (!(await this.pause(run))) return
      sliceStart = performance.now()
    }
    const ground = grounds.map((g) => g.slice())
    meetHeights(courses, ground, step)
    if (!(await this.pause(run))) return
    const { x, y } = this.cameraAt
    const near = (px: number, py: number): boolean => area.level === 0 && Math.hypot(px - x, py - y) < FINE_WITHIN
    this.pending = { ...ribbon(courses, ground, this.frame!.radius, near), area }
    this.stale = false
    this.builtAt.x = x
    this.builtAt.y = y
    this.scene.requestRender()
  }

  update(frameState: CesiumFrameState): void {
    if (!this.show || !this.visible || !this.frame || !frameState.passes.render) return
    if (this.pending) {
      const { area } = this.pending
      this.upload(frameState.context, this.pending)
      Cartesian3.fromElements(area.x, area.y, area.reach, this.drawnArea)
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
          uniformMap: { u_path: () => this.params, u_pathArea: () => this.drawnArea },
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

  /** The tiles within `half` of a place, nearest first, and how far out they cover everything. */
  private tilesOver(frame: LocalFrame, cx: number, cy: number, half: number): { wanted: TileCoord[]; reach: number } {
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
    const columns = Math.max(...xs) - Math.min(...xs) + 1
    // Half a tile's diagonal; they are about square on the ground.
    const centre = frame.toCartographic(cx, cy)
    const size = (2 * Math.PI * frame.radius * Math.cos(centre.latitude)) / across
    const corner = size * Math.SQRT1_2
    const at = tilePosition(PATH_TILE_ZOOM, { latitude: (centre.latitude * 180) / Math.PI, longitude: (centre.longitude * 180) / Math.PI })
    const found: Array<{ tile: TileCoord; distance: number }> = []
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
      for (let i = 0; i < columns; i++) {
        const x = (x0 + Math.min(...xs) + i + across) % across
        const dx = ((x + 0.5 - at.x + across * 1.5) % across) - across / 2
        const distance = Math.hypot(dx, y + 0.5 - at.y) * size - corner
        if (distance < half) found.push({ tile: { z: PATH_TILE_ZOOM, x, y }, distance })
      }
    }
    found.sort((a, b) => a.distance - b.distance)
    return { wanted: found.slice(0, MAX_TILES).map((t) => t.tile), reach: found[MAX_TILES]?.distance ?? half }
  }

  private tile(t: TileCoord): Promise<Result<PathTile>> {
    const key = tileKey(t)
    const known = this.tiles.get(key)
    if (known) return known
    const { source } = this
    this.limiter.record(1, performance.now())
    const job = this.fetch({ source, ...t }).catch((): Result<PathTile> => ({ ok: false, error: { status: 'error', message: 'Paths could not be loaded.' } }))
    this.tiles.set(key, job)
    if (this.tiles.size > MAX_CACHED_TILES) this.tiles.delete(this.tiles.keys().next().value!)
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
    this.area = null
    this.loading = null
    this.retryAt = 0
    this.blocked = false
    this.setCourses([])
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
    this.reset()
    this.destroyed = true
    this.removePreRender()
    for (const p of this.programs) p.destroy()
  }
}
