import { Cesium3DTile, SceneMode, type Camera, type CesiumFrameState, type CullingVolume, type Matrix4, type OrientedBoundingBox } from 'cesium'
import { HiddenTiles } from './HiddenTiles'

/**
 * Cheaper versions of the two things Cesium does for each 3D tile on every frame. Moving over
 * Google's tiles, Cesium looks at several thousand tiles to draw a few hundred, and that was
 * most of the main thread's frame time. Except for hidden tiles, both give the same results as
 * Cesium's own code (tests/unit/fastTiles.test.ts compares them), and they hand over to it in any
 * case they don't cover.
 *
 * - updateVisibility: the tile's distance, screen-space error, culling and load priority. Its box
 *   axes, half sizes and transform don't change, so they are kept per tile, and the camera's
 *   values are read once per pass. Tiles that a ridge hides are told apart here (HiddenTiles).
 * - update: a loaded tile whose settings are unchanged re-submits the draw commands of its last
 *   frame, instead of re-checking some thirty model properties.
 */

/** Center (3), then per axis its unit vector and half size (4 × 3), then the bounding sphere's radius. */
type Box = Float64Array

interface Internals {
  _updatedVisibilityFrame: number
}

interface TilesetInternals extends Internals {
  modelMatrix: Matrix4
  clippingPlanes?: { enabled: boolean }
  clippingPolygons?: { enabled: boolean }
  isSkippingLevelOfDetail: boolean
  dynamicScreenSpaceError: boolean
  dynamicScreenSpaceErrorFactor: number
  _dynamicScreenSpaceErrorComputedDensity: number
  progressiveResolutionHeightFraction: number
  memoryAdjustedScreenSpaceError: number
  _root: TileInternals
  customShader?: { update(frameState: CesiumFrameState): void }
  style?: unknown
  _pass?: number
  /** Ours (TilesetManager): load and draw nothing finer where a ridge hides the ground. */
  coarseWhereHidden?: boolean
}

interface ModelInternals {
  _ready: boolean
  _show: boolean
  _drawCommandsBuilt: boolean
  _texturesLoaded: boolean
  _loader?: { incrementallyLoadTextures: boolean }
  _activeAnimations: { length: number }
  _credits: Parameters<CesiumFrameState['creditDisplay']['addCreditToNextFrame']>[0][]
}

export interface TileInternals extends Internals {
  _tileset: TilesetInternals
  parent?: TileInternals
  children: TileInternals[]
  computedTransform: Matrix4
  geometricError: number
  refine: number
  updateTransform(parentTransform: Matrix4, frameState: CesiumFrameState): void
  updateVisibility(frameState: CesiumFrameState): void
  update(tileset: TilesetInternals, frameState: CesiumFrameState, passOptions: { isRender: boolean }): void
  _viewerRequestVolume?: unknown
  /** Cesium 1.148: the named layer the tile belongs to, which can be hidden. Google's tiles have none. */
  _featureLayer?: unknown
  _boundingVolume: { _orientedBoundingBox?: OrientedBoundingBox; _boundingSphere?: { radius: number } }
  _distanceToCamera: number
  _centerZDepth: number
  _screenSpaceError: number
  _screenSpaceErrorProgressiveResolution: number
  _visibilityPlaneMask: number
  _visible: boolean
  _inRequestVolume: boolean
  _priorityReverseScreenSpaceError: number
  _priorityProgressiveResolution: boolean
  _priorityProgressiveResolutionScreenSpaceErrorLeaf: boolean
  priorityDeferred: boolean
  _foveatedFactor: number
  _colorDirty: boolean
  _expiredContent?: unknown
  _content?: { _model?: ModelInternals }
  _commandsLength: number
  /** Ours: the box above (null: not an oriented box), and the transform epoch it was made in. */
  peBox?: Box | null
  peEpoch?: number
  /** Ours: whether a ridge hides the tile in the current pass. It counts as fine enough then (HiddenTiles). */
  peHidden?: boolean
  /** Ours: the look around that the tile was last checked against, and what came out. */
  peLook?: number
  peBehind?: boolean
  /** Ours: the draw commands of the last full update, and the model and settings it was made with. */
  peCommands?: unknown[]
  peModel?: ModelInternals
  peSettings?: number
}

