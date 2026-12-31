// What stands on the ground (trees, buildings) per canopy block, in signed decimetres: > 0 a
// tree that tall, < 0 a building that tall, 0 nothing. Everywhere it's Meta / WRI's CHMv2
// tree heights; in Tyrol, Land Tirol's airborne laser scan (surface minus terrain model, 50 cm,
// CC BY 4.0) gives the heights instead, with CHMv2 marking which of them are vegetation.

import { CANOPY_BLOCK, CANOPY_ZOOM, canopyBlocksPerTile, canopyPixelSize, WEB_MERCATOR_HALF } from './canopy'

export const SURFACE_SCALE = 10
export const TIROL_CREDIT = 'Trees and buildings in Tyrol: Land Tirol – tiris, airborne laser scan (CC BY 4.0)'
export const TIROL_WCS_URL = 'https://gis.tirol.gv.at/arcgis/services/Service_Public/terrain/MapServer/WCSServer'

/**
 * The state's two 50 cm grids (Gauss-Krüger west and central zones), with generous lon / lat
 * bounds: the service answers 404 outside a grid and 0 for cells outside Tyrol.
 */
export const TIROL_COVERAGES: ReadonlyArray<{ suffix: string; west: number; east: number; south: number; north: number }> = [
  { suffix: 'M28', west: 10.0, east: 11.85, south: 46.6, north: 47.8 },
  { suffix: 'M31', west: 11.7, east: 13.1, south: 46.6, north: 47.8 }
]
/** Laser-scan heights are read up to this overview (9.6 m pixels); coarser rings keep CHMv2. */
export const LIDAR_MAX_OVERVIEW = 3
/** Roof planes are told from tree crowns by their smoothness only at fine pixels (≤ 2.4 m). */
const ROUGHNESS_MAX_OVERVIEW = 1
/** Anything lower than this above the ground is ground (cars, hedges, walls, noise). */
export const MIN_STRUCTURE = 2.5
/** Mean |Laplacian| (m) of the height around a pixel below which it's part of a roof. */
const ROUGH = 1.5
/** CHMv2 at least this tall (m) marks vegetation, spread this far (m) to cover crown edges. */
const VEG_CHM = 1
const VEG_SPREAD = 3

const R = WEB_MERCATOR_HALF / Math.PI

/** Mercator bounds of a global block (overview, column, row from the north-west). */
export function blockBounds(overview: number, bx: number, by: number): { west: number; south: number; east: number; north: number } {
  const size = CANOPY_BLOCK * canopyPixelSize(overview)
  const west = bx * size - WEB_MERCATOR_HALF
  const north = WEB_MERCATOR_HALF - by * size
  return { west, south: north - size, east: west + size, north }
}

/** Global block column / row of a block given by its tile quadkey and in-tile position. */
export function globalBlock(quadkey: string, overview: number, bx: number, by: number): { bx: number; by: number } {
  let tx = 0
  let ty = 0
  for (let i = 0; i < CANOPY_ZOOM; i++) {
    const d = quadkey.charCodeAt(i) - 48
    tx = (tx << 1) | (d & 1)
    ty = (ty << 1) | (d >> 1)
  }
  const per = canopyBlocksPerTile(overview)
  return { bx: tx * per + bx, by: ty * per + by }
}

const lonOf = (x: number) => (x / R) * (180 / Math.PI)
const latOf = (y: number) => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)

/** The laser-scan grids a Mercator rectangle overlaps. */
export function tirolCoveragesFor(b: { west: number; south: number; east: number; north: number }): string[] {
  const w = lonOf(b.west)
  const e = lonOf(b.east)
  const s = latOf(b.south)
  const n = latOf(b.north)
  return TIROL_COVERAGES.filter((c) => e > c.west && w < c.east && n > c.south && s < c.north).map((c) => c.suffix)
}

/** Whether a point (degrees) may have laser-scan data: the renderer then reads finer blocks there. */
export const mayHaveLidar = (longitude: number, latitude: number): boolean =>
  TIROL_COVERAGES.some((c) => longitude > c.west && longitude < c.east && latitude > c.south && latitude < c.north)

