import {
  BoundingSphere,
  Buffer,
  BufferUsage,
  Cartesian3,
  Cartesian4,
  ComponentDatatype,
  DrawCommand,
  IndexDatatype,
  Intersect,
  Matrix4,
  Pass,
  PixelDatatype,
  PixelFormat,
  PrimitiveType,
  RenderState,
  Sampler,
  ShaderProgram,
  Texture,
  TextureMagnificationFilter,
  TextureMinificationFilter,
  VertexArray,
  type Cartographic,
  type CesiumContext,
  type CesiumFrameState,
  type PerspectiveFrustum,
  type Scene,
  type TerrainProvider
} from 'cesium'
import { MIN_STRUCTURE } from '@shared/surface'
import { holeFor, MIN_TREE, treeTriangles } from '../../lib/canopy'
import { snap } from '../../lib/terrainShadow'
import { applyVerdicts, BLOCK_CELLS, BUMP_REACH, judgeBlocks, probeCells, type BlockProbes, type BlockVerdict, type Probe } from '../../lib/treeCoverage'
import { treesAhead, type TreesAhead } from '../../lib/treesAhead'
import { appState } from '../../store/appStore'
import { HeightField, LocalFrame, yieldToMain } from '../shadows/HeightField'
import type { ShadowBinding } from '../shadows/ShadowCompute'
import { RECEIVER_UNIFORMS } from '../TerrainShadows'
import { SHADOW_TINT } from '../TilesetManager'
import { CanopyField } from './CanopyField'
import { TREE_FS, TREE_VS } from './shaders'

/**
 * Nested grids around the camera, fine → coarse: ~3 m cells to 750 m, ~12 m to 3 km. Farther
 * trees hardly change what a view shows, and would hide the photo of the hillsides they are on.
 */
export const TREE_LEVELS: ReadonlyArray<{ half: number; n: number }> = [
  { half: 750, n: 512 },
  { half: 3000, n: 512 }
]
/** How far from the camera trees are drawn (meters). */
export const TREES_REACH = TREE_LEVELS[TREE_LEVELS.length - 1].half
/** Above this height over the ground (meters) no trees are drawn. */
export const TREES_MAX_AGL = 2000
/** A level re-centres when the camera has moved this fraction of its half-width from its centre. */
const RECENTER = 0.25
/** Checking the tiles for trees pauses for input and rendering after this much work (ms). */
const PROBE_SLICE_MS = 3
/** After the camera stops, full detail is asked for again within this time (ms). */
const SETTLE_MS = 500
/** A block is checked again once the camera has come this much closer: finer tiles have loaded. */
const PROBE_CLOSER = 0.5
/**
 * Tiles are read for trees only where they may be off by at most this (meters). Coarser ones are
 * smooth even where Google modeled a forest: at 15 m its bumps still show, by 30 m they are gone.
 */
const PROBE_MAX_ERROR = 15
/** A level whose trees or laser scan failed to load is asked for again after this long (ms). */
const RETRY_MS = 30_000
/** How often the trees in the way are looked for while the camera moves (ms). */
const AHEAD_INTERVAL_MS = 200
/** The frame itself is replaced when the camera is this far from its origin (meters). */
const FRAME_REACH = 30000

/** A distance to show: exact to about a tenth, so it doesn't flicker while walking. */
const roundTo = (meters: number): number => (meters < 20 ? Math.round(meters) : meters < 100 ? Math.round(meters / 5) * 5 : Math.round(meters / 20) * 20)

interface Level {
  cx: number
  cy: number
  half: number
  n: number
  /** Terrain heights, and everything that stands on them, drawn or not (n × n). */
  terrain: Float32Array
  source: Float32Array
  /** What is drawn: (ground, what stands on it) pairs: > 0 trees, < 0 a building, 0 open ground. */
  data: Float32Array
  canopy: Float32Array
  /** `data` changed since the texture was filled. */
  stale: boolean
  minHeight: number
  maxHeight: number
  texture?: Texture
  vertexArray?: unknown
  indexBuffer?: Buffer
  count: number
  command?: DrawCommand
  /** Index buffer must be rebuilt (new data, or the finer level moved). */
  dirty: boolean
}

interface KnownBlock extends BlockProbes {
  /** How far the camera was. */
  distance: number
  /** Some of its probes were out of view, or on tiles too coarse to tell. */
  partial: boolean
}