type FrameState = CesiumFrameState & {
  camera: Camera
  cullingVolume: CullingVolume
  pixelRatio: number
  verticalExaggeration: number
  verticalExaggerationRelativeHeight: number
  fog: { enabled: boolean; renderable: boolean }
  context: CesiumFrameState['context'] & { drawingBufferHeight: number }
}

const MASK_OUTSIDE = 0xffffffff
const MASK_INSIDE = 0
const MASK_INDETERMINATE = 0x7fffffff
const MAX_PLANES = 6
/** Cesium3DTileRefine.REPLACE */
const REPLACE = 1

function makeBox(tile: TileInternals): Box | null {
  const volume = tile._boundingVolume
  const obb = volume._orientedBoundingBox
  if (!obb || !volume._boundingSphere) return null
  const box = new Float64Array(16)
  box[0] = obb.center.x
  box[1] = obb.center.y
  box[2] = obb.center.z
  const h = obb.halfAxes as unknown as ArrayLike<number>
  for (let axis = 0; axis < 3; axis++) {
    const x = h[axis * 3]
    const y = h[axis * 3 + 1]
    const z = h[axis * 3 + 2]
    const half = Math.sqrt(x * x + y * y + z * z)
    // Flat boxes need Cesium's special handling.
    if (!(half > 0)) return null
    box[3 + axis * 4] = x / half
    box[4 + axis * 4] = y / half
    box[5 + axis * 4] = z / half
    box[6 + axis * 4] = half
  }
  box[15] = volume._boundingSphere.radius
  return box
}

/** Half the box's extent along the direction (nx, ny, nz). */
function extentAlong(b: Box, nx: number, ny: number, nz: number): number {
  return (
    Math.abs(nx * b[3] + ny * b[4] + nz * b[5]) * b[6] +
    Math.abs(nx * b[7] + ny * b[8] + nz * b[9]) * b[10] +
    Math.abs(nx * b[11] + ny * b[12] + nz * b[13]) * b[14]
  )
}

// ───────────────────────────── visibility ─────────────────────────────

/** The camera and tileset values of the current traversal pass. */
const pass = {
  tileset: null as TilesetInternals | null,
  frame: -1,
  supported: false,
  px: 0, py: 0, pz: 0,
  dx: 0, dy: 0, dz: 0,
  planes: new Float64Array(MAX_PLANES * 4),
  planeCount: 0,
  /** Screen-space error of 1 m of geometric error at 1 m distance. */
  sseScale: 0,
  density: 0,
  densityFactor: 0,
  pixelRatio: 1,
  heightFraction: 0,
  progressive: false,
  maximumError: 0
}

/** Shared like the methods below: there is one tileset in the view. */
export const hiddenTiles = new HiddenTiles()
/** Moves on when a tile got a new box. */
let boxes = 0

/** Moves on when the transforms of all tiles have to be looked at again. */
const transforms = { epoch: 0, tileset: null as TilesetInternals | null, matrix: new Float64Array(16), exaggeration: NaN, relativeHeight: NaN }

function checkTransforms(ts: TilesetInternals, fs: FrameState): void {
  const m = ts.modelMatrix as unknown as ArrayLike<number>
  let same =
    transforms.tileset === ts &&
    transforms.exaggeration === fs.verticalExaggeration &&
    transforms.relativeHeight === fs.verticalExaggerationRelativeHeight
  for (let i = 0; same && i < 16; i++) same = transforms.matrix[i] === m[i]
  if (same) return
  transforms.epoch++
  transforms.tileset = ts
  transforms.exaggeration = fs.verticalExaggeration
  transforms.relativeHeight = fs.verticalExaggerationRelativeHeight
  for (let i = 0; i < 16; i++) transforms.matrix[i] = m[i]
}

