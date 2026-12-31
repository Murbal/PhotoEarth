import { CANOPY_BLOCK, CANOPY_ZOOM, canopyBlocksPerTile, canopyPixelSize, quadkey, WEB_MERCATOR_HALF, type CanopyBlockResult } from '@shared/canopy'
import { LIDAR_MAX_OVERVIEW, mayHaveLidar, SURFACE_SCALE } from '@shared/surface'
import { canopyOverviewFor, latticeNodes, mercatorX, mercatorY, rasterizeCanopy, type CanopyRaster } from '../../lib/canopy'
import type { LocalFrame } from '../shadows/HeightField'
import { yieldToMain } from '../shadows/HeightField'

/** Decoded blocks kept (512 kB each). */
const CACHE_LIMIT = 120
/** A grid needing more blocks than this is skipped (it can't happen at the sizes the tools use). */
const MAX_BLOCKS = 400
const STRIDE = 8
const SLICE_MS = 4
const MAX_LATITUDE = (85 * Math.PI) / 180

/** Signed decimetres (shared/surface.ts); null: open ground. */
type Block = Int16Array | null
interface Fetched {
  block: Block
  /** Laser-scan data that should have been there failed: CHMv2 stands in until asked again. */
  partial: boolean
}

export interface CanopyGrid {
  /**
   * n × n heights in metres, row 0 at the south, laid out like the terrain level: > 0 trees
   * that tall, < 0 a building that tall (Tyrol only), 0 open ground.
   */
  heights: Float32Array
  /** False when some blocks failed to load (those areas count as open ground, or CHMv2 only). */
  complete: boolean
  /** Some blocks failed to load with nothing to stand in for them. */
  missing: boolean
}

/**
 * What stands on the terrain grids: Meta / WRI's CHMv2 tree heights, and in Tyrol Land Tirol's
 * laser-scanned trees and buildings. Blocks are read through main (host/canopy.ts) at the
 * overview that matches the grid's cell size, cached in memory, and resampled: a cell counts
 * as tall as its tallest sample (keeping whether that's a tree or a building).
 */
export class CanopyField {
  static readonly shared = new CanopyField((req) => window.photoearth.canopy.block(req))

  private readonly cache = new Map<number, Promise<Fetched | 'error'>>()

  constructor(private readonly fetchBlock: typeof window.photoearth.canopy.block) {}

