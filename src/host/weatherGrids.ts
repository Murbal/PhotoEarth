import {
  cloudByte,
  rainByte,
  weatherModel,
  WEATHER_GRID_URLS,
  type WeatherGridRequest,
  type WeatherGridResult,
  type WeatherModel,
  type WeatherModelId,
  type WeatherRunResult,
  type WeatherWindow
} from '@shared/weatherGrid'
import type { HttpClient } from './network'
import { copyChunk, decodeIndex, joinRanges, parseOmTail, windowChunks, type ByteRange, type OmGrid, type OmWindow } from './omFile'

/** Requests at once to each name of the server: Chromium opens no more connections. */
const PER_HOST = 6
/** Loading ahead leaves some connections free for what someone waits for. */
const MAX_AHEAD = 8
/** The server closes connections that are unused for a while. */
const CONNECTION_IDLE_MS = 5000
const TIMEOUT_MS = 20000
/** Downloading this many bytes in between is quicker than another request. */
const JOIN_GAP = 48 * 1024
/** A connection starts slowly, so several requests of this many bytes are quicker than a large one. */
const MAX_RANGE = 96 * 1024
/** How often to look for a newer forecast: models are updated every few hours. */
const RUN_MAX_AGE_MS = 15 * 60_000
/** Up to this age the one known serves while a newer one is looked for: its files stay for days. */
const RUN_SERVES_MS = 6 * 3600_000
/** Directories and indexes of open files, 40–100 kB each. */
const FILE_CACHE = 60
/** Downloaded parts of files kept, so that moving the view loads only what is new. */
const PARTS_BYTES = 64 * 1024 ** 2

const VARIABLES = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'precipitation'] as const

interface OpenFile {
  /** Below WEATHER_GRID_URLS. */
  path: string
  grids: OmGrid[]
  /** Where each chunk starts, per grid. */
  indexes: Float64Array[]
  /** What has been downloaded and is still kept. */
  parts: Part[]
}

type Part = ByteRange & { bytes: Uint8Array }

/** A request waiting for a connection. */
interface Waiting {
  /** Higher goes first: the latest request is for what the view shows now. 0: loaded ahead. */
  rank: number
  start: (host: number) => void
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** "2027/01/01/1200Z/2027-01-01T1300.om" */
export function weatherFilePath(run: number, time: number): string {
  const r = new Date(run)
  const t = new Date(time)
  const day = (d: Date, sep: string): string => [d.getUTCFullYear(), pad(d.getUTCMonth() + 1), pad(d.getUTCDate())].join(sep)
  return `${day(r, '/')}/${pad(r.getUTCHours())}${pad(r.getUTCMinutes())}Z/${day(t, '-')}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}.om`
}

/** A model's latest.json: when the forecast was started and the instants it covers. */
export function parseRun(body: string): { run: number; times: number[] } | null {
  try {
    const json = JSON.parse(body) as { completed?: unknown; reference_time?: unknown; valid_times?: unknown }
    if (json.completed !== true || typeof json.reference_time !== 'string' || !Array.isArray(json.valid_times)) return null
    const run = Date.parse(json.reference_time)
    const times = json.valid_times.map((t) => (typeof t === 'string' ? Date.parse(t) : NaN))
    if (!Number.isFinite(run) || times.length < 2 || !times.every((t, i) => Number.isFinite(t) && (i === 0 || t > times[i - 1]))) return null
    return { run, times }
  } catch {
    return null
  }
}

/** A window as parts that don't cross the grid's edge, with the column each starts at in the window. */
export function splitWindow(model: WeatherModel, w: WeatherWindow): Array<{ part: OmWindow; at: number }> | null {
  if (w.row < 0 || w.row + w.rows > model.rows || w.columns > model.columns) return null
  if (!model.global) return w.column < 0 || w.column + w.columns > model.columns ? null : [{ part: { ...w }, at: 0 }]
  const column = ((w.column % model.columns) + model.columns) % model.columns
  const first = Math.min(w.columns, model.columns - column)
  const parts = [{ part: { ...w, column, columns: first }, at: 0 }]
  if (first < w.columns) parts.push({ part: { ...w, column: 0, columns: w.columns - first }, at: first })
  return parts
}

/** Reads parts of Open-Meteo's forecast grids by HTTP range. */
export class WeatherGridReader {
  private readonly runs = new Map<WeatherModelId, { foundAt: number; checkedAt: number; job: Promise<WeatherRunResult> }>()
  private readonly files = new Map<string, Promise<OpenFile>>()
  /** Requests under way, per name of the server. */
  private readonly active = WEATHER_GRID_URLS.map(() => 0)
  private activeAhead = 0
  private lastUsed = -Infinity
  private readonly waiting: Waiting[] = []
  private lastRank = 0
  /** Every part kept, oldest first. */
  private readonly kept: Array<{ file: OpenFile; part: Part }> = []
  private keptBytes = 0