function beginPass(ts: TilesetInternals, fs: FrameState): void {
  pass.tileset = ts
  pass.frame = ts._updatedVisibilityFrame
  checkTransforms(ts, fs)
  const { camera } = fs
  const frustum = camera.frustum as unknown as { fov?: number; sseDenominator: number }
  const planes = fs.cullingVolume.planes
  pass.supported =
    fs.mode === SceneMode.SCENE3D &&
    frustum.fov !== undefined &&
    planes.length <= MAX_PLANES &&
    !ts.clippingPlanes?.enabled &&
    !ts.clippingPolygons?.enabled &&
    !ts.isSkippingLevelOfDetail
  if (!pass.supported) return
  const p = camera.positionWC
  const d = camera.directionWC
  pass.px = p.x
  pass.py = p.y
  pass.pz = p.z
  pass.dx = d.x
  pass.dy = d.y
  pass.dz = d.z
  pass.planeCount = planes.length
  for (let i = 0; i < planes.length; i++) {
    pass.planes[i * 4] = planes[i].x
    pass.planes[i * 4 + 1] = planes[i].y
    pass.planes[i * 4 + 2] = planes[i].z
    pass.planes[i * 4 + 3] = planes[i].w
  }
  pass.sseScale = fs.context.drawingBufferHeight / frustum.sseDenominator
  pass.density = ts.dynamicScreenSpaceError ? ts._dynamicScreenSpaceErrorComputedDensity : 0
  pass.densityFactor = ts.dynamicScreenSpaceErrorFactor
  pass.pixelRatio = fs.pixelRatio
  pass.heightFraction = ts.progressiveResolutionHeightFraction
  pass.progressive = pass.heightFraction > 0 && pass.heightFraction <= 0.5
  pass.maximumError = ts.memoryAdjustedScreenSpaceError
  if (ts.coarseWhereHidden && ts._pass !== undefined) hiddenTiles.beginPass(ts._pass, ts._root, pass, transforms.epoch, boxes)
  else hiddenTiles.clear()
}

let cesiumUpdateVisibility: TileInternals['updateVisibility']

