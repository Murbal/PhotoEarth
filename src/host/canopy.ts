import {
  CANOPY_BASE_URL,
  CANOPY_BLOCK,
  CANOPY_HEADER_BYTES,
  CANOPY_OVERVIEWS,
  CANOPY_TILE_PIXELS,
  canopyBlocksPerTile,
  parseCogHeader,
  type CanopyBlockRequest,
  type CanopyBlockResult,
  type ChmBlockResult,
  type CogImage
} from '@shared/canopy'
import { chmSurface, classifySurface, globalBlock, LIDAR_MAX_OVERVIEW } from '@shared/surface'
import { inflated } from './deflate'
import { joinPath, type HostFs } from './fs'
import type { HttpClient } from './network'
import { TirolReader } from './tirol'

const MAX_CONCURRENT = 8
const TIMEOUT_MS = 20000
/** A header is ~90 kB; this keeps the tiles of a few hundred km. */
const HEADER_CACHE = 160

type Header = CogImage[] | 'missing'

async function fetchRange(http: HttpClient, url: string, from: number, to: number): Promise<Uint8Array | 'missing'> {
  const res = await http.requestBytes(url, TIMEOUT_MS, { Range: `bytes=${from}-${to}` })
  // S3 answers 403 for keys that don't exist in a public bucket without list rights.
  if (res.status === 404 || res.status === 403) return 'missing'
  if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`)
  return res.status === 200 ? res.body.subarray(from, to + 1) : res.body
}

/**
 * Reads single canopy-height blocks out of the CHMv2 tiles by HTTP range. Tile headers are
 * cached in memory (decoded blocks are cached by the renderer).
 */
export class CanopyReader {
  private readonly headers = new Map<string, Promise<Header>>()
  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(private readonly http: HttpClient) {}

  async block(req: CanopyBlockRequest): Promise<ChmBlockResult> {
    try {
      const url = `${CANOPY_BASE_URL}${req.quadkey}.tif`
      const header = await this.header(req.quadkey, url)
      if (header === 'missing') return { status: 'missing' }
      const image = header[req.overview]
      const per = canopyBlocksPerTile(req.overview)
      const index = req.by * per + req.bx
      const offset = image.offsets[index]
      const size = image.counts[index]
      if (!offset || !size) return { status: 'missing' }
      const raw = await this.limited(() => fetchRange(this.http, url, offset, offset + size - 1))
      if (raw === 'missing') return { status: 'missing' }
      const data = await inflated(raw)
      if (data.length !== CANOPY_BLOCK * CANOPY_BLOCK) return { status: 'error' }
      return { status: 'ok', data }
    } catch {
      return { status: 'error' }
    }
  }

  private header(quadkey: string, url: string): Promise<Header> {
    let job = this.headers.get(quadkey)
    if (job) {
      this.headers.delete(quadkey)
      this.headers.set(quadkey, job)
      return job
    }
    job = this.limited(() => this.readHeader(url))
    this.headers.set(quadkey, job)
    job.catch(() => this.headers.delete(quadkey))
    while (this.headers.size > HEADER_CACHE) this.headers.delete(this.headers.keys().next().value!)
    return job
  }

  private async readHeader(url: string): Promise<Header> {
    let bytes = CANOPY_HEADER_BYTES
    for (let attempt = 0; attempt < 3; attempt++) {
      const buf = await fetchRange(this.http, url, 0, bytes - 1)
      if (buf === 'missing') return 'missing'
      const parsed = parseCogHeader(buf)
      if (!parsed) throw new Error('Not a canopy GeoTIFF')
      if ('need' in parsed) {
        bytes = parsed.need
        continue
      }
      const ok = parsed.length >= CANOPY_OVERVIEWS && parsed.slice(0, CANOPY_OVERVIEWS).every((img, i) => img.width === CANOPY_TILE_PIXELS >> i && img.offsets.length === canopyBlocksPerTile(i) ** 2)
      if (!ok) throw new Error('Unexpected canopy tile layout')
      return parsed.slice(0, CANOPY_OVERVIEWS)
    }
    throw new Error('Canopy header too large')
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

/**
 * What stands on the ground per block (shared/surface.ts): CHMv2 trees everywhere, and in Tyrol
 * at the finer overviews, laser-scan trees and buildings. Classified Tyrol blocks are cached
 * on disk; a failed laser-scan read falls back to CHMv2 and is flagged so the renderer retries.
 */
export class SurfaceReader {
  private readonly chm: CanopyReader
  private readonly tirol: TirolReader

  constructor(http: HttpClient, fs: HostFs, cacheDir: string) {
    this.chm = new CanopyReader(http)
    this.tirol = new TirolReader(http, fs, joinPath(cacheDir, 'tirol'))
  }

  async block(req: CanopyBlockRequest): Promise<CanopyBlockResult> {
    const g = globalBlock(req.quadkey, req.overview, req.bx, req.by)
    const key = `${req.overview}-${g.bx}-${g.by}.bin`
    const lidar = req.overview <= LIDAR_MAX_OVERVIEW
    if (lidar) {
      const hit = await this.tirol.cached(key)
      if (hit) return { status: 'ok', data: hit }
    }
    const [chm, ndsm] = await Promise.all([
      this.chm.block(req),
      lidar ? this.tirol.ndsm(req.overview, g.bx, g.by).catch((): 'error' => 'error') : ('missing' as const)
    ])
    if (chm.status === 'error') return { status: 'error' }
    const chmData = chm.status === 'ok' ? chm.data : new Uint8Array(CANOPY_BLOCK * CANOPY_BLOCK)
    if (ndsm === 'error') {
      return chm.status === 'ok' ? { status: 'ok', data: chmSurface(chmData), partial: true } : { status: 'error' }
    }
    if (ndsm === 'missing') return chm.status === 'ok' ? { status: 'ok', data: chmSurface(chmData) } : { status: 'missing' }
    const data = classifySurface(ndsm, chmData, req.overview)
    void this.tirol.store(key, data)
    return { status: 'ok', data }
  }
}