/** CHMv2 metres → the signed decimetre encoding (all trees). */
export function chmSurface(chm: Uint8Array): Int16Array {
  const out = new Int16Array(chm.length)
  for (let i = 0; i < chm.length; i++) out[i] = chm[i] === 255 ? 0 : chm[i] * SURFACE_SCALE
  return out
}

/**
 * Trees and buildings in one block from laser-scan heights above ground (`ndsm`, NaN where
 * there's no scan) and CHMv2 (`chm`, same grid). Vegetation is where CHMv2 sees canopy, spread
 * a few metres; at fine pixels, smooth roof cores outside it are buildings, the rough rims
 * around them too, and other rough raised pixels are trees CHMv2 missed. At coarse pixels
 * everything raised outside the vegetation counts as building. Without a scan, CHMv2 stands.
 */
export function classifySurface(ndsm: Float32Array, chm: Uint8Array, overview: number): Int16Array {
  const n = CANOPY_BLOCK
  const out = chmSurface(chm)
  const pixelGround = canopyPixelSize(overview) * 0.68 // Mercator → ground at ~47° N
  const spread = Math.max(1, Math.round(VEG_SPREAD / pixelGround))
  // Vegetation: separable dilation of the CHMv2 mask.
  const seed = new Uint8Array(n * n)
  for (let i = 0; i < n * n; i++) seed[i] = chm[i] !== 255 && chm[i] >= VEG_CHM ? 1 : 0
  const rows = new Uint8Array(n * n)
  for (let j = 0; j < n; j++) {
    let last = -1e9
    for (let i = 0; i < n; i++) {
      if (seed[j * n + i]) last = i
      if (i - last <= spread) rows[j * n + i] = 1
    }
    last = 1e9
    for (let i = n - 1; i >= 0; i--) {
      if (seed[j * n + i]) last = i
      if (last - i <= spread) rows[j * n + i] = 1
    }
  }
  const veg = new Uint8Array(n * n)
  for (let i = 0; i < n; i++) {
    let last = -1e9
    for (let j = 0; j < n; j++) {
      if (rows[j * n + i]) last = j
      if (j - last <= spread) veg[j * n + i] = 1
    }
    last = 1e9
    for (let j = n - 1; j >= 0; j--) {
      if (rows[j * n + i]) last = j
      if (last - j <= spread) veg[j * n + i] = 1
    }
  }

  const at = (i: number, j: number) => ndsm[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]
  const tall = (k: number) => ndsm[k] >= MIN_STRUCTURE
  const building = new Uint8Array(n * n)
  if (overview <= ROUGHNESS_MAX_OVERVIEW) {
    const lap = new Float32Array(n * n)
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) lap[j * n + i] = Math.abs(4 * at(i, j) - at(i - 1, j) - at(i + 1, j) - at(i, j - 1) - at(i, j + 1))
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i
        if (!tall(k) || veg[k]) continue
        let sum = 0
        let count = 0
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            const y = j + dj
            const x = i + di
            if (y < 0 || x < 0 || y >= n || x >= n) continue
            const v = lap[y * n + x]
            if (v === v) {
              sum += v
              count++
            }
          }
        }
        if (count > 0 && sum / count <= ROUGH) building[k] = 1
      }
    }
    // Roof rims (rough where the roof meets the wall) belong to the building they surround.
    for (let pass = 0; pass < 2; pass++) {
      const grown = building.slice()
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const k = j * n + i
          if (building[k] || !tall(k) || veg[k]) continue
          for (let dj = -1; dj <= 1 && !grown[k]; dj++) {
            for (let di = -1; di <= 1; di++) {
              const y = j + dj
              const x = i + di
              if (y >= 0 && x >= 0 && y < n && x < n && building[y * n + x]) {
                grown[k] = 1
                break
              }
            }
          }
        }
      }
      building.set(grown)
    }
  } else {
    for (let k = 0; k < n * n; k++) if (tall(k) && !veg[k]) building[k] = 1
  }

  for (let k = 0; k < n * n; k++) {
    const h = ndsm[k]
    if (h !== h) continue // no scan here: CHMv2 stays
    const dm = Math.min(32767, Math.round(h * SURFACE_SCALE))
    out[k] = h < MIN_STRUCTURE ? 0 : building[k] ? -dm : dm
  }
  return out
}

