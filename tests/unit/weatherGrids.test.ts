import { describe, expect, it, vi } from 'vitest'
import { cloudByte, rainByte, WEATHER_MODELS, type WeatherModel, type WeatherRunResult } from '@shared/weatherGrid'
import type { HttpClient } from '../../src/host/network'
import { decodeChunk, decodeIndex, joinRanges, OmFormatError, parseOmTail, windowChunks, type OmGrid } from '../../src/host/omFile'
import { parseRun, splitWindow, WeatherGridReader, weatherFilePath } from '../../src/host/weatherGrids'

const bytes = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, 'base64'))

/** FNV-1a over the numbers, to compare a whole chunk. */
function hash(values: ArrayLike<number>): number {
  let h = 2166136261
  for (let i = 0; i < values.length; i++) h = Math.imul(h ^ (values[i] & 0xffff), 16777619) >>> 0
  return h
}

// Chunks of real forecasts (Open-Meteo, CC BY 4.0), with what Open-Meteo's own reader makes of them.
const CHUNKS = [
  {
    what: 'outliers listed after the numbers and marked by bits',
    data: 'j2JCARFiAAEAEESIAAARZgAAQAGECQIQYIQBAhBgiAEAEAYIt/0fgAJlFEYxVFEUKVLFUBhKlUQyZmZmZmZmZmZmZmYGgAIoUxTmYkpRzMooSRmYoiizZmZmZmZmZmZmZmZmJoACAYZhZjUMw8ysGAaYmTGMAZmZmZmZmZmZmZmZGYACM2MYMKZKAQAMGAPjqTI2AGZmZmZmZmZmZmYGgAJjpgDGwIytgIcZgw0UUxgoZmZmZmZmZmZmZmYGgAIzBjZjpsBgxoyNzYwpG5gZZmZmZmZmZmZmZmZmZgYCEkgYEgYGBpIhgWFgSEhIYBIShoGBgYGEIWEYBgYSEhg=',
    start: [3938, 3937, 3937, 3937, 3937, 3937],
    end: [3909, 3909, 3908],
    hash: 562269751
  },
  {
    what: 'negative numbers',
    data: 'wO3/AqIQAqmoVoogggkgkIhiopEAQESCiEEFEkKhCEKEAUiCAgkkAFgCpEEoAlSFClqFIUKYRiSISBUWKKhQRYAKYBECAgilRBiKZAESBIlKIIFSAARKBIRoGIEhFkYpEAChUgikAolCFIlCICkWkmElmgAhWEQQoGQakCEoEBAmZAiSQWgUAgBAAIBGCKEWGCAECCIUQCmUaGCQkGBolZFiBBgohRJgApBgZJiQYWqAgVYEKAoQEKWQAGECglRUqahAEYZkCBoAgAIKgPf7AvYA9gAbAwyA4ZV5mZmZmZmZmZmZmZmZmYACoDxmADDGAMMwG/C2BMAAIJmZmZmZlpmZaRY=',
    start: [-19, -18, -17, -17, -16, -15],
    end: [-46, -46, -46],
    hash: 267807010
  },
  {
    what: 'large outliers',
    data: 'p8VADgIB8dYOAgEBAgECAQICAQEHGB8+P0dJVFhgZX1+f4ACYQAAAAAAAADAChKgpCoDAGZmZmYmgAKlJkEQgEVCkJBFgiAYhIQgmZmZmZmZmZkBgAKBwARBCkAFwWAABQDzAAAAZmZmZmZmAoACgAEAgBkAoAAAE7ECGDADBpmZmZlmmYACMAY2xKQwrGAMFIhgwAAAAJZpmZZplpmZgAIYAADAAAAAAFAAAEQAIgTEmZmZCYACACMEAIABSMAAQEhh0VAAIJmZlmmZGQ==',
    start: [10181, 10181, 10181, 10181, 10181, 10181],
    end: [10207, 10207, 10207],
    hash: 3819260964
  },
  {
    what: 'mostly no values, and uncompressed outliers',
    data: 'wP9/QAH//f8fAAAAAAAAQAH/t/1+',
    start: [32767, 32767, 32767, 32767, 32767, 32767],
    end: [32767, 32767, 291],
    hash: 1419875329
  }
]

// ───────────── a small file in the same format, every number at full width ─────────────

const le = (n: number, size: number): number[] => Array.from({ length: size }, (_, i) => Math.floor(n / 256 ** i) % 256)
const float = (n: number): number[] => [...new Uint8Array(new Float32Array([n]).buffer)]

