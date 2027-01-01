import {
  BoundingSphere,
  Cartesian3,
  Ellipsoid,
  EllipsoidalOccluder,
  Event,
  GeographicTilingScheme,
  OrientedBoundingBox,
  QuantizedMeshTerrainData,
  Rectangle,
  Resource,
  TerrainProvider,
  TileAvailability
} from 'cesium'

// A made-up Earth for test builds: mountains everywhere, as terrain and as 3D tiles of the same
// ground. It needs no API keys and no network, so it costs no Cesium ion session. The tiles go
// through Cesium's request queue and the app's own loading code like Google's do; only the
// answers are made here. Like Google's, they are unlit, have no normals and nest tile lists.

const RADIUS = 6_371_000
const ellipsoid = Ellipsoid.WGS84

/** Wavelength and height of the mountains, hills and bumps, meters. */
const WAVES: ReadonlyArray<readonly [length: number, height: number]> = [
  [14_000, 600],
  [4_700, 260],
  [1_300, 70],
  [310, 8]
]
const BASE = 1100
export const WORLD_HEIGHTS = { min: BASE - 940, max: BASE + 940 } as const

/** Height of the made-up ground above the ellipsoid, meters; longitude and latitude in radians. */
export function worldHeight(longitude: number, latitude: number): number {
  // Waves through space rather than over longitude and latitude: no seams and no pinched poles.
  const x = Math.cos(latitude) * Math.cos(longitude) * RADIUS
  const y = Math.cos(latitude) * Math.sin(longitude) * RADIUS
  const z = Math.sin(latitude) * RADIUS
  let h = BASE
  WAVES.forEach(([length, height], i) => {
    const k = (2 * Math.PI) / length
    // Turned a little from wave to wave, so the ridges don't line up.
    const a = 0.7 * i
    const u = x * Math.cos(a) - y * Math.sin(a)
    const v = x * Math.sin(a) + y * Math.cos(a)
    h += (height * (Math.sin(k * u) + Math.sin(k * v + i) + Math.sin(k * z + 2 * i))) / 3
  })
  return h
}

/** Cells along each side of a tile. */
const CELLS = 32
const SIDE = CELLS + 1
/** The finest tiles: about 300 m wide, with a point every 10 m. */
export const MAX_LEVEL = 16
const scheme = new GeographicTilingScheme()

/** Ground size of a cell at the equator, meters. */
const cellSize = (level: number): number => (Math.PI * RADIUS) / 2 ** level / CELLS

const indices = new Uint16Array(CELLS * CELLS * 6)
for (let j = 0, n = 0; j < CELLS; j++) {
  for (let i = 0; i < CELLS; i++) {
    const a = j * SIDE + i
    indices.set([a, a + SIDE, a + 1, a + 1, a + SIDE, a + SIDE + 1], n)
    n += 6
  }
}

interface TileGrid {
  rectangle: Rectangle
  /** Row by row from the north-west. */
  heights: Float64Array
  positions: Cartesian3[]
}

function tileGrid(x: number, y: number, level: number): TileGrid {
  const rectangle = scheme.tileXYToRectangle(x, y, level)
  const heights = new Float64Array(SIDE * SIDE)
  const positions: Cartesian3[] = []
  for (let j = 0; j < SIDE; j++) {
    const lat = rectangle.north - (j / CELLS) * (rectangle.north - rectangle.south)
    for (let i = 0; i < SIDE; i++) {
      const lon = rectangle.west + (i / CELLS) * (rectangle.east - rectangle.west)
      const h = worldHeight(lon, lat)
      heights[j * SIDE + i] = h
      positions.push(Cartesian3.fromRadians(lon, lat, h))
    }
  }
  return { rectangle, heights, positions }
}

// ───────────────────────────── terrain ─────────────────────────────

const edge = (index: (k: number) => number): number[] => Array.from({ length: SIDE }, (_, k) => index(k))
const EDGES = {
  westIndices: edge((k) => k * SIDE),
  eastIndices: edge((k) => k * SIDE + CELLS),
  northIndices: edge((k) => k),
  southIndices: edge((k) => CELLS * SIDE + k)
}

