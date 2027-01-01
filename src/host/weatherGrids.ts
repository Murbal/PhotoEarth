import {
  cloudByte,
  rainByte,
  weatherModel,
  WEATHER_GRID_URL,
  type WeatherGridRequest,
  type WeatherGridResult,
  type WeatherModel,
  type WeatherModelId,
  type WeatherRunResult,
  type WeatherWindow
} from '@shared/weatherGrid'
import type { HttpClient } from './network'
import { copyChunk, decodeIndex, joinRanges, parseOmTail, windowChunks, type OmGrid, type OmWindow } from './omFile'

const MAX_CONCURRENT = 8
const TIMEOUT_MS = 20000
/** Downloading this many bytes in between is quicker than another request. */
const JOIN_GAP = 48 * 1024
/** Models are updated every few hours. */
const RUN_MAX_AGE_MS = 15 * 60_000
/** Directories and indexes of open files, 120–200 kB each. */
const FILE_CACHE = 60

const VARIABLES = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'precipitation'] as const

interface OpenFile {
  url: string
  grids: OmGrid[]
  /** Where each chunk starts, per grid. */
  indexes: Float64Array[]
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
  private readonly runs = new Map<WeatherModelId, { at: number; job: Promise<WeatherRunResult> }>()
  private readonly files = new Map<string, Promise<OpenFile>>()
  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(
    private readonly http: HttpClient,
    private readonly now: () => number = Date.now
  ) {}

  run(id: WeatherModelId): Promise<WeatherRunResult> {
    const known = this.runs.get(id)
    if (known && this.now() - known.at < RUN_MAX_AGE_MS) return known.job
    const job = this.http.request(`${WEATHER_GRID_URL}${id}/latest.json`, {}, TIMEOUT_MS).then((res): WeatherRunResult => {
      const run = res.status === 200 ? parseRun(res.body) : null
      if (run) return { status: 'ok', run: { model: id, ...run } }
      this.runs.delete(id)
      return { status: 'error' }
    })
    this.runs.set(id, { at: this.now(), job })
    return job
  }

  async grid(req: WeatherGridRequest): Promise<WeatherGridResult> {
    try {
      const model = weatherModel(req.model)
      const parts = model && splitWindow(model, req.window)
      if (!model || !parts) return { status: 'outside' }
      const file = await this.open(model, `${WEATHER_GRID_URL}${model.id}/${weatherFilePath(req.run, req.time)}`)
      const { rows, columns } = req.window
      const values = file.grids.map(() => new Float32Array(rows * columns))
      for (const { part, at } of parts) {
        const read = await this.read(file, part)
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

  private open(model: WeatherModel, url: string): Promise<OpenFile> {
    let job = this.files.get(url)
    this.files.delete(url)
    if (!job) {
      job = this.readDirectory(model, url)
      job.catch(() => this.files.delete(url))
    }
    // Most recently used last.
    this.files.set(url, job)
    while (this.files.size > FILE_CACHE) this.files.delete(this.files.keys().next().value!)
    return job
  }

  private async readDirectory(model: WeatherModel, url: string): Promise<OpenFile> {
    let bytes = model.tailBytes
    for (let attempt = 0; attempt < 3; attempt++) {
      const tail = await this.fetch(url, `bytes=-${bytes}`)
      const parsed = parseOmTail(tail)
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
          return decodeIndex(g, at >= 0 ? tail.subarray(at, at + g.indexSize) : await this.fetchRange(url, g.indexOffset, g.indexOffset + g.indexSize))
        })
      )
      return { url, grids, indexes }
    }
    throw new Error('Weather file directory too large')
  }

  /** The window's values of each variable. */
  private async read(file: OpenFile, w: OmWindow): Promise<Float32Array[]> {
    const wanted = file.grids.flatMap((grid, v) =>
      windowChunks(grid, w).map((chunk) => ({ grid, v, chunk, start: file.indexes[v][chunk], end: file.indexes[v][chunk + 1] }))
    )
    const ranges = joinRanges(wanted, JOIN_GAP)
    const loaded = await Promise.all(ranges.map(async (r) => ({ ...r, bytes: await this.fetchRange(file.url, r.start, r.end) })))
    const out = file.grids.map(() => new Float32Array(w.rows * w.columns))
    for (const { grid, v, chunk, start, end } of wanted) {
      const from = loaded.find((r) => r.start <= start && r.end >= end)
      if (!from) throw new Error('Weather chunk missing')
      copyChunk(grid, w, chunk, from.bytes.subarray(start - from.start, end - from.start), out[v])
    }
    return out
  }

  private async fetchRange(url: string, start: number, end: number): Promise<Uint8Array> {
    const bytes = await this.fetch(url, `bytes=${start}-${end - 1}`)
    if (bytes.length !== end - start) throw new Error('Weather file cut short')
    return bytes
  }

  private async fetch(url: string, range: string): Promise<Uint8Array> {
    if (this.active >= MAX_CONCURRENT) await new Promise<void>((r) => this.waiting.push(r))
    this.active++
    try {
      const res = await this.http.requestBytes(url, TIMEOUT_MS, { Range: range })
      if (res.status !== 206) throw new Error(`HTTP ${res.status}`)
      return res.body
    } finally {
      this.active--
      this.waiting.shift()?.()
    }
  }
}