function encodeChunk(stored: number[], columns: number): number[] {
  const rows = stored.map((v, i) => (i < columns ? v : v - stored[i - columns]))
  const out = [0xc0, ...le(rows[0] & 0xffff, 2)]
  const steps = rows.slice(1).map((v, i) => v - rows[i])
  for (let i = 0; i < steps.length; i += 128) out.push(16, ...steps.slice(i, i + 128).flatMap((d) => le((d << 1) ^ (d >> 31), 2)))
  return out
}

function encodeIndex(offsets: number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < offsets.length; i += 64) {
    const part = offsets.slice(i, i + 64)
    const start = [0xe0, ...le(part[0], 3).reverse()]
    const block = [...start, 32, ...part.slice(1).flatMap((o, k) => le(o - part[k], 4))]
    out.push(...block, ...new Array<number>(4 + 1 + 63 * 4 - block.length).fill(0))
  }
  return out
}

function encodeFile(rows: number, columns: number, grids: Record<string, (row: number, column: number) => number>, scale = 10): Uint8Array {
  const out: number[] = [0x4f, 0x4d, 3]
  const entries: Array<{ offset: number; size: number }> = []
  const index = new Map<string, { offset: number; size: number }>()
  for (const [name, value] of Object.entries(grids)) {
    const offsets: number[] = []
    for (let y = 0; y < rows; y += 32) {
      for (let x = 0; x < columns; x += 32) {
        const w = Math.min(32, columns - x)
        const stored = Array.from({ length: Math.min(32, rows - y) * w }, (_, i) => {
          const v = value(y + Math.floor(i / w), x + (i % w))
          return Number.isNaN(v) ? 32767 : Math.round(v * scale)
        })
        offsets.push(out.length)
        out.push(...encodeChunk(stored, w))
      }
    }
    offsets.push(out.length)
    const packed = encodeIndex(offsets)
    index.set(name, { offset: out.length, size: packed.length })
    out.push(...packed)
  }
  for (const [name, { offset, size }] of index) {
    const entry = [20, 0, ...le(name.length, 2), ...le(0, 4), ...le(size, 8), ...le(offset, 8), ...le(2, 8), ...float(scale), ...float(0), ...[rows, columns, 32, 32].flatMap((n) => le(n, 8)), ...new TextEncoder().encode(name)]
    entries.push({ offset: out.length, size: entry.length })
    out.push(...entry)
  }
  const root = [0, 4, 0, 0, ...le(entries.length, 4), ...entries.flatMap((e) => le(e.size, 8)), ...entries.flatMap((e) => le(e.offset, 8))]
  while (out.length % 8) out.push(0)
  const rootAt = out.length
  return new Uint8Array([...out, ...root, 0x4f, 0x4d, 3, 0, 0, 0, 0, 0, ...le(rootAt, 8), ...le(root.length, 8)])
}

describe('weather file decoding', () => {
  it.each(CHUNKS)('reads a chunk with $what', ({ data, start, end, hash: expected }) => {
    const values = decodeChunk(bytes(data), 32, 32)
    expect([...values.slice(0, 6)]).toEqual(start)
    expect([...values.slice(-3)]).toEqual(end)
    expect(hash(values)).toBe(expected)
  })

  it('refuses damaged chunks', () => {
    const chunk = bytes(CHUNKS[0].data)
    expect(() => decodeChunk(chunk.slice(0, -5), 32, 32)).toThrow(OmFormatError)
    expect(() => decodeChunk(new Uint8Array([...chunk, 0]), 32, 32)).toThrow(OmFormatError)
  })

  it('reads an index with evenly spaced chunks', () => {
    const grid = { rows: 32, columns: 63 * 32, chunkRows: 32, chunkColumns: 32, indexSize: 8 } as OmGrid
    expect([...decodeIndex(grid, new Uint8Array(Buffer.from('e03a73f8c40e0000', 'hex'))).slice(0, 3)]).toEqual([3830776, 3830790, 3830804])
  })

  it('finds the grids from the end of a file, asking for more when it is too short', () => {
    const file = encodeFile(40, 70, { a: () => 1, b: (r, c) => r + c })
    const wanted = ['a', 'b']
    let parsed = parseOmTail(file.subarray(file.length - 24), wanted)
    for (let i = 0; i < 3 && 'need' in parsed; i++) parsed = parseOmTail(file.subarray(file.length - parsed.need), wanted)
    if ('need' in parsed) throw new Error('still too short')
    expect([...parsed.grids.keys()]).toEqual(['a', 'b'])
    expect(parsed.grids.get('b')).toMatchObject({ rows: 40, columns: 70, chunkRows: 32, chunkColumns: 32, scale: 10 })
    expect(() => parseOmTail(new Uint8Array(40), wanted)).toThrow(OmFormatError)
    // What isn't asked for may lie before the tail.
    const shorter = file.subarray(parsed.tailStart + 8)
    expect(parseOmTail(shorter, wanted)).toHaveProperty('need')
    const only = parseOmTail(shorter, ['b'])
    expect('need' in only ? null : [...only.grids.keys()]).toEqual(['b'])
  })

  it('lists the chunks a window touches and joins neighbouring ranges', () => {
    const grid = { rows: 100, columns: 100, chunkRows: 32, chunkColumns: 32 } as OmGrid
    expect(windowChunks(grid, { row: 31, column: 64, rows: 2, columns: 36 })).toEqual([2, 3, 6, 7])
    expect(() => windowChunks(grid, { row: 90, column: 0, rows: 20, columns: 5 })).toThrow(OmFormatError)
    expect(joinRanges([{ start: 50, end: 60 }, { start: 0, end: 10 }, { start: 12, end: 20 }, { start: 5, end: 5 }], 5, 100)).toEqual([{ start: 0, end: 20 }, { start: 50, end: 60 }])
    expect(joinRanges([{ start: 0, end: 10 }, { start: 10, end: 20 }, { start: 20, end: 30 }], 5, 20)).toEqual([{ start: 0, end: 20 }, { start: 20, end: 30 }])
  })
})