export function terrainTile(x: number, y: number, level: number): QuantizedMeshTerrainData {
  const { rectangle, heights, positions } = tileGrid(x, y, level)
  const min = heights.reduce((a, b) => Math.min(a, b))
  const max = heights.reduce((a, b) => Math.max(a, b))
  const MAX = 32767
  const count = SIDE * SIDE
  const quantizedVertices = new Uint16Array(3 * count)
  for (let k = 0; k < count; k++) {
    quantizedVertices[k] = Math.round(((k % SIDE) / CELLS) * MAX)
    quantizedVertices[count + k] = Math.round((1 - Math.floor(k / SIDE) / CELLS) * MAX)
    quantizedVertices[2 * count + k] = Math.round(((heights[k] - min) / (max - min || 1)) * MAX)
  }
  const boundingSphere = BoundingSphere.fromPoints(positions)
  const occluder = new (EllipsoidalOccluder as unknown as new (e: Ellipsoid) => {
    computeHorizonCullingPoint(direction: Cartesian3, positions: Cartesian3[]): Cartesian3 | undefined
  })(ellipsoid)
  const skirt = 5 * cellSize(level)
  return new QuantizedMeshTerrainData({
    quantizedVertices,
    indices: indices.slice(),
    minimumHeight: min,
    maximumHeight: max,
    boundingSphere,
    // Only defined for boxes up to a hemisphere.
    orientedBoundingBox: level > 0 ? OrientedBoundingBox.fromRectangle(rectangle, min, max) : undefined,
    horizonOcclusionPoint: occluder.computeHorizonCullingPoint(boundingSphere.center, positions) ?? new Cartesian3(),
    ...EDGES,
    westSkirtHeight: skirt,
    southSkirtHeight: skirt,
    eastSkirtHeight: skirt,
    northSkirtHeight: skirt,
    childTileMask: 15
  })
}

export function createTestTerrain(): TerrainProvider {
  const availability = new TileAvailability(scheme, MAX_LEVEL)
  for (let level = 0; level <= MAX_LEVEL; level++) {
    availability.addAvailableTileRange(level, 0, 0, scheme.getNumberOfXTilesAtLevel(level) - 1, scheme.getNumberOfYTilesAtLevel(level) - 1)
  }
  return {
    tilingScheme: scheme,
    availability,
    errorEvent: new Event(),
    credit: undefined,
    hasWaterMask: false,
    hasVertexNormals: false,
    getLevelMaximumGeometricError: (level: number) => cellSize(level),
    getTileDataAvailable: (_x: number, _y: number, level: number) => level <= MAX_LEVEL,
    loadTileDataAvailability: () => undefined,
    requestTileGeometry: async (x: number, y: number, level: number) => terrainTile(x, y, level)
  } as unknown as TerrainProvider
}

// ───────────────────────────── 3D tiles ─────────────────────────────

/** `.invalid` never resolves, so a request that isn't answered here fails instead of leaving. */
const ORIGIN = 'https://test-world.invalid/'
/** Levels per tile list. */
const LIST_LEVELS = 4

/** How far the straight edges of a tile's cells cut below the curved Earth, meters: a lot for the coarsest. */
const sag = (level: number): number => (2 * cellSize(level) ** 2) / (8 * RADIUS)

/** Steps along each side of a tile when looking for its lowest and highest ground. */
const RANGE_STEPS = 4

/** Lowest and highest ground in a tile, with room for what lies between the samples. */
function heightRange({ west, south, east, north }: Rectangle): [min: number, max: number] {
  let min = Infinity
  let max = -Infinity
  for (let j = 0; j <= RANGE_STEPS; j++) {
    for (let i = 0; i <= RANGE_STEPS; i++) {
      const h = worldHeight(west + ((east - west) * i) / RANGE_STEPS, south + ((north - south) * j) / RANGE_STEPS)
      min = Math.min(min, h)
      max = Math.max(max, h)
    }
  }
  // A summit is at most this far from a sample; each wave falls off from it by its curvature.
  const away = ((north - south) * RADIUS) / RANGE_STEPS / Math.SQRT2
  const room = WAVES.reduce((sum, [length, height]) => sum + Math.min(2 * height, (height * ((2 * Math.PI * away) / length) ** 2) / 2), 0)
  return [Math.max(WORLD_HEIGHTS.min, min - room), Math.min(WORLD_HEIGHTS.max, max + room)]
}

