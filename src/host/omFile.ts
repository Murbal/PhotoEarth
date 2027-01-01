// Reads Open-Meteo's .om files: compressed grids with an index, made for reading small parts over
// HTTP. Written from the published file layout (README of open-meteo/om-file-format) and from what
// the files contain, not from Open-Meteo's own reader: that one is GPL-2.0, which this MIT app
// can't include. Keep it that way: don't port code from it.
//
// Only what the weather layer needs: two-dimensional grids stored as scaled 16-bit whole numbers,
// in files under 256 MB.

/** The last bytes of a file: where its root entry is. */
export const TRAILER_BYTES = 24
const TYPE_FLOAT_GRID = 20
const COMPRESSION_INT16 = 0
/** Offsets per block of the index. */
const INDEX_BLOCK = 64
/** Numbers per block of a chunk. */
const BLOCK = 128
/** Stands for "no value". */
const MISSING = 32767

/** One variable's grid in a file. Rows run from the south, columns from the west. */
export interface OmGrid {
  rows: number
  columns: number
  chunkRows: number
  chunkColumns: number
  /** Stored whole numbers are the values times this. */
  scale: number
  indexOffset: number
  indexSize: number
}

/** A byte range of the file, `end` not included. */
export interface ByteRange {
  start: number
  end: number
}

export class OmFormatError extends Error {}

const fail = (what: string): never => {
  throw new OmFormatError(`Unexpected weather file: ${what}`)
}

const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength)

function u64(v: DataView, at: number): number {
  const n = v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32
  return Number.isSafeInteger(n) ? n : fail('number too large')
}

/**
 * The grids described at the end of a file, by name. `tail` is the file's last bytes. Returns
 * `{ need }`, the number of last bytes required, when it is too short to have all those `wanted`.
 */
export function parseOmTail(tail: Uint8Array, wanted: readonly string[]): { grids: Map<string, OmGrid>; tailStart: number } | { need: number } {
  if (tail.length < TRAILER_BYTES) return { need: TRAILER_BYTES }
  const v = view(tail)
  const trailer = tail.length - TRAILER_BYTES
  if (tail[trailer] !== 0x4f || tail[trailer + 1] !== 0x4d || tail[trailer + 2] !== 3) fail('no trailer')
  const root = { offset: u64(v, trailer + 8), size: u64(v, trailer + 16) }
  // The root is the last entry, padded to 8 bytes, right before the trailer.
  const fileSize = Math.ceil((root.offset + root.size) / 8) * 8 + TRAILER_BYTES
  const tailStart = fileSize - tail.length
  if (tailStart < 0) fail('size')
  if (root.offset < tailStart) return { need: fileSize - root.offset }
  const rootAt = root.offset - tailStart
  const count = v.getUint32(rootAt + 4, true)
  if (root.size < 8 + 16 * count) fail('root entry')
  const grids = new Map<string, OmGrid>()
  let first = root.offset
  const entries: Array<{ offset: number; size: number }> = []
  for (let i = 0; i < count; i++) {
    const entry = { size: u64(v, rootAt + 8 + 8 * i), offset: u64(v, rootAt + 8 + 8 * (count + i)) }
    if (entry.offset + entry.size > root.offset) fail('entry position')
    first = Math.min(first, entry.offset)
    entries.push(entry)
  }
  for (const { offset, size } of entries) {
    const at = offset - tailStart
    if (at < 0) continue
    // Times and the like, and other kinds of grids.
    if (size < 40 || tail[at] !== TYPE_FLOAT_GRID || tail[at + 1] !== COMPRESSION_INT16) continue
    const nameLength = v.getUint16(at + 2, true)
    const children = v.getUint32(at + 4, true)
    const dims = at + 40 + 16 * children
    if (u64(v, at + 24) !== 2) continue
    if (dims + 32 + nameLength > at + size) fail('grid entry')
    const grid: OmGrid = {
      indexSize: u64(v, at + 8),
      indexOffset: u64(v, at + 16),
      scale: v.getFloat32(at + 32, true),
      rows: u64(v, dims),
      columns: u64(v, dims + 8),
      chunkRows: u64(v, dims + 16),
      chunkColumns: u64(v, dims + 24)
    }
    if (!(grid.rows > 0 && grid.columns > 0 && grid.chunkRows > 0 && grid.chunkColumns > 0 && grid.scale > 0)) fail('grid size')
    // No weather grid uses an added constant.
    if (v.getFloat32(at + 36, true) !== 0) continue
    grids.set(new TextDecoder().decode(tail.subarray(dims + 32, dims + 32 + nameLength)), grid)
  }
  if (first < tailStart && !wanted.every((name) => grids.has(name))) return { need: fileSize - first }
  return { grids, tailStart }
}