function updateVisibility(this: TileInternals, frameState: CesiumFrameState): void {
  const ts = this._tileset
  const frame = ts._updatedVisibilityFrame
  if (this._updatedVisibilityFrame === frame) return
  const fs = frameState as FrameState
  if (pass.frame !== frame || pass.tileset !== ts) beginPass(ts, fs)
  this.peHidden = false
  if (!pass.supported || this._viewerRequestVolume !== undefined || this._featureLayer !== undefined || this.refine !== REPLACE) {
    return cesiumUpdateVisibility.call(this, frameState)
  }
  const parent = this.parent
  if (this.peEpoch !== transforms.epoch) {
    this.updateTransform(parent ? parent.computedTransform : ts.modelMatrix, frameState)
    this.peBox = makeBox(this)
    this.peEpoch = transforms.epoch
    boxes++
  }
  const b = this.peBox
  if (!b) return cesiumUpdateVisibility.call(this, frameState)

  // Distance from the camera to the box, and to its center along the view direction.
  const cx = b[0] - pass.px
  const cy = b[1] - pass.py
  const cz = b[2] - pass.pz
  let squared = 0
  let outside = Math.abs(cx * b[3] + cy * b[4] + cz * b[5]) - b[6]
  if (outside > 0) squared += outside * outside
  outside = Math.abs(cx * b[7] + cy * b[8] + cz * b[9]) - b[10]
  if (outside > 0) squared += outside * outside
  outside = Math.abs(cx * b[11] + cy * b[12] + cz * b[13]) - b[14]
  if (outside > 0) squared += outside * outside
  const distance = Math.sqrt(squared)
  const depth = pass.dx * cx + pass.dy * cy + pass.dz * cz
  this._distanceToCamera = distance
  this._centerZDepth = depth

  // Screen-space error, at full and at the reduced height that ranks progressive loading.
  let error = 0
  let progressiveError = 0
  if (this.geometricError !== 0) {
    const full = (this.geometricError * pass.sseScale) / Math.max(distance, 1e-7)
    let reduction = 0
    if (pass.density !== 0) {
      const s = distance * pass.density
      reduction = (1 - Math.exp(-(s * s))) * pass.densityFactor
    }
    error = (full - reduction) / pass.pixelRatio
    progressiveError = (full * pass.heightFraction - reduction) / pass.pixelRatio
  }

  // Culling, only against the planes the parent wasn't entirely inside of.
  let mask = parent ? parent._visibilityPlaneMask : MASK_INDETERMINATE
  if (mask !== MASK_OUTSIDE && mask !== MASK_INSIDE) {
    const parentMask = mask
    mask = MASK_INSIDE
    for (let k = 0; k < pass.planeCount; k++) {
      const flag = 1 << k
      if ((parentMask & flag) === 0) continue
      const nx = pass.planes[k * 4]
      const ny = pass.planes[k * 4 + 1]
      const nz = pass.planes[k * 4 + 2]
      const extent = extentAlong(b, nx, ny, nz)
      const height = nx * b[0] + ny * b[1] + nz * b[2] + pass.planes[k * 4 + 3]
      if (height <= -extent) {
        mask = MASK_OUTSIDE
        break
      }
      if (height < extent) mask |= flag
    }
  }
  this._visibilityPlaneMask = mask
  this._visible = mask !== MASK_OUTSIDE
  this._inRequestVolume = true

  const { look } = hiddenTiles
  if (look !== 0 && this._visible) {
    if (this.peLook !== look) {
      this.peBehind = hiddenTiles.hides(b)
      this.peLook = look
    }
    this.peHidden = this.peBehind
    // Fine enough: the traversal stops here.
    if (this.peHidden) {
      error = Math.min(error, pass.maximumError)
      progressiveError = Math.min(progressiveError, pass.maximumError)
    }
  }
  this._screenSpaceError = error
  this._screenSpaceErrorProgressiveResolution = progressiveError

  // Load priorities.
  this._priorityReverseScreenSpaceError = ts._root._screenSpaceError - (parent ? parent._screenSpaceError : error)
  const max = pass.maximumError
  const above = pass.progressive && progressiveError > max
  const leaf = pass.progressive && !above && parent !== undefined && parent._screenSpaceErrorProgressiveResolution > max
  this._priorityProgressiveResolutionScreenSpaceErrorLeaf = leaf
  this._priorityProgressiveResolution = above || leaf
  // Never true for replacement refinement without skipped levels.
  this.priorityDeferred = false
  const lx = pass.dx * depth - cx
  const ly = pass.dy * depth - cy
  const lz = pass.dz * depth - cz
  const offAxis = Math.sqrt(lx * lx + ly * ly + lz * lz)
  if (offAxis > b[15]) {
    // The angle between the view direction and the sphere's point nearest to it.
    const q = b[15] / offAxis
    const x = cx + lx * q
    const y = cy + ly * q
    const z = cz + lz * q
    this._foveatedFactor = 1 - Math.abs((pass.dx * x + pass.dy * y + pass.dz * z) / Math.sqrt(x * x + y * y + z * z))
  } else {
    this._foveatedFactor = 0
  }
  this._updatedVisibilityFrame = frame
}

// ───────────────────────────── draw commands ─────────────────────────────

/** Tileset properties Cesium copies to every tile's model on every frame. */
const TILESET_SETTINGS = [
  'customShader', 'shadows', 'backFaceCulling', 'showCreditsOnScreen', 'splitDirection', 'colorBlendMode', 'colorBlendAmount',
  'lightColor', 'imageBasedLighting', 'environmentMapManager', 'debugWireframe', 'edgeDisplayMode', 'showOutline', 'outlineColor',
  'pointCloudShading', 'featureIdLabel', 'instanceFeatureIdLabel'
] as const
/** With any of these set, every tile goes through Cesium's own update. */
const UNSUPPORTED = [
  'style', 'clippingPlanes', 'clippingPolygons', 'isSkippingLevelOfDetail', 'debugShowBoundingVolume', 'debugShowContentBoundingVolume',
  'debugShowViewerRequestVolume', 'debugColorizeTiles'
] as const