interface TileJson {
  boundingVolume: { region: number[] }
  children?: TileJson[]
  [more: string]: unknown
}

/** A box around the tile's own ground, as Google's have: what a ridge hides is worked out from them. */
function region({ west, south, east, north }: Rectangle, level: number, [min, max]: [min: number, max: number]): TileJson['boundingVolume'] {
  return { region: [west, south, east, north, min - sag(level), max] }
}
const rangeOf = (tiles: TileJson[]): [min: number, max: number] => [
  Math.min(...tiles.map((t) => t.boundingVolume.region[4])),
  Math.max(...tiles.map((t) => t.boundingVolume.region[5]))
]

/** One tile and, down to the end of its list, those below it. */
function tileJson(x: number, y: number, level: number, last: number): TileJson {
  const rectangle = scheme.tileXYToRectangle(x, y, level)
  const below = [0, 1, 2, 3].map((k) => [2 * x + (k & 1), 2 * y + (k >> 1)] as const)
  const finer = level < last ? below.map(([cx, cy]) => tileJson(cx, cy, level + 1, last)) : null
  const tile = {
    boundingVolume: region(rectangle, level, finer ? rangeOf(finer) : heightRange(rectangle)),
    geometricError: level === MAX_LEVEL ? 0 : cellSize(level),
    refine: 'REPLACE',
    content: { uri: `${level}/${x}/${y}.glb` }
  }
  if (level === MAX_LEVEL) return tile
  const children = finer ?? [{ ...tile, geometricError: cellSize(level) / 1.5, content: { uri: `${level + 1}/${2 * x}/${2 * y}.json` } }]
  return { ...tile, children }
}

/** A tile list: the whole world, or the four tiles from (x, y) on and what is below them. */
export function tileList(x: number, y: number, level: number): object {
  const last = Math.min(MAX_LEVEL, level + LIST_LEVELS - 1)
  const roots = level === 0 ? [[0, 0], [1, 0]] : [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]
  const children = roots.map(([cx, cy]) => tileJson(cx, cy, level, last))
  const area = level === 0 ? Rectangle.MAX_VALUE : scheme.tileXYToRectangle(x >> 1, y >> 1, level - 1)
  const geometricError = level === 0 ? 1e7 : cellSize(level - 1) / 1.5
  return {
    asset: { version: '1.1' },
    geometricError,
    root: {
      boundingVolume: region(area, Math.max(0, level - 1), rangeOf(children)),
      geometricError,
      refine: 'REPLACE',
      // Relative to the list, which is two folders down except for the first one.
      children: level === 0 ? children : JSON.parse(JSON.stringify(children).replaceAll('"uri":"', '"uri":"../../'))
    }
  }
}

/** Meadow, rock and snow, darker on slopes away from a light in the north-west. */
function groundColor(height: number, east: number, north: number): [number, number, number] {
  const t = (height - WORLD_HEIGHTS.min) / (WORLD_HEIGHTS.max - WORLD_HEIGHTS.min)
  const base = t > 0.72 ? [235, 238, 242] : t > 0.55 || Math.hypot(east, north) > 0.55 ? [138, 126, 112] : [92, 128, 70]
  const light = Math.min(1, Math.max(0.35, 0.8 + 0.5 * (east - north)))
  return base.map((c) => Math.round(c * light)) as [number, number, number]
}