/**
 * Trees (and, in Tyrol, buildings) where the photorealistic tiles are flat, as a mesh: Cesium World Terrain heights plus what stands on
 * them (CanopyField: Meta / WRI CHMv2, Land Tirol's laser scan), on two nested grids that
 * follow a low camera. Only cells with something on them are drawn; they cast shadow-map
 * shadows and receive the heightmap terrain shadows. Nothing is drawn in pick passes, so
 * ground sampling (eye level, flights) stands on the terrain and tiles, not on the trees.
 *
 * Google's tiles have modeled trees in some regions. While the camera rests, probe() reads
 * the loaded tiles at some of the trees (lib/treeCoverage.ts): blocks where they are bumpy
 * already have the trees and stay empty, and the others are lifted onto the tiles' ground. Nothing is drawn over the tiles before that is known.
 */
export class TreeLayer {
  show = true
  private enabled = false
  private frame: LocalFrame | null = null
  private readonly levels: Array<Level | null> = TREE_LEVELS.map(() => null)
  private readonly loading = TREE_LEVELS.map(() => false)
  /** When to ask again for a level's data that failed to load, and whether trees are missing until then. */
  private readonly retryAt = TREE_LEVELS.map(() => Infinity)
  private readonly failed = TREE_LEVELS.map(() => false)
  private request = 0
  /** What was found in each block, per level, by its position in the frame. */
  private readonly probed = TREE_LEVELS.map(() => new Map<string, KnownBlock>())
  private probeRun = 0
  private moving = false
  private aheadAt = 0
  private settleTimer: number | null = null
  private program: ShaderProgram | undefined
  private readonly vertexBuffers = new Map<number, Buffer>()
  private readonly renderState = RenderState.fromCache({ depthTest: { enabled: true }, depthMask: true, cull: { enabled: false } })
  private readonly modelMatrix = new Matrix4()
  private readonly invR = { value: 1 / 6371000 }
  private readonly removePreRender: () => void
  private destroyed = false

  constructor(
    private readonly scene: Scene,
    private readonly getProvider: () => TerrainProvider | null,
    private readonly shadows: ShadowBinding,
    private readonly daylight: () => number,
    /** Height of the loaded 3D tiles at a place (radians); null while they aren't what is drawn. */
    private readonly tileHeight: () => ((position: Cartographic) => number | undefined) | null,
    /** Whether the tiles in view have loaded in full detail. */
    private readonly tilesLoaded: () => boolean,
    /** How many pixels the tiles may be off by on screen (their maximum screen-space error). */
    private readonly tileError: () => number,
    /** Whether a ridge hides a place from the camera: the tiles stay coarse there. */
    private readonly hidden: (position: Cartesian3) => boolean
  ) {
    this.removePreRender = scene.preRender.addEventListener(() => this.follow())
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return
    this.enabled = enabled
    if (!enabled) this.reset('off')
    else this.follow()
    this.scene.requestRender()
  }

  setMoving(moving: boolean): void {
    this.moving = moving
    if (this.settleTimer !== null) window.clearTimeout(this.settleTimer)
    this.settleTimer = null
    if (moving) this.probeRun++
    // Tiles that were already loaded come into view without any loading to report.
    else this.settleTimer = window.setTimeout(() => this.settled(), SETTLE_MS)
  }

  /** The camera rests and the tiles around it have loaded: check where they have trees. */
  settled(): void {
    this.updateAhead()
    void this.probe()
  }

  /** The surface under the trees changed between the 3D tiles and the globe. */
  surfaceChanged(): void {
    for (const known of this.probed) known.clear()
    this.levels.forEach((l, k) => l && this.apply(k, l))
    this.settled()
  }