/** The settings of the current frame; `id` moves on when any of them changes. */
const settings = { tileset: null as TilesetInternals | null, frame: -1, supported: false, id: 0, values: [] as unknown[] }

function beginFrame(ts: TilesetInternals, fs: FrameState): void {
  settings.tileset = ts
  settings.frame = fs.frameNumber
  checkTransforms(ts, fs)
  const t = ts as unknown as Record<string, unknown>
  settings.supported = fs.mode === SceneMode.SCENE3D && UNSUPPORTED.every((name) => !t[name])
  const values: unknown[] = TILESET_SETTINGS.map((name) => t[name])
  values.push(ts, transforms.epoch, fs.fog.enabled && fs.fog.renderable, fs.context.defaultTexture)
  if (values.length !== settings.values.length || values.some((v, i) => v !== settings.values[i])) settings.id++
  settings.values = values
  // Every model would do this for itself (it loads the shader's textures).
  ts.customShader?.update(fs)
}

/** Whether nothing about the model will change by itself: loaded, and without animations. */
function isSettled(m: ModelInternals): boolean {
  return m._ready && m._drawCommandsBuilt && !!m._loader && (!m._loader.incrementallyLoadTextures || m._texturesLoaded) && m._activeAnimations.length === 0
}

let cesiumUpdate: TileInternals['update']

function update(this: TileInternals, ts: TilesetInternals, frameState: CesiumFrameState, passOptions: { isRender: boolean }): void {
  const fs = frameState as FrameState
  if (!passOptions.isRender || fs.passes.pick) return cesiumUpdate.call(this, ts, frameState, passOptions)
  if (settings.frame !== fs.frameNumber || settings.tileset !== ts) beginFrame(ts, fs)
  if (!settings.supported || this._colorDirty || this._expiredContent !== undefined) return cesiumUpdate.call(this, ts, frameState, passOptions)
  const model = this._content?._model
  const list = fs.commandList
  // A tile that was unloaded and loaded again has a new model; the old one's commands are destroyed.
  if (model && this.peModel === model && this.peSettings === settings.id && this.peCommands && model._drawCommandsBuilt && model._show) {
    for (const command of this.peCommands) list.push(command)
    for (const credit of model._credits) fs.creditDisplay.addCreditToNextFrame(credit)
    this._commandsLength = this.peCommands.length
    return
  }
  const start = list.length
  cesiumUpdate.call(this, ts, frameState, passOptions)
  const settled = model !== undefined && isSettled(model) && list.length > start
  this.peCommands = settled ? list.slice(start) : undefined
  this.peModel = settled ? model : undefined
  this.peSettings = settings.id
}

// ───────────────────────────── shadow casters ─────────────────────────────

/** Shadow filtering reads a little past a cascade's edge (meters). */
const CASTER_PADDING = 1

/** For `scene.casterVisible`: whether the command's tile box reaches into the cascade. */
export function casterVisible(cullingVolume: CullingVolume, command: unknown): boolean {
  const owner = (command as { owner?: { _content?: { _tile?: TileInternals } } }).owner
  const b = owner?._content?._tile?.peBox
  if (!b) return true
  for (const p of cullingVolume.planes) {
    if (p.x * b[0] + p.y * b[1] + p.z * b[2] + p.w <= -extentAlong(b, p.x, p.y, p.z) - CASTER_PADDING) return false
  }
  return true
}

/** Cesium's own methods, for comparison in tests. */
export function cesiumTileMethods(): Pick<TileInternals, 'updateVisibility' | 'update'> {
  installFastTiles()
  return { updateVisibility: cesiumUpdateVisibility, update: cesiumUpdate }
}

let installed = false

/** Replaces Cesium's per-tile methods; safe to call again. */
export function installFastTiles(): void {
  if (installed) return
  installed = true
  const proto = Cesium3DTile.prototype as unknown as TileInternals
  cesiumUpdateVisibility = proto.updateVisibility
  cesiumUpdate = proto.update
  proto.updateVisibility = updateVisibility
  proto.update = update
}

