import { CANOPY_BLOCK, canopyPixelSize } from '@shared/canopy'
import { blockBounds, ndsmOf, parseFloatTiff, TIROL_WCS_URL, tirolCoveragesFor } from '@shared/surface'
import { deflated, inflated } from './deflate'
import { joinPath, type HostFs } from './fs'
import type { HttpClient } from './network'

/** A public state server: a few requests at a time. */
const MAX_CONCURRENT = 4
const TIMEOUT_MS = 20000
const ATTEMPTS = 2
/** Disk cache of classified blocks (CC BY 4.0 data), pruned oldest first past this size. */
const CACHE_BYTES = 300 * 1024 * 1024

type Fetched = Float32Array | 'missing'

/**
 * Height above ground for one canopy block from Land Tirol's 50 cm laser scan: the surface and
 * terrain models, read through the state's WCS already resampled to the block's Web Mercator
 * grid. Finished blocks (classified by the caller) are cached on disk.
 */
export class TirolReader {
  private active = 0
  private readonly waiting: Array<() => void> = []
  private cacheSize = 0
  /** Cached files and their sizes, oldest first; null until the folder has been read. */
  private cacheFiles: Map<string, number> | null = null

  constructor(
    private readonly http: HttpClient,
    private readonly fs: HostFs,
    private readonly cacheDir: string
  ) {}

  /** NaN where there's no scan; 'missing' when the block is outside both grids. Throws when the server fails. */
  async ndsm(overview: number, bx: number, by: number): Promise<Fetched> {
    const bounds = blockBounds(overview, bx, by)
    const coverages = tirolCoveragesFor(bounds)
    if (coverages.length === 0) return 'missing'
    let merged: Float32Array | null = null
    for (const suffix of coverages) {
      const [dom, dgm] = await Promise.all([
        this.coverage(`Oberflaechenmodell_50cm_${suffix}`, bounds, overview),
        this.coverage(`Gelaendemodell_50cm_${suffix}`, bounds, overview)
      ])
      if (dom === 'missing' || dgm === 'missing') continue
      const nd = ndsmOf(dom, dgm)
      if (!merged) merged = nd
      else for (let i = 0; i < nd.length; i++) if (merged[i] !== merged[i]) merged[i] = nd[i]
    }
    return merged ?? 'missing'
  }

  async cached(key: string): Promise<Int16Array | null> {
    if (!this.cacheIndex().has(key)) return null
    try {
      const raw = await inflated(this.fs.readBytes(joinPath(this.cacheDir, key)))
      if (raw.length !== CANOPY_BLOCK * CANOPY_BLOCK * 2) return null
      return new Int16Array(raw.buffer as ArrayBuffer, raw.byteOffset, CANOPY_BLOCK * CANOPY_BLOCK)
    } catch {
      return null
    }
  }

  async store(key: string, data: Int16Array): Promise<void> {
    try {
      const bytes = await deflated(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      const files = this.cacheIndex()
      this.fs.writeBytes(joinPath(this.cacheDir, key), bytes)
      this.cacheSize += bytes.length - (files.get(key) ?? 0)
      files.delete(key)
      files.set(key, bytes.length)
      for (const [old, size] of files) {
        if (this.cacheSize <= CACHE_BYTES) break
        files.delete(old)
        this.cacheSize -= size
        this.fs.remove(joinPath(this.cacheDir, old))
      }
    } catch {
      /* a cache that can't be written just isn't used */
    }
  }

  private cacheIndex(): Map<string, number> {
    if (this.cacheFiles) return this.cacheFiles
    this.cacheFiles = new Map()
    const found = this.fs.list(this.cacheDir).flatMap((name) => {
      const info = this.fs.stat(joinPath(this.cacheDir, name))
      return info ? [{ name, ...info }] : []
    })
    for (const { name, size } of found.sort((a, b) => a.modified - b.modified)) {
      this.cacheFiles.set(name, size)
      this.cacheSize += size
    }
    return this.cacheFiles
  }

  private async coverage(name: string, b: ReturnType<typeof blockBounds>, overview: number): Promise<Fetched> {
    const url =
      `${TIROL_WCS_URL}?SERVICE=WCS&VERSION=1.0.0&REQUEST=GetCoverage&COVERAGE=${name}` +
      `&CRS=EPSG:3857&RESPONSE_CRS=EPSG:3857&BBOX=${b.west},${b.south},${b.east},${b.north}` +
      `&WIDTH=${CANOPY_BLOCK}&HEIGHT=${CANOPY_BLOCK}&FORMAT=GeoTIFF`
    let lastError: unknown
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      try {
        const res = await this.limited(() => this.http.requestBytes(url, TIMEOUT_MS))
        // The service answers 404 for a box outside the grid's extent.
        if (res.status === 404) return 'missing'
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
        const raster = parseFloatTiff(res.body)
        if (!raster || raster.width !== CANOPY_BLOCK || raster.height !== CANOPY_BLOCK) throw new Error('Unexpected coverage')
        // The grid must be the block's own, or the heights would land beside their trees.
        const pixel = canopyPixelSize(overview)
        if (raster.origin && (Math.abs(raster.origin.x - b.west) > pixel / 2 || Math.abs(raster.origin.y - b.north) > pixel / 2)) {
          throw new Error('Coverage off the requested grid')
        }
        return raster.data
      } catch (err) {
        lastError = err
      }
    }
    throw lastError
  }

  private async limited<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENT) await new Promise<void>((r) => this.waiting.push(r))
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.waiting.shift()?.()
    }
  }
}