  constructor(
    private readonly http: HttpClient,
    private readonly now: () => number = Date.now
  ) {}

  run(id: WeatherModelId): Promise<WeatherRunResult> {
    const now = this.now()
    const known = this.runs.get(id)
    if (known && now - known.checkedAt < RUN_MAX_AGE_MS) return known.job
    const job = this.latest(id)
    if (known && now - known.foundAt < RUN_SERVES_MS) {
      known.checkedAt = now
      void job.then((found) => found.status === 'ok' && this.runs.set(id, { foundAt: now, checkedAt: now, job }))
      return known.job
    }
    this.runs.set(id, { foundAt: now, checkedAt: now, job })
    void job.then((found) => found.status !== 'ok' && this.runs.delete(id))
    return job
  }

  private async latest(id: WeatherModelId): Promise<WeatherRunResult> {
    this.openConnections(id)
    const res = await this.http.requestBytes(`${WEATHER_GRID_URLS[0]}${id}/latest.json`, TIMEOUT_MS)
    const run = res.status === 200 ? parseRun(new TextDecoder().decode(res.body)) : null
    return run ? { status: 'ok', run: { model: id, ...run } } : { status: 'error' }
  }

  /**
   * After a pause, opens connections for the many requests that follow a first one: the server is
   * far away, and opening one takes as long as two requests. Asking for a byte does that.
   */
  private openConnections(id: WeatherModelId): void {
    const idle = this.now() - this.lastUsed > CONNECTION_IDLE_MS
    this.lastUsed = this.now()
    if (!idle) return
    for (const url of WEATHER_GRID_URLS) {
      // One is left for the first request itself.
      for (let i = 1; i < PER_HOST; i++) void this.http.requestBytes(`${url}${id}/latest.json`, TIMEOUT_MS, { Range: 'bytes=0-0' })
    }
  }