/** A single-band float32 GeoTIFF as the WCS returns it: little-endian, uncompressed, tiled or striped. */
export interface FloatRaster {
  width: number
  height: number
  data: Float32Array
  /** Upper-left corner and pixel size from the GeoTIFF tags, when present. */
  origin?: { x: number; y: number }
  pixel?: { x: number; y: number }
}

export function parseFloatTiff(buf: Uint8Array): FloatRaster | null {
  if (buf.length < 8) return null
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (view.getUint16(0, true) !== 0x4949 || view.getUint16(2, true) !== 42) return null
  const u16 = (o: number) => view.getUint16(o, true)
  const u32 = (o: number) => view.getUint32(o, true)
  const ifd = u32(4)
  if (ifd + 2 > buf.length) return null
  const count = u16(ifd)
  const tags = new Map<number, { type: number; count: number; at: number }>()
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12
    if (e + 12 > buf.length) return null
    const type = u16(e + 2)
    const n = u32(e + 4)
    const size = type === 3 ? 2 : type === 12 ? 8 : 4
    tags.set(u16(e), { type, count: n, at: n * size <= 4 ? e + 8 : u32(e + 8) })
  }
  const ints = (tag: number): number[] | null => {
    const t = tags.get(tag)
    if (!t || (t.type !== 3 && t.type !== 4)) return null
    const size = t.type === 3 ? 2 : 4
    if (t.at + t.count * size > buf.length) return null
    const out: number[] = []
    for (let i = 0; i < t.count; i++) out.push(size === 2 ? u16(t.at + 2 * i) : u32(t.at + 4 * i))
    return out
  }
  const doubles = (tag: number): number[] | null => {
    const t = tags.get(tag)
    if (!t || t.type !== 12 || t.at + t.count * 8 > buf.length) return null
    const out: number[] = []
    for (let i = 0; i < t.count; i++) out.push(view.getFloat64(t.at + 8 * i, true))
    return out
  }
  const one = (tag: number) => ints(tag)?.[0]
  const width = one(256)
  const height = one(257)
  if (!width || !height || one(258) !== 32 || one(339) !== 3 || (one(259) ?? 1) !== 1 || (one(277) ?? 1) !== 1) return null
  const tiled = tags.has(322)
  const tw = tiled ? one(322)! : width
  const th = tiled ? one(323)! : (one(278) ?? height)
  const offsets = ints(tiled ? 324 : 273)
  const counts = ints(tiled ? 325 : 279)
  if (!offsets || !counts || offsets.length !== counts.length) return null
  const across = Math.ceil(width / tw)
  const data = new Float32Array(width * height)
  for (let idx = 0; idx < offsets.length; idx++) {
    // Sparse (empty) tiles come with a zero byte count: no data, left at 0.
    if (!counts[idx]) continue
    const ox = tiled ? (idx % across) * tw : 0
    const oy = tiled ? Math.floor(idx / across) * th : idx * th
    for (let r = 0; r < th && oy + r < height; r++) {
      const start = offsets[idx] + r * tw * 4
      if (start + Math.min(tw, width - ox) * 4 > buf.length) return null
      for (let q = 0; q < tw && ox + q < width; q++) data[(oy + r) * width + ox + q] = view.getFloat32(start + q * 4, true)
    }
  }
  const tie = doubles(33922)
  const scale = doubles(33550)
  return {
    width,
    height,
    data,
    origin: tie && tie.length >= 6 ? { x: tie[3] - tie[0] * (scale?.[0] ?? 0), y: tie[4] + tie[1] * (scale?.[1] ?? 0) } : undefined,
    pixel: scale ? { x: scale[0], y: scale[1] } : undefined
  }
}

/** Height above ground from a surface and a terrain model of the same grid; 0 in either means no scan. */
export function ndsmOf(dom: Float32Array, dgm: Float32Array): Float32Array {
  const out = new Float32Array(dom.length)
  for (let i = 0; i < dom.length; i++) out[i] = dom[i] !== 0 && dgm[i] !== 0 ? dom[i] - dgm[i] : Number.NaN
  return out
}