// ───────────────────────────── packed numbers ─────────────────────────────

interface Cursor {
  b: Uint8Array
  i: number
}

/** The first number of a block series: 0xxxxxxx, 10xxxxxx + 1 byte, 110xxxxx + 2 (low first) or 1110xxxx + 3 (high first). */
function readStart(c: Cursor): number {
  const { b } = c
  const head = b[c.i++]
  if (head < 0x80) return head
  if (head < 0xc0) return ((head & 0x3f) << 8) | b[c.i++]
  if (head < 0xe0) {
    const n = ((head & 0x1f) << 16) | b[c.i] | (b[c.i + 1] << 8)
    c.i += 2
    return n
  }
  if (head < 0xf0) {
    const n = ((head & 0x0f) << 24) | (b[c.i] << 16) | (b[c.i + 1] << 8) | b[c.i + 2]
    c.i += 3
    return n
  }
  return fail('file over 256 MB')
}

/** One outlier: up to 176 as is, then one or two more bytes. */
function readOutlier(c: Cursor): number {
  const { b } = c
  const head = b[c.i++]
  if (head < 177) return head
  if (head < 241) return ((head - 177) << 8) + b[c.i++] + 177
  if (head < 249) {
    const n = ((head - 241) << 16) + (b[c.i] | (b[c.i + 1] << 8)) + 16561
    c.i += 2
    return n
  }
  return fail('outlier')
}

/** `n` numbers of `width` bits, one after the other from the lowest bit. */
function readBits(c: Cursor, n: number, width: number, out: Float64Array): void {
  const { b } = c
  let bit = c.i * 8
  for (let k = 0; k < n; k++) {
    let value = 0
    for (let got = 0; got < width; ) {
      const shift = bit & 7
      const take = Math.min(8 - shift, width - got)
      value += ((b[bit >> 3] >> shift) & ((1 << take) - 1)) * 2 ** got
      got += take
      bit += take
    }
    out[k] = value
  }
  c.i += Math.ceil((n * width) / 8)
}

/** 128 numbers of `width` bits, dealt out in turn to eight streams of 16-bit words. */
function readLanes(c: Cursor, width: number, out: Float64Array): void {
  if (width > 16) fail('number width')
  const { b, i } = c
  const mask = (1 << width) - 1
  for (let lane = 0; lane < 8; lane++) {
    let at = i + 2 * lane
    let held = 0
    let bits = 0
    for (let k = lane; k < BLOCK; k += 8) {
      if (bits < width) {
        held |= (b[at] | (b[at + 1] << 8)) << bits
        at += 16
        bits += 16
      }
      out[k] = held & mask
      held >>>= width
      bits -= width
    }
  }
  c.i += 16 * width
}

const outliers = new Float64Array(BLOCK)
const places = new Uint8Array(BLOCK)

/**
 * `n` numbers stored with just enough bits for most of them, and the high bits of the outliers
 * apart. The first byte holds the bits per number and, in its top two bits, how outliers are kept.
 */
function readBlock(c: Cursor, n: number, lanes: boolean, outlierBytes: number, out: Float64Array): void {
  const { b } = c
  const head = b[c.i++]
  const width = head & 0x3f
  const base = (): void => (lanes ? readLanes(c, width, out) : readBits(c, n, width, out))
  switch (head >> 6) {
    case 0:
      return base()
    case 1: {
      // The outliers, then their places, after the numbers.
      const count = b[c.i++]
      if (count > n) fail('outlier count')
      base()
      if (count && b[c.i] === 0xff) {
        c.i++
        for (let k = 0; k < count; k++) {
          let value = 0
          for (let j = 0; j < outlierBytes; j++) value += b[c.i++] * 256 ** j
          outliers[k] = value
        }
      } else for (let k = 0; k < count; k++) outliers[k] = readOutlier(c)
      for (let k = 0; k < count; k++) {
        const place = b[c.i++]
        if (place >= n) fail('outlier place')
        out[place] += outliers[k] * 2 ** width
      }
      return
    }
    case 2: {
      // One bit per number says which are outliers, before the numbers.
      const outlierWidth = b[c.i++]
      let count = 0
      for (let k = 0; k < n; k++) if ((b[c.i + (k >> 3)] >> (k & 7)) & 1) places[count++] = k
      c.i += Math.ceil(n / 8)
      readBits(c, count, outlierWidth, outliers)
      base()
      for (let k = 0; k < count; k++) out[places[k]] += outliers[k] * 2 ** width
      return
    }
    default: {
      // All the same.
      let value = 0
      for (let j = 0; j < Math.ceil(width / 8); j++) value += b[c.i++] * 256 ** j
      out.fill(value, 0, n)
    }
  }
}