  /** Re-centres or (re)loads levels when the camera has moved. Cheap when nothing changes. */
  private follow(): void {
    if (!this.enabled || this.destroyed) return
    // Unknown height above ground (no surface under the camera sampled yet) doesn't hide them.
    const agl = appState().camera?.heightAgl ?? null
    if ((agl !== null && agl > TREES_MAX_AGL) || this.scene.verticalExaggeration !== 1) {
      if (this.frame || appState().trees !== 'far') this.reset('far')
      return
    }
    const provider = this.getProvider()
    if (!provider) {
      if (appState().trees !== 'no-terrain') this.reset('no-terrain')
      return
    }
    const c = this.scene.camera.positionCartographic
    if (this.frame) {
      const p = this.frame.toLocal(c.longitude, c.latitude)
      if (Math.hypot(p.x, p.y) > FRAME_REACH) this.reset('loading')
    }
    if (!this.frame) {
      this.frame = new LocalFrame(c.longitude, c.latitude)
      this.invR.value = 1 / this.frame.radius
      Matrix4.clone(this.frame.enuToFixed, this.modelMatrix)
    }
    const at = this.frame.toLocal(c.longitude, c.latitude)
    for (let k = 0; k < TREE_LEVELS.length; k++) {
      if (this.loading[k]) continue
      const l = this.levels[k]
      const { half } = TREE_LEVELS[k]
      const wanted = !l || Math.hypot(at.x - l.cx, at.y - l.cy) > half * RECENTER
      // After a failure nothing is asked for until the next try, however far the camera moves.
      if (performance.now() < this.retryAt[k] && (this.failed[k] || !wanted)) continue
      void this.load(k, provider, at.x, at.y)
    }
    this.publish()
    if (performance.now() - this.aheadAt >= AHEAD_INTERVAL_MS) this.updateAhead()
  }

  private async load(k: number, provider: TerrainProvider, x: number, y: number): Promise<void> {
    const frame = this.frame!
    const id = this.request
    const cancelled = () => id !== this.request
    const { half, n } = TREE_LEVELS[k]
    const cell = (2 * half) / n
    // Snapped to whole blocks, so a re-centred grid keeps its sample phase (no shimmering) and
    // what is known about its blocks.
    const cx = snap(x, cell * BLOCK_CELLS)
    const cy = snap(y, cell * BLOCK_CELLS)
    this.loading[k] = true
    this.publish()
    try {
      const [terrain, canopy] = await Promise.all([
        HeightField.for(provider).loadLevel(frame, cx, cy, half, n, null, cancelled).catch(() => null),
        CanopyField.shared.load(frame, cx, cy, half, n, cancelled).catch(() => null)
      ])
      if (cancelled()) return
      this.failed[k] = !terrain || !canopy || canopy.missing
      this.retryAt[k] = terrain && canopy?.complete ? Infinity : performance.now() + RETRY_MS
      if (!terrain || !canopy) return
      const trees = canopy.heights
      let minHeight = Infinity
      let maxHeight = -Infinity
      for (let i = 0; i < n * n; i++) {
        const v = trees[i]
        const t = v >= MIN_TREE || -v >= MIN_STRUCTURE ? v : 0
        trees[i] = t
        minHeight = Math.min(minHeight, terrain.heights[i] - 3)
        maxHeight = Math.max(maxHeight, terrain.heights[i] + Math.abs(t))
      }
      this.dispose(this.levels[k])
      const level: Level = {
        cx, cy, half, n,
        terrain: terrain.heights,
        source: trees,
        data: new Float32Array(2 * n * n),
        canopy: new Float32Array(n * n),
        minHeight, maxHeight,
        count: 0,
        dirty: true,
        stale: true
      }
      this.apply(k, level)
      this.levels[k] = level
      // The next coarser level draws around this one: its hole moved.
      const coarser = this.levels[k + 1]
      if (coarser) coarser.dirty = true
      this.scene.requestRender()
      if (!this.moving) void this.probe()
    } finally {
      if (!cancelled()) this.loading[k] = false
      this.publish()
    }
  }

  /** Key of a level's block: where it is in the frame, whatever the level is centred on. */
  private blockKey(l: Level, bi: number, bj: number): string {
    const size = (2 * l.half * BLOCK_CELLS) / l.n
    return `${Math.round((l.cx - l.half) / size) + bi},${Math.round((l.cy - l.half) / size) + bj}`
  }

  /** Fills what the level draws from its data and what is known about the tiles. */
  private apply(k: number, l: Level): void {
    const size = l.n / BLOCK_CELLS
    const flat = { draw: true, offset: 0 }
    let verdicts: BlockVerdict[] = Array.from({ length: size * size }, () => flat)
    if (this.tileHeight()) {
      const known = this.probed[k]
      verdicts = judgeBlocks(Array.from({ length: size * size }, (_, b) => known.get(this.blockKey(l, b % size, Math.floor(b / size))) ?? null), size)
    }
    applyVerdicts(l.terrain, l.source, l.n, verdicts, l.data, l.canopy)
    l.stale = true
    l.dirty = true
  }