describe('WeatherGridReader', () => {
  const gfs = WEATHER_MODELS.find((m) => m.global) as WeatherModel
  const arome = WEATHER_MODELS[0]

  it('names files by run and time', () => {
    expect(weatherFilePath(Date.UTC(2027, 0, 1, 12), Date.UTC(2027, 0, 2, 3))).toBe('2027/01/01/1200Z/2027-01-02T0300.om')
  })

  it('accepts only complete runs', () => {
    const run = { completed: true, reference_time: '2027-01-01T12:00:00Z', valid_times: ['2027-01-01T12:00Z', '2027-01-01T13:00Z'] }
    expect(parseRun(JSON.stringify(run))).toEqual({ run: Date.UTC(2027, 0, 1, 12), times: [Date.UTC(2027, 0, 1, 12), Date.UTC(2027, 0, 1, 13)] })
    expect(parseRun(JSON.stringify({ ...run, completed: false }))).toBeNull()
    expect(parseRun(JSON.stringify({ ...run, valid_times: ['2027-01-01T13:00Z', '2027-01-01T12:00Z'] }))).toBeNull()
    expect(parseRun('<html>')).toBeNull()
  })

  it('splits a window where the columns go around the Earth', () => {
    expect(splitWindow(gfs, { row: 5, column: -2, rows: 3, columns: 6 })).toEqual([
      { part: { row: 5, column: 3070, rows: 3, columns: 2 }, at: 0 },
      { part: { row: 5, column: 0, rows: 3, columns: 4 }, at: 2 }
    ])
    expect(splitWindow(arome, { row: 5, column: -2, rows: 3, columns: 6 })).toBeNull()
    expect(splitWindow(gfs, { row: -1, column: 0, rows: 3, columns: 6 })).toBeNull()
  })

  /** Serves a small file as `model`'s, which takes on its size. */
  function serve(grids: Record<string, (row: number, column: number) => number>) {
    const file = encodeFile(40, 70, grids)
    const requestBytes = vi.fn(async (_url: string, _timeout: number, headers?: Record<string, string>) => {
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(headers!.Range)!
      return { status: 206, body: from ? file.slice(Number(from), Number(to) + 1) : file.slice(Math.max(0, file.length - Number(to))) }
    })
    const size = { rows: arome.rows, columns: arome.columns }
    Object.assign(arome, { rows: 40, columns: 70 })
    return { reader: new WeatherGridReader({ requestBytes } as unknown as HttpClient), requestBytes, restore: () => Object.assign(arome, size) }
  }
  const request = { model: arome.id, run: 0, time: 3600_000, hours: 2, window: { row: 30, column: 60, rows: 4, columns: 3 } }

  it('reads a window across chunks, from the north', async () => {
    const { reader, requestBytes, restore } = serve({
      cloud_cover_low: (r) => r,
      cloud_cover_mid: (_, c) => c,
      cloud_cover_high: () => 100,
      precipitation: (r) => (r === 33 ? NaN : 4)
    })
    try {
      const result = await reader.grid(request)
      if (result.status !== 'ok') throw new Error(result.status)
      const cell = (row: number, column: number) => [...result.data.slice(4 * (row * 3 + column), 4 * (row * 3 + column) + 4)]
      expect(cell(0, 0)).toEqual([cloudByte(33), cloudByte(60), 255, 0])
      expect(cell(3, 2)).toEqual([cloudByte(30), cloudByte(62), 255, rainByte(2)])
      // The directory and the parts of the file are kept.
      const before = requestBytes.mock.calls.length
      expect((await reader.grid({ ...request, window: { row: 33, column: 61, rows: 3, columns: 3 } })).status).toBe('ok')
      expect(requestBytes.mock.calls.length).toBe(before)
    } finally {
      restore()
    }
  })

  it('says when the model has no values in part of the window', async () => {
    const { reader, restore } = serve({
      cloud_cover_low: (r, c) => (r === 32 && c === 61 ? NaN : 0),
      cloud_cover_mid: () => 0,
      cloud_cover_high: () => 0,
      precipitation: () => 0
    })
    try {
      expect(await reader.grid(request)).toEqual({ status: 'outside' })
    } finally {
      restore()
    }
  })

  it('reports files it cannot read, and tries again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const requestBytes = vi.fn(async (_url: string, _timeout: number, _headers?: Record<string, string>) => ({ status: 0, body: new Uint8Array() }))
    const reader = new WeatherGridReader({ requestBytes } as unknown as HttpClient)
    expect(await reader.grid(request)).toEqual({ status: 'error' })
    expect(await reader.grid(request)).toEqual({ status: 'error' })
    // Besides those that only open connections.
    expect(requestBytes.mock.calls.filter(([, , h]) => h!.Range !== 'bytes=0-0')).toHaveLength(2)
    warn.mockRestore()
  })

  it('asks first for what someone waits for, the latest first, and leaves it room', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const asked: number[] = []
    const answers: Array<() => void> = []
    const requestBytes = vi.fn((url: string, _timeout: number, headers?: Record<string, string>) => {
      if (headers!.Range === 'bytes=0-0') return Promise.resolve({ status: 206, body: new Uint8Array(1) })
      asked.push(Number(/T(\d\d)00\.om$/.exec(url)![1]))
      return new Promise((answer) => answers.push(() => answer({ status: 0, body: new Uint8Array() })))
    })
    const reader = new WeatherGridReader({ requestBytes } as unknown as HttpClient)
    const ask = (hour: number, ahead: boolean) => reader.grid({ ...request, time: hour * 3600_000, ahead })
    const jobs = Array.from({ length: 10 }, (_, i) => ask(i, true))
    await vi.waitFor(() => expect(asked).toEqual([0, 1, 2, 3, 4, 5, 6, 7]))
    jobs.push(...[11, 12, 13, 14, 15, 16].map((hour) => ask(hour, false)))
    await vi.waitFor(() => expect(asked.slice(8)).toEqual([11, 12, 13, 14]))
    for (let i = 0; i < jobs.length; i++) {
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(i))
      answers[i]()
    }
    await Promise.all(jobs)
    expect(asked.slice(12)).toEqual([16, 15, 8, 9])
    warn.mockRestore()
  })

  it('asks for a model’s latest run at most every quarter of an hour, unless it failed', async () => {
    let now = 0
    let body = 'broken'
    const asked = vi.fn()
    const http = {
      requestBytes: async (_url: string, _timeout: number, headers?: object) => {
        if (!headers) asked()
        return { status: 200, body: new TextEncoder().encode(body) }
      }
    }
    const reader = new WeatherGridReader(http as unknown as HttpClient, () => now)
    expect(await reader.run(gfs.id)).toEqual({ status: 'error' })
    body = JSON.stringify({ completed: true, reference_time: '2027-01-01T12:00Z', valid_times: ['2027-01-01T12:00Z', '2027-01-01T13:00Z'] })
    expect((await reader.run(gfs.id)).status).toBe('ok')
    await reader.run(gfs.id)
    expect(asked).toHaveBeenCalledTimes(2)
    // The one known serves until the newer one is there.
    const hour = (result: WeatherRunResult) => result.status === 'ok' && new Date(result.run.run).getUTCHours()
    body = body.replace('01T12:00Z', '01T06:00Z')
    now = 16 * 60_000
    expect(hour(await reader.run(gfs.id))).toBe(12)
    expect(asked).toHaveBeenCalledTimes(3)
    await vi.waitFor(async () => expect(hour(await reader.run(gfs.id))).toBe(6))
    // A failure doesn't lose it, unless it is hours old.
    body = 'broken'
    now += 16 * 60_000
    await reader.run(gfs.id)
    expect(hour(await reader.run(gfs.id))).toBe(6)
    now += 7 * 3600_000
    expect(await reader.run(gfs.id)).toEqual({ status: 'error' })
  })
})
