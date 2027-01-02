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
import { PathHeights } from '../../lib/pathHeights'
import { groundAlong, levelGround, MAX_GAP, meetHeights, meetings, ribbon, RIBBON_STRIDE, type Meeting, type PathCourse } from '../../lib/paths'
import { appState } from '../../store/appStore'
import { LocalFrame, yieldToMain } from '../shadows/HeightField'
import { PATH_FS, PATH_VS } from './shaders'
import { forEachMesh, selectedTiles, type MeshTile } from './tileMeshes'

/** Reading heights pauses for input and rendering after this much work (ms). */
export const SLICE_MS = 4
/** While tiles load, the heights on the new ones are read this often (ms). */
const READ_MS = 400
/** On the globe a height is read again once the camera has come this much closer: finer tiles have loaded. */
const CLOSER = 0.5
/** On the globe heights are read at every nth point of those `step` meters apart: every one nearby, one in 1 % of the distance farther out. */
const strideAt = (distance: number, step: number): number => Math.max(1, Math.min(MAX_GAP / 2, Math.round((distance * 0.01) / step)))

/** Bends are drawn as curves this close to the camera (meters); farther away the points are close enough. */
const FINE_WITHIN = 200

/** What lines were collected for. */
export interface LineArea {
  /** What they are centred on in the frame (meters). */
  x: number
  y: number
  /** How far out the lines are complete (meters). */
  reach: number
  /** Distance between the points of the courses (meters). */
  step: number
  /** Drawn with curves near the camera. */
  fine: boolean
}

/** New vertices for the next frame, with the area they are for. */
type Vertices<A> = ReturnType<typeof ribbon> & { area: A; toFixed: Matrix4 }

/** What sets the lines of a layer apart: for the shaders in shaders.ts. */
export interface LineLook {
  defines: string[]
  uniforms: Record<string, () => unknown>
}

/**
 * Lines as smooth ribbons on the ground. Their heights are read from the loaded surface while the
 * camera rests, with the trees and roofs modeled in it taken off (lib/paths.ts): painted onto that
 * surface instead, a line climbs over every crown. Trees in front show it more faintly; hills
 * hide it.
 *
 * Waiting for all tiles in view to load would take ten seconds and more. So the lines first lie
 * on whatever tiles are on screen, and follow them as finer ones come in.
 *
 * Has to come after the trees in the scene's primitives, to be drawn over them.
 */
export abstract class GroundLines<A extends LineArea = LineArea> {
  show = true
  protected frame: LocalFrame | null = null
  protected area: A | null = null
  protected courses: PathCourse[] = []
  /** The surface heights read so far at the points of the courses. */
  private heights = new PathHeights([])
  /** The ground along each course by its own heights alone: estimated again where they changed. */
  private grounds: Float64Array[] = []
  /** Where the courses meet; null until it is needed. */
  private met: Meeting[] | null = null
  /** Tiles whose heights have been read. */
  private readTiles = new WeakSet<MeshTile>()
  private reading = false
  /** When heights were last read; -Infinity asks for it on the next frame. */
  private readAt = -Infinity
  /** The lines changed since they were last drawn. */
  private stale = false
  /** Where the camera was then: nearby, bends are drawn finer. */
  private readonly builtAt = new Cartesian2()
  private run = 0
  private moving = false
  protected pending: Vertices<A> | null = null
  private vertexArray: VertexArray | null = null
  private commands: DrawCommand[] = []
  private programs: ShaderProgram[] = []
  private readonly params = new Cartesian3()
  /** Focus and reach of the lines drawn: they fade out toward its edge. */
  private readonly drawnArea = new Cartesian3()
  private readonly cameraAt = new Cartesian2()
  private readonly removePreRender: () => void
  protected destroyed = false
  protected readonly look: LineLook = { defines: [], uniforms: {} }
  /** The number the shader picks a course's look by; lib/paths.ts has the one for footpaths and tracks. */
  protected readonly mark: ((course: PathCourse, index: number) => number) | undefined = undefined

  constructor(
    protected readonly scene: Scene,
    private readonly daylight: () => number,
    /** The 3D tiles, or null while the globe is the surface. */
    private readonly tileset: () => Cesium3DTileset | null
  ) {
    this.removePreRender = scene.preRender.addEventListener(() => this.follow())
  }

  /** Whether lines are drawn at all right now. */
  protected abstract get visible(): boolean
  /** How far from the frame's origin the camera may go (meters). */
  protected abstract get frameReach(): number
  /** Called on every frame while the camera rests at `x`, `y`: collects the lines there when they are others than those of `area`. */
  protected abstract collect(x: number, y: number): void
  /** The camera has left the frame: everything is collected again in a new one. */
  protected abstract leaveFrame(): void
  /** Fills in ground that hasn't been read (NaN) where it is known otherwise. */
  protected complete(_ground: Float64Array[], _step: number): void {}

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