  /** Reads the loaded tiles at some trees and open spots of each visible block. */
  private async probe(): Promise<void> {
    const run = ++this.probeRun
    const { frame } = this
    const heightOf = this.tileHeight()
    // Coarse tiles have lower trees, or none: settled() comes back once they are refined.
    if (!this.enabled || !frame || !heightOf || this.moving || !this.tilesLoaded()) return
    const { camera } = this.scene
    const c = camera.positionCartographic
    const at = frame.toLocal(c.longitude, c.latitude)
    const volume = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC)
    // How far from the camera the tiles are fine enough.
    const pixel = (2 * Math.tan((camera.frustum as PerspectiveFrustum).fovy! / 2) * this.scene.pixelRatio) / this.scene.drawingBufferHeight
    const reach = PROBE_MAX_ERROR / (this.tileError() * pixel)
    let sliceStart = performance.now()
    for (let k = 0; k < this.levels.length; k++) {
      const l = this.levels[k]
      if (!l) continue
      const size = l.n / BLOCK_CELLS
      const cell = (2 * l.half) / l.n
      const span = cell * BLOCK_CELLS
      const known = this.probed[k]
      let changed = false
      for (let b = 0; b < size * size; b++) {
        const bi = b % size
        const bj = Math.floor(b / size)
        const x = l.cx - l.half + (bi + 0.5) * span
        const y = l.cy - l.half + (bj + 0.5) * span
        const distance = Math.max(span, Math.hypot(x - at.x, y - at.y))
        const key = this.blockKey(l, bi, bj)
        const before = known.get(key)
        const closer = !before || distance <= before.distance * PROBE_CLOSER
        if (!closer && !before.partial) continue
        const ground = l.terrain[(bj * BLOCK_CELLS + BLOCK_CELLS / 2) * l.n + bi * BLOCK_CELLS + BLOCK_CELLS / 2]
        const centre = Matrix4.multiplyByPoint(this.modelMatrix, new Cartesian3(x, y, ground - (x * x + y * y) / (2 * frame.radius)), new Cartesian3())
        // Only tiles in view are loaded well enough to judge.
        if (volume.computeVisibility(new BoundingSphere(centre, span)) === Intersect.OUTSIDE) continue
        const probes: Probe[] = []
        let partial = false
        for (const cellAt of probeCells(l.source, l.n, bi, bj)) {
          const terrain = l.terrain[cellAt.j * l.n + cellAt.i]
          const px = l.cx - l.half + (cellAt.i + 0.5) * cell
          const py = l.cy - l.half + (cellAt.j + 0.5) * cell
          if (Math.hypot(px - at.x, py - at.y, c.height - terrain) > reach) {
            partial = true
            continue
          }
          const place = frame.toCartographic(px, py)
          const read = (east: number): number | undefined => {
            const p = east === 0 ? place : frame.toCartographic(px + east, py)
            // Cesium casts toward the earth's center, which is off the vertical: start at the ground.
            p.height = terrain
            return heightOf(p)
          }
          const h = read(0)
          if (h === undefined) continue
          // Beside the view and behind a ridge the tiles are coarse, and smooth even where they have trees.
          const seen = Cartesian3.fromRadians(place.longitude, place.latitude, h)
          if (volume.computeVisibility(new BoundingSphere(seen, 2 * BUMP_REACH)) !== Intersect.INSIDE || this.hidden(seen)) {
            partial = true
            continue
          }
          const west = cellAt.height > 0 ? read(-BUMP_REACH) : undefined
          const east = west !== undefined ? read(BUMP_REACH) : undefined
          probes.push({ above: h - terrain, bump: west !== undefined && east !== undefined ? Math.abs(h - (west + east) / 2) : null })
        }
        // Seen in part again: only worth it when it shows more than before.
        if (probes.length > 0 && (closer || probes.length > before.probes.length)) {
          known.set(key, { probes, distance, partial })
          changed = true
        }
        if (performance.now() - sliceStart >= PROBE_SLICE_MS) {
          await yieldToMain()
          // Moved on, or replaced: what was found is kept for the next run.
          if (run !== this.probeRun || this.levels[k] !== l || !this.tilesLoaded()) {
            if (changed && this.levels[k] === l) this.redraw(k, l)
            return
          }
          sliceStart = performance.now()
        }
      }
      if (changed) this.redraw(k, l)
    }
    this.updateAhead()
  }

  private redraw(k: number, l: Level): void {
    this.apply(k, l)
    this.scene.requestRender()
  }

  /** Whether drawn trees stand in the way of an eye-level view, for the note about it. */
  private updateAhead(): void {
    this.aheadAt = performance.now()
    let ahead: TreesAhead | null = null
    const { frame } = this
    if (this.enabled && frame && appState().eyeLevel) {
      const { camera } = this.scene
      const c = camera.positionCartographic
      const p = frame.toLocal(c.longitude, c.latitude)
      const { fov, aspectRatio } = camera.frustum as PerspectiveFrustum
      const horizontal = (aspectRatio ?? 1) > 1 ? fov! : 2 * Math.atan(Math.tan(fov! / 2) * (aspectRatio ?? 1))
      ahead = treesAhead({ x: p.x, y: p.y, height: c.height, heading: camera.heading, pitch: camera.pitch, fov: horizontal }, (x, y) => this.sample(x, y))
    }
    const before = appState().treesAhead
    const rounded = ahead && { distance: roundTo(ahead.distance), height: Math.round(ahead.height) }
    if (before?.distance !== rounded?.distance || before?.height !== rounded?.height) appState().set({ treesAhead: rounded })
  }

  /** The finest level's ground and trees at a place in the frame. */
  private sample(x: number, y: number): { ground: number; tree: number } | null {
    for (const l of this.levels) {
      if (!l) continue
      const cell = (2 * l.half) / l.n
      const i = Math.floor((x - l.cx + l.half) / cell)
      const j = Math.floor((y - l.cy + l.half) / cell)
      if (i < 0 || j < 0 || i >= l.n || j >= l.n) continue
      const k = j * l.n + i
      return { ground: l.data[2 * k], tree: Math.max(0, l.canopy[k]) }
    }
    return null
  }

  private publish(): void {
    const status = this.failed.some(Boolean) ? 'unavailable' : this.loading.some(Boolean) || this.levels.includes(null) ? 'loading' : 'ready'
    if (appState().trees !== status) appState().set({ trees: status })
  }

  private reset(status: 'off' | 'far' | 'no-terrain' | 'loading'): void {
    this.request++
    this.probeRun++
    this.frame = null
    for (const known of this.probed) known.clear()
    for (let k = 0; k < this.levels.length; k++) {
      this.dispose(this.levels[k])
      this.levels[k] = null
      this.loading[k] = false
      this.failed[k] = false
      this.retryAt[k] = Infinity
    }
    if (appState().trees !== status || appState().treesAhead) appState().set({ trees: status, treesAhead: null })
    this.scene.requestRender()
  }

  update(frameState: CesiumFrameState): void {
    if (this.destroyed || !this.show || !this.enabled || !frameState.passes.render || !this.frame) return
    const context = frameState.context
    for (let k = 0; k < this.levels.length; k++) {
      const l = this.levels[k]
      if (!l) continue
      if (l.stale) this.upload(context, l)
      if (l.dirty) this.buildIndices(context, k, l)
      if (l.count > 0 && l.command) frameState.commandList.push(l.command)
    }
  }

  private upload(context: CesiumContext, l: Level): void {
    l.stale = false
    if (l.texture) {
      l.texture.copyFrom({ source: { arrayBufferView: l.data, width: l.n, height: l.n } })
      return
    }
    l.texture = new Texture({
      context,
      width: l.n,
      height: l.n,
      pixelFormat: PixelFormat.RG,
      pixelDatatype: PixelDatatype.FLOAT,
      source: { arrayBufferView: l.data, width: l.n, height: l.n },
      flipY: false,
      sampler: new Sampler({ minificationFilter: TextureMinificationFilter.NEAREST, magnificationFilter: TextureMagnificationFilter.NEAREST })
    })
  }

  private buildIndices(context: CesiumContext, k: number, l: Level): void {
    l.dirty = false
    const finer = this.levels[k - 1]
    const hole = finer ? holeFor(l, finer) : null
    l.command = undefined
    const indices = treeTriangles(l.canopy, l.n, hole)
    ;(l.vertexArray as { destroy(): void } | undefined)?.destroy()
    l.vertexArray = undefined
    l.count = indices.length
    if (indices.length === 0) return
    l.indexBuffer = Buffer.createIndexBuffer({ context, typedArray: indices, usage: BufferUsage.STATIC_DRAW, indexDatatype: IndexDatatype.UNSIGNED_INT })
    l.vertexArray = new VertexArray({
      context,
      attributes: [{ index: 0, vertexBuffer: this.vertexBuffer(context, l.n), componentsPerAttribute: 2, componentDatatype: ComponentDatatype.FLOAT }],
      indexBuffer: l.indexBuffer
    })
    const program = this.shaderProgram(context)
    const rect = new Cartesian4(l.cx - l.half, l.cy - l.half, (2 * l.half) / l.n, l.n)
    const centre = Matrix4.multiplyByPoint(this.modelMatrix, new Cartesian3(l.cx, l.cy, (l.minHeight + l.maxHeight) / 2), new Cartesian3())
    const radius = Math.SQRT2 * l.half + (l.maxHeight - l.minHeight) / 2 + (l.half * l.half) / 6371000
    const fallback = () => context.defaultTexture
    const s = this.shadows
    const uniformMap: Record<string, () => unknown> = {
      u_treeHeights: () => l.texture,
      u_treeRect: () => rect,
      u_treeInvR: () => this.invR.value,
      u_treeDaylight: () => this.daylight(),
      u_treeShadowTint: () => SHADOW_TINT,
      [RECEIVER_UNIFORMS.params]: () => s.params,
      [RECEIVER_UNIFORMS.eyeToLocal]: () => s.eyeToLocal,
      [RECEIVER_UNIFORMS.exaggeration]: () => s.exaggeration
    }
    RECEIVER_UNIFORMS.masks.forEach((name, i) => (uniformMap[name] = () => s.masks[i] ?? fallback()))
    RECEIVER_UNIFORMS.rects.forEach((name, i) => (uniformMap[name] = () => s.rects[i]))
    l.command = new DrawCommand({
      vertexArray: l.vertexArray,
      primitiveType: PrimitiveType.TRIANGLES,
      renderState: this.renderState,
      shaderProgram: program,
      uniformMap,
      modelMatrix: this.modelMatrix,
      boundingVolume: new BoundingSphere(centre, radius),
      cull: true,
      pass: Pass.OPAQUE,
      count: indices.length,
      castShadows: true,
      receiveShadows: false,
      owner: this
    })
  }

  private vertexBuffer(context: CesiumContext, n: number): Buffer {
    let b = this.vertexBuffers.get(n)
    if (!b) {
      const ij = new Float32Array(2 * n * n)
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          ij[2 * (j * n + i)] = i
          ij[2 * (j * n + i) + 1] = j
        }
      }
      b = Buffer.createVertexBuffer({ context, typedArray: ij, usage: BufferUsage.STATIC_DRAW })
      // Shared by every level's vertex array: destroying one must leave it alone.
      b.vertexArrayDestroyable = false
      this.vertexBuffers.set(n, b)
    }
    return b
  }

  private shaderProgram(context: CesiumContext): ShaderProgram {
    this.program ??= ShaderProgram.fromCache({ context, vertexShaderSource: TREE_VS, fragmentShaderSource: TREE_FS, attributeLocations: { a_ij: 0 } })
    return this.program
  }

  private dispose(l: Level | null): void {
    if (!l) return
    l.texture?.destroy()
    // The vertex array owns the index buffer (not the shared vertex buffer: see vertexBuffer()).
    ;(l.vertexArray as { destroy(): void } | undefined)?.destroy()
    l.texture = undefined
    l.vertexArray = undefined
    l.command = undefined
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.setMoving(true)
    this.destroyed = true
    this.request++
    this.probeRun++
    this.removePreRender()
    for (const l of this.levels) this.dispose(l)
    for (const b of this.vertexBuffers.values()) b.destroy()
    this.vertexBuffers.clear()
    this.program?.destroy()
  }
}
