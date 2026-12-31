// Meta / WRI Canopy Height Map v2 (CHMv2, CC BY 4.0): global tree heights in metres, one
// cloud-optimised GeoTIFF per Web Mercator quadkey tile, with internal overviews. Main reads
// single 512 × 512 blocks by HTTP range (the bucket sends no CORS headers, so the renderer
// can't); the renderer resamples them onto its terrain grids.

export const CANOPY_BASE_URL = 'https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/'
export const CANOPY_CREDIT = 'Tree heights: Meta & WRI Canopy Height Map v2 (CC BY 4.0)'
/** Quadkey level of the source tiles. */
export const CANOPY_ZOOM = 10
/** Pixels per side of a source tile at full resolution (~1.19 Mercator metres per pixel). */
export const CANOPY_TILE_PIXELS = 32768
export const CANOPY_BLOCK = 512
/** Full resolution plus six overviews, each half the size of the one before (32768 … 512 px, 1.19 … 76.4 m). */
export const CANOPY_OVERVIEWS = 7
/** Bytes of a tile's header holding every IFD and offset table (GDAL writes them before the data). */
export const CANOPY_HEADER_BYTES = 131072

export const WEB_MERCATOR_HALF = 20037508.342789244

/** Mercator metres per pixel at an overview (0 = full resolution). */
export const canopyPixelSize = (overview: number): number =>
  (2 * WEB_MERCATOR_HALF) / ((1 << CANOPY_ZOOM) * (CANOPY_TILE_PIXELS >> overview))

/** Blocks per tile side at an overview. */
export const canopyBlocksPerTile = (overview: number): number => Math.max(1, (CANOPY_TILE_PIXELS >> overview) / CANOPY_BLOCK)

export function quadkey(x: number, y: number, zoom: number): string {
  let key = ''
  for (let i = zoom; i > 0; i--) {
    const mask = 1 << (i - 1)
    key += String((x & mask ? 1 : 0) + (y & mask ? 2 : 0))
  }
  return key
}

export const isCanopyQuadkey = (v: unknown): v is string => typeof v === 'string' && new RegExp(`^[0-3]{${CANOPY_ZOOM}}$`).test(v)

/** A block request: the tile, overview, and block column / row within that tile. */
export interface CanopyBlockRequest {
  quadkey: string
  overview: number
  bx: number
  by: number
}

/** A CHMv2 block as read: 512 × 512 heights in metres, row 0 at the north. */
export type ChmBlockResult = { status: 'ok'; data: Uint8Array } | { status: 'missing' } | { status: 'error' }

/**
 * What main hands the renderer: 'ok' is 512 × 512 signed decimetres, row 0 at the north
 * (shared/surface.ts: > 0 tree, < 0 building). `partial` when the laser scan should have
 * been there but failed to load (CHMv2 stands in; ask again later). 'missing': no data there
 * (open sea, or a block the source left empty); treat as open ground. 'error': try later.
 */
export type CanopyBlockResult = { status: 'ok'; data: Int16Array; partial?: boolean } | { status: 'missing' } | { status: 'error' }

export interface CogImage {
  width: number
  offsets: number[]
  counts: number[]
}

/**
 * The image IFDs of a classic little-endian tiled GeoTIFF, largest first, with the masks left
 * out. Returns `{ need }` when the tables reach past the bytes given.
 */
export function parseCogHeader(buf: Uint8Array): CogImage[] | { need: number } | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (buf.length < 8 || view.getUint16(0, true) !== 0x4949 || view.getUint16(2, true) !== 42) return null
  const u16 = (o: number) => view.getUint16(o, true)
  const u32 = (o: number) => view.getUint32(o, true)
  const images: CogImage[] = []
  let need = 0
  let offset = u32(4)
  for (let guard = 0; offset !== 0 && guard < 64; guard++) {
    if (offset + 2 > buf.length) return { need: offset + 4096 }
    const count = u16(offset)
    const end = offset + 2 + count * 12 + 4
    if (end > buf.length) return { need: end }
    const tags = new Map<number, { type: number; count: number; at: number }>()
    for (let k = 0; k < count; k++) {
      const e = offset + 2 + k * 12
      tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), at: e + 8 })
    }
    const values = (tag: number): number[] | null => {
      const t = tags.get(tag)
      if (!t || (t.type !== 3 && t.type !== 4)) return null
      const size = t.type === 3 ? 2 : 4
      const at = t.count * size <= 4 ? t.at : u32(t.at)
      if (at + t.count * size > buf.length) {
        need = Math.max(need, at + t.count * size)
        return null
      }
      const out = new Array<number>(t.count)
      for (let i = 0; i < t.count; i++) out[i] = size === 2 ? u16(at + 2 * i) : u32(at + 4 * i)
      return out
    }
    const one = (tag: number) => values(tag)?.[0]
    const isMask = one(262) === 4
    if (!isMask) {
      const width = one(256)
      const offsets = values(324)
      const counts = values(325)
      const ok = one(258) === 8 && one(277) === 1 && one(259) === 8 && (one(317) ?? 1) === 1 && one(322) === CANOPY_BLOCK && one(323) === CANOPY_BLOCK
      if (width && offsets && counts && ok && offsets.length === counts.length) images.push({ width, offsets, counts })
    }
    offset = u32(end - 4)
  }
  if (need > buf.length) return { need }
  return images.sort((a, b) => b.width - a.width)
}