  protected setCourses(courses: PathCourse[]): void {
    this.run++
    this.courses = courses
    this.heights = new PathHeights(courses)
    this.grounds = courses.map((c) => new Float64Array(c.n).fill(NaN))
    this.met = null
    this.readTiles = new WeakSet()
    this.stale = true
    this.readAt = -Infinity
  }

  /** Cheap when nothing changes. */
  private follow(): void {
    if (!this.visible) return
    const { camera } = this.scene
    const c = camera.positionCartographic
    if (this.frame) {
      const p = this.frame.toLocal(c.longitude, c.latitude)
      if (Math.hypot(p.x, p.y) > this.frameReach) this.leaveFrame()
    }
    this.frame ??= new LocalFrame(c.longitude, c.latitude)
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
    this.collect(at.x, at.y)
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
    const { step } = area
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
        Matrix4.multiplyByPoint(frame.enuToFixed, new Cartesian3(x, y, ground - (x * x + y * y) / (2 * frame.radius)), sphere.center)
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
    const { step } = area
    let sliceStart = performance.now()
    for (const k of heights.changed) {
      grounds[k] = groundAlong(heights.surface[k], courses[k].bridge, step, heights.errors[k])
      heights.changed.delete(k)
      // What is done here stays; the rest follows when the camera rests again.
      this.stale = true
      if (performance.now() - sliceStart < SLICE_MS) continue
      if (!(await this.pause(run))) return
      sliceStart = performance.now()
    }
    if (!this.met) {
      this.met = meetings(courses, step)
      if (!(await this.pause(run))) return
    }
    const ground = grounds.map((g) => g.slice())
    levelGround(courses, ground, step, this.met, heights.errors)
    if (!(await this.pause(run))) return
    this.complete(ground, step)
    meetHeights(courses, ground, step, this.met)
    if (!(await this.pause(run))) return
    const { x, y } = this.cameraAt
    const near = (px: number, py: number): boolean => area.fine && Math.hypot(px - x, py - y) < FINE_WITHIN
    this.pending = { ...ribbon(courses, ground, this.frame!.radius, near, this.mark), area, toFixed: this.frame!.enuToFixed }
    this.stale = false
    this.builtAt.x = x
    this.builtAt.y = y
    this.scene.requestRender()
  }

  update(frameState: CesiumFrameState): void {
    if (!this.show || !this.visible || !frameState.passes.render) return
    if (this.pending) {
      const { area } = this.pending
      this.upload(frameState.context, this.pending)
      Cartesian3.fromElements(area.x, area.y, area.reach, this.drawnArea)
      this.pending = null
    }
    frameState.commandList.push(...this.commands)
  }

  private upload(context: CesiumContext, { vertices, indices, toFixed }: Vertices<A>): void {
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
      this.programs = [this.look.defines, [...this.look.defines, 'PATH_HIDDEN']].map((defines) =>
        ShaderProgram.fromCache({
          context,
          vertexShaderSource: new ShaderSource({ sources: [PATH_VS], defines: this.look.defines }),
          fragmentShaderSource: new ShaderSource({ sources: [PATH_FS], defines }),
          attributeLocations: { a_position: 0, a_direction: 1, a_side: 2 }
        })
      )
    }
    const boundingVolume = BoundingSphere.transform(BoundingSphere.fromVertices(vertices as unknown as number[], Cartesian3.ZERO, RIBBON_STRIDE), toFixed)
    this.commands = [DepthFunction.LESS_OR_EQUAL, DepthFunction.GREATER].map(
      (func, i) =>
        new DrawCommand({
          vertexArray: this.vertexArray,
          primitiveType: PrimitiveType.TRIANGLES,
          count: indices.length,
          renderState: RenderState.fromCache({ depthTest: { enabled: true, func }, depthMask: false, cull: { enabled: false }, blending: BlendingState.ALPHA_BLEND }),
          shaderProgram: this.programs[i],
          uniformMap: { u_path: () => this.params, u_pathArea: () => this.drawnArea, ...this.look.uniforms },
          modelMatrix: toFixed,
          boundingVolume,
          cull: true,
          pass: Pass.OPAQUE,
          castShadows: false,
          receiveShadows: false,
          owner: this
        })
    )
  }

  /** Forgets the lines, and the frame they are in; those drawn stay. */
  protected forget(): void {
    this.frame = null
    this.area = null
    this.pending = null
    this.setCourses([])
  }

  protected dispose(): void {
    // The vertex array owns its buffers.
    this.vertexArray?.destroy()
    this.vertexArray = null
    this.commands = []
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.forget()
    this.dispose()
    this.destroyed = true
    this.removePreRender()
    for (const p of this.programs) p.destroy()
  }
}