  async grid(req: WeatherGridRequest): Promise<WeatherGridResult> {
    try {
      const model = weatherModel(req.model)
      const parts = model && splitWindow(model, req.window)
      if (!model || !parts) return { status: 'outside' }
      const rank = req.ahead ? 0 : ++this.lastRank
      const file = await this.open(model, `${model.id}/${weatherFilePath(req.run, req.time)}`, rank)
      const { rows, columns } = req.window
      const values = file.grids.map(() => new Float32Array(rows * columns))
      for (const { part, at } of parts) {
        const read = await this.read(file, part, rank)
        read.forEach((from, v) => {
          for (let y = 0; y < rows; y++) values[v].set(from.subarray(y * part.columns, (y + 1) * part.columns), y * columns + at)
        })
      }
      const [low, mid, high, rain] = values
      const data = new Uint8Array(4 * rows * columns)
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const i = y * columns + x
          // An edge of the model inside the window would look like clear sky.
          if (Number.isNaN(low[i] + mid[i] + high[i])) return { status: 'outside' }
          const o = 4 * ((rows - 1 - y) * columns + x)
          data[o] = cloudByte(low[i])
          data[o + 1] = cloudByte(mid[i])
          data[o + 2] = cloudByte(high[i])
          // The start of a forecast has no rain yet.
          data[o + 3] = Number.isNaN(rain[i]) ? 0 : rainByte(rain[i] / req.hours)
        }
      }
      return { status: 'ok', data }
    } catch (error) {
      console.warn('[photoearth] weather grid failed', error)
      return { status: 'error' }
    }
  }

  private open(model: WeatherModel, path: string, rank: number): Promise<OpenFile> {
    let job = this.files.get(path)
    this.files.delete(path)
    if (!job) {
      job = this.readDirectory(model, path, rank)
      job.catch(() => this.files.delete(path))
    }
    // Most recently used last.
    this.files.set(path, job)
    while (this.files.size > FILE_CACHE) this.files.delete(this.files.keys().next().value!)
    return job
  }

  private async readDirectory(model: WeatherModel, path: string, rank: number): Promise<OpenFile> {
    if (rank > 0) this.openConnections(model.id)
    let bytes = model.tailBytes
    for (let attempt = 0; attempt < 3; attempt++) {
      const tail = await this.fetch(path, `bytes=-${bytes}`, rank)
      const parsed = parseOmTail(tail, VARIABLES)
      if ('need' in parsed) {
        bytes = parsed.need
        continue
      }
      const grids = VARIABLES.map((name) => {
        const grid = parsed.grids.get(name)
        if (!grid || grid.rows !== model.rows || grid.columns !== model.columns) throw new Error(`${model.id} has no ${name} as expected`)
        return grid
      })
      const indexes = await Promise.all(
        grids.map(async (g) => {
          const at = g.indexOffset - parsed.tailStart
          return decodeIndex(g, at >= 0 ? tail.subarray(at, at + g.indexSize) : await this.fetchRange(path, g.indexOffset, g.indexOffset + g.indexSize, rank))
        })
      )
      return { path, grids, indexes, parts: [] }
    }
    throw new Error('Weather file directory too large')
  }

  /** The window's values of each variable. */
  private async read(file: OpenFile, w: OmWindow, rank: number): Promise<Float32Array[]> {
    const wanted = file.grids.flatMap((grid, v) =>
      windowChunks(grid, w).map((chunk) => ({ grid, v, chunk, start: file.indexes[v][chunk], end: file.indexes[v][chunk + 1] }))
    )
    const holding = (parts: Part[], r: ByteRange): Part | undefined => parts.find((p) => p.start <= r.start && p.end >= r.end)
    const known = [...file.parts]
    const ranges = joinRanges(wanted.filter((r) => !holding(known, r)), JOIN_GAP, MAX_RANGE)
    const loaded = await Promise.all(ranges.map(async (r): Promise<Part> => ({ ...r, bytes: await this.fetchRange(file.path, r.start, r.end, rank) })))
    for (const part of loaded) this.keep(file, part)
    const parts = [...known, ...loaded]
    const out = file.grids.map(() => new Float32Array(w.rows * w.columns))
    for (const { grid, v, chunk, start, end } of wanted) {
      const from = holding(parts, { start, end })
      if (!from) throw new Error('Weather chunk missing')
      copyChunk(grid, w, chunk, from.bytes.subarray(start - from.start, end - from.start), out[v])
    }
    return out
  }

  private keep(file: OpenFile, part: Part): void {
    file.parts.push(part)
    this.kept.push({ file, part })
    this.keptBytes += part.bytes.length
    while (this.keptBytes > PARTS_BYTES) {
      const oldest = this.kept.shift()!
      oldest.file.parts.splice(oldest.file.parts.indexOf(oldest.part), 1)
      this.keptBytes -= oldest.part.bytes.length
    }
  }

  private async fetchRange(path: string, start: number, end: number, rank: number): Promise<Uint8Array> {
    const bytes = await this.fetch(path, `bytes=${start}-${end - 1}`, rank)
    if (bytes.length !== end - start) throw new Error('Weather file cut short')
    return bytes
  }

  private async fetch(path: string, range: string, rank: number): Promise<Uint8Array> {
    const host = await new Promise<number>((start) => {
      // Behind the others of its rank.
      const at = this.waiting.findIndex((w) => w.rank < rank)
      this.waiting.splice(at < 0 ? this.waiting.length : at, 0, { rank, start })
      this.startWaiting()
    })
    try {
      const res = await this.http.requestBytes(WEATHER_GRID_URLS[host] + path, TIMEOUT_MS, { Range: range })
      this.lastUsed = this.now()
      if (res.status !== 206) throw new Error(`HTTP ${res.status}`)
      return res.body
    } finally {
      this.active[host]--
      if (rank === 0) this.activeAhead--
      this.startWaiting()
    }
  }

  private startWaiting(): void {
    while (this.waiting.length > 0) {
      const ahead = this.waiting[0].rank === 0
      const host = this.active.indexOf(Math.min(...this.active))
      if (this.active[host] >= PER_HOST || (ahead && this.activeAhead >= MAX_AHEAD)) return
      this.active[host]++
      if (ahead) this.activeAhead++
      this.waiting.shift()!.start(host)
    }
  }
}