  async load(frame: LocalFrame, cx: number, cy: number, half: number, n: number, cancelled: () => boolean): Promise<CanopyGrid | null> {
    const cell = (2 * half) / n
    const centre = frame.toCartographic(cx, cy)
    const cellMercator = cell / Math.max(0.05, Math.cos(centre.latitude))
    // Laser-scan blocks are four times the data of CHMv2 ones, and classified per pixel: in
    // Tyrol the grids read one overview coarser (pixels about a cell wide instead of half).
    const fine = canopyOverviewFor(cellMercator)
    const lidar = mayHaveLidar((centre.longitude * 180) / Math.PI, (centre.latitude * 180) / Math.PI) && fine + 1 <= LIDAR_MAX_OVERVIEW
    const overview = lidar ? fine + 1 : fine
    const pixel = canopyPixelSize(overview)

    const nodes = latticeNodes(n, STRIDE)
    const nodeX = new Float64Array(nodes * nodes)
    const nodeY = new Float64Array(nodes * nodes)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let kj = 0; kj < nodes; kj++) {
      for (let ki = 0; ki < nodes; ki++) {
        const c = frame.toCartographic(cx - half + (ki * STRIDE + 0.5) * cell, cy - half + (kj * STRIDE + 0.5) * cell)
        // Unwrapped around the frame's longitude, so a grid across the antimeridian stays contiguous.
        const lon = frame.longitude + (c.longitude - frame.longitude - 2 * Math.PI * Math.round((c.longitude - frame.longitude) / (2 * Math.PI)))
        const x = mercatorX(lon)
        const y = mercatorY(Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, c.latitude)))
        nodeX[kj * nodes + ki] = x
        nodeY[kj * nodes + ki] = y
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
      }
    }

    const per = canopyBlocksPerTile(overview)
    const worldBlocks = (1 << CANOPY_ZOOM) * per
    const worldPixels = worldBlocks * CANOPY_BLOCK
    const toPx = (mx: number) => Math.floor((mx + WEB_MERCATOR_HALF) / pixel)
    const toPy = (my: number) => Math.floor((WEB_MERCATOR_HALF - my) / pixel)
    const margin = cellMercator
    const bx0 = Math.floor(toPx(minX - margin) / CANOPY_BLOCK)
    const bx1 = Math.floor(toPx(maxX + margin) / CANOPY_BLOCK)
    const by0 = Math.max(0, Math.floor(toPy(maxY + margin) / CANOPY_BLOCK))
    const by1 = Math.min(worldBlocks - 1, Math.floor(toPy(minY - margin) / CANOPY_BLOCK))
    if ((bx1 - bx0 + 1) * (by1 - by0 + 1) > MAX_BLOCKS) return null

    const blocks = new Map<number, Block>()
    let complete = true
    let missing = false
    const jobs: Array<Promise<void>> = []
    for (let by = by0; by <= by1; by++) {
      for (let b = bx0; b <= bx1; b++) {
        const bx = ((b % worldBlocks) + worldBlocks) % worldBlocks
        const key = by * worldBlocks + bx
        jobs.push(
          this.block(overview, bx, by, per).then((r) => {
            if (r === 'error') {
              complete = false
              missing = true
            } else {
              blocks.set(key, r.block)
              if (r.partial) complete = false
            }
          })
        )
      }
    }
    await Promise.all(jobs)
    if (cancelled()) return null

    let lastKey = -1
    let last: Block = null
    const lookup = (px: number, py: number): number => {
      if (py < 0 || py >= worldPixels) return 0
      const x = ((px % worldPixels) + worldPixels) % worldPixels
      const key = Math.floor(py / CANOPY_BLOCK) * worldBlocks + Math.floor(x / CANOPY_BLOCK)
      if (key !== lastKey) {
        lastKey = key
        last = blocks.get(key) ?? null
      }
      if (!last) return 0
      return last[(py % CANOPY_BLOCK) * CANOPY_BLOCK + (x % CANOPY_BLOCK)] / SURFACE_SCALE
    }

    const raster: CanopyRaster = { n, stride: STRIDE, nodes, nodeX, nodeY, cellMercator, pixel }
    const heights = new Float32Array(n * n)
    let sliceStart = performance.now()
    for (let j = 0; j < n; j += 16) {
      rasterizeCanopy(raster, lookup, heights, j, Math.min(n, j + 16))
      if (performance.now() - sliceStart >= SLICE_MS) {
        await yieldToMain()
        if (cancelled()) return null
        sliceStart = performance.now()
      }
    }
    return { heights, complete, missing }
  }

  private block(overview: number, bx: number, by: number, per: number): Promise<Fetched | 'error'> {
    const key = (overview * 2 ** 16 + by) * 2 ** 16 + bx
    let job = this.cache.get(key)
    if (job) {
      this.cache.delete(key)
      this.cache.set(key, job)
      return job
    }
    const tx = Math.floor(bx / per)
    const ty = Math.floor(by / per)
    job = this.fetchBlock({ quadkey: quadkey(tx, ty, CANOPY_ZOOM), overview, bx: bx - tx * per, by: by - ty * per })
      .catch((): CanopyBlockResult => ({ status: 'error' }))
      .then((r): Fetched | 'error' => (r.status === 'ok' ? { block: r.data, partial: !!r.partial } : r.status === 'missing' ? { block: null, partial: false } : 'error'))
    this.cache.set(key, job)
    void job.then((r) => {
      if (r === 'error' || r.partial) this.cache.delete(key)
    })
    while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!)
    return job
  }
}