// ───────────────────────────── index and chunks ─────────────────────────────

const chunkCount = (g: OmGrid): number => Math.ceil(g.rows / g.chunkRows) * Math.ceil(g.columns / g.chunkColumns)

/** Where each chunk of a grid starts, plus where the last one ends. `bytes` is the grid's whole index. */
export function decodeIndex(grid: OmGrid, bytes: Uint8Array): Float64Array {
  const total = chunkCount(grid) + 1
  const blocks = Math.ceil(total / INDEX_BLOCK)
  const blockBytes = grid.indexSize / blocks
  if (!Number.isInteger(blockBytes) || bytes.length !== grid.indexSize) fail('index size')
  const out = new Float64Array(total)
  const steps = new Float64Array(INDEX_BLOCK)
  for (let k = 0; k < blocks; k++) {
    const from = k * INDEX_BLOCK
    const n = Math.min(INDEX_BLOCK, total - from)
    const c: Cursor = { b: bytes, i: k * blockBytes }
    out[from] = readStart(c)
    if (n > 1) readBlock(c, n - 1, false, 8, steps)
    for (let j = 1; j < n; j++) out[from + j] = out[from + j - 1] + steps[j - 1]
    if (c.i > (k + 1) * blockBytes) fail('index block')
  }
  for (let j = 1; j < total; j++) if (out[j] < out[j - 1]) fail('index order')
  return out
}

const block = new Float64Array(BLOCK)

/** One chunk's stored numbers, row by row. */
export function decodeChunk(bytes: Uint8Array, rows: number, columns: number): Int16Array {
  const n = rows * columns
  const out = new Int16Array(n)
  const c: Cursor = { b: bytes, i: 0 }
  // Each number is stored as its difference from the one before, with the sign in the lowest bit …
  let value = readStart(c)
  out[0] = value
  for (let i = 1; i < n; ) {
    const count = Math.min(BLOCK, n - i)
    readBlock(c, count, count === BLOCK, 2, block)
    for (let k = 0; k < count; k++) {
      const z = block[k]
      value += (z >>> 1) ^ -(z & 1)
      out[i++] = value
    }
  }
  if (c.i !== bytes.length) fail('chunk size')
  // … and each row, before that, as its difference from the row before.
  for (let i = columns; i < n; i++) out[i] += out[i - columns]
  return out
}

/** Part of a grid: `rows` × `columns` cells from `row`, `column`. */
export interface OmWindow {
  row: number
  column: number
  rows: number
  columns: number
}

/** The chunks a window touches: their place in the index. */
export function windowChunks(grid: OmGrid, w: OmWindow): number[] {
  if (w.row < 0 || w.column < 0 || w.rows < 1 || w.columns < 1 || w.row + w.rows > grid.rows || w.column + w.columns > grid.columns) fail('window')
  const across = Math.ceil(grid.columns / grid.chunkColumns)
  const out: number[] = []
  for (let y = Math.floor(w.row / grid.chunkRows); y * grid.chunkRows < w.row + w.rows; y++) {
    for (let x = Math.floor(w.column / grid.chunkColumns); x * grid.chunkColumns < w.column + w.columns; x++) out.push(y * across + x)
  }
  return out
}

/** Writes the part of a chunk inside the window into `out` (the window's values, row by row; NaN: no value). */
export function copyChunk(grid: OmGrid, w: OmWindow, chunk: number, bytes: Uint8Array, out: Float32Array): void {
  const across = Math.ceil(grid.columns / grid.chunkColumns)
  const top = Math.floor(chunk / across) * grid.chunkRows
  const left = (chunk % across) * grid.chunkColumns
  const rows = Math.min(grid.chunkRows, grid.rows - top)
  const columns = Math.min(grid.chunkColumns, grid.columns - left)
  const values = decodeChunk(bytes, rows, columns)
  const x0 = Math.max(left, w.column)
  const x1 = Math.min(left + columns, w.column + w.columns)
  for (let y = Math.max(top, w.row); y < Math.min(top + rows, w.row + w.rows); y++) {
    for (let x = x0; x < x1; x++) {
      const stored = values[(y - top) * columns + x - left]
      out[(y - w.row) * w.columns + x - w.column] = stored === MISSING ? NaN : stored / grid.scale
    }
  }
}

/** Joins byte ranges that are at most `gap` bytes apart, up to `most` bytes, so that they take fewer requests. */
export function joinRanges(ranges: readonly ByteRange[], gap: number, most: number): ByteRange[] {
  const out: ByteRange[] = []
  for (const r of [...ranges].filter((r) => r.end > r.start).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1]
    if (last && r.start - last.end <= gap && r.end - last.start <= most) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}