/** The tile's ground as a glTF binary. */
export function groundTile(x: number, y: number, level: number): ArrayBuffer {
  const { rectangle, heights, positions } = tileGrid(x, y, level)
  const center = Rectangle.center(rectangle)
  const origin = Cartesian3.fromRadians(center.longitude, center.latitude, BASE)
  const count = SIDE * SIDE
  const vertices = new Float32Array(3 * count)
  const colors = new Uint8Array(4 * count)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const dy = ((rectangle.north - rectangle.south) * RADIUS) / CELLS
  const dx = Math.max(1, ((rectangle.east - rectangle.west) * RADIUS * Math.cos(center.latitude)) / CELLS)
  for (let k = 0; k < count; k++) {
    const p = positions[k]
    // glTF has y up, 3D Tiles z.
    vertices.set([p.x - origin.x, p.z - origin.z, -(p.y - origin.y)], 3 * k)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], vertices[3 * k + a])
      max[a] = Math.max(max[a], vertices[3 * k + a])
    }
    const i = Math.min(CELLS - 1, k % SIDE)
    const j = Math.min(CELLS - 1, Math.floor(k / SIDE))
    const at = j * SIDE + i
    colors.set([...groundColor(heights[k], (heights[at + 1] - heights[at]) / dx, (heights[at] - heights[at + SIDE]) / dy), 255], 4 * k)
  }
  const parts = [vertices, colors, indices].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
  const offsets = [0, parts[0].length, parts[0].length + parts[1].length]
  const length = offsets[2] + parts[2].length
  const gltf = {
    asset: { version: '2.0', copyright: 'Made-up test world' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [origin.x, origin.z, -origin.y] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 }, extensions: { KHR_materials_unlit: {} } }],
    extensionsUsed: ['KHR_materials_unlit'],
    buffers: [{ byteLength: length }],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: parts[0].length, target: 34962 },
      { buffer: 0, byteOffset: offsets[1], byteLength: parts[1].length, target: 34962 },
      { buffer: 0, byteOffset: offsets[2], byteLength: parts[2].length, target: 34963 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5121, normalized: true, count, type: 'VEC4' },
      { bufferView: 2, componentType: 5123, count: indices.length, type: 'SCALAR' }
    ]
  }
  const json = new TextEncoder().encode(JSON.stringify(gltf))
  const jsonLength = Math.ceil(json.length / 4) * 4
  const out = new Uint8Array(28 + jsonLength + length).fill(0x20, 20, 20 + jsonLength)
  const header = new DataView(out.buffer)
  header.setUint32(0, 0x46546c67, true)
  header.setUint32(4, 2, true)
  header.setUint32(8, out.length, true)
  header.setUint32(12, jsonLength, true)
  header.setUint32(16, 0x4e4f534a, true)
  out.set(json, 20)
  header.setUint32(20 + jsonLength, length, true)
  header.setUint32(24 + jsonLength, 0x004e4942, true)
  parts.forEach((p, i) => out.set(p, 28 + jsonLength + offsets[i]))
  return out.buffer
}

/** What the made-up tile server answers, or null for an address it doesn't know. */
export function answer(url: string): object | ArrayBuffer | null {
  const path = url.slice(ORIGIN.length).split('?')[0]
  if (path === 'tileset.json') return tileList(0, 0, 0)
  const [, level, x, y, type] = /^(\d+)\/(\d+)\/(\d+)\.(glb|json)$/.exec(path) ?? []
  if (!type) return null
  return type === 'glb' ? groundTile(+x, +y, +level) : tileList(+x, +y, +level)
}

type LoadWithXhr = (
  url: string,
  responseType: string | undefined,
  method: string,
  data: unknown,
  headers: unknown,
  deferred: { resolve(value: unknown): void; reject(error: unknown): void },
  overrideMimeType?: string
) => { abort(): void } | undefined

let latency = 0
let serving = false

/** The made-up tiles' address. `latencyMs`: how long each answer takes (Google's: about 75 ms). */
export function testTiles(latencyMs = 20): Resource {
  latency = latencyMs
  if (!serving) {
    serving = true
    const implementations = (Resource as unknown as { _Implementations: { loadWithXhr: LoadWithXhr } })._Implementations
    const original = implementations.loadWithXhr
    implementations.loadWithXhr = (url, responseType, method, data, headers, deferred, mime) => {
      if (!url.startsWith(ORIGIN)) return original(url, responseType, method, data, headers, deferred, mime)
      const timer = setTimeout(() => {
        const body = answer(url)
        if (!body) return deferred.reject(new Error(`The test world has no ${url}`))
        if (body instanceof ArrayBuffer) return deferred.resolve(body)
        const text = JSON.stringify(body)
        deferred.resolve(responseType === 'arraybuffer' ? new TextEncoder().encode(text).buffer : text)
      }, latency)
      return { abort: () => clearTimeout(timer) }
    }
  }
  return new Resource({ url: `${ORIGIN}tileset.json` })
}
