// Reads single files out of a zip as streams, straight from a File on disk. Timetables unpack
// to gigabytes, so nothing is ever unpacked into memory as a whole.

export interface ZipEntry {
  /** File name without folders (some publishers zip a folder). */
  name: string
  method: number
  compressedSize: number
  headerOffset: number
}

const EOCD = 0x06054b50
const EOCD64_LOCATOR = 0x07064b50
const EOCD64 = 0x06064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
/** The end record plus the longest comment that can follow it. */
const TAIL = 22 + 0xffff

async function view(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer())
}

/** The files in a zip; null when it isn't one. */
export async function readZipEntries(blob: Blob): Promise<ZipEntry[] | null> {
  const tailStart = Math.max(0, blob.size - TAIL)
  const tail = await view(blob, tailStart, blob.size)
  let at = tail.byteLength - 22
  while (at >= 0 && tail.getUint32(at, true) !== EOCD) at--
  if (at < 0) return null
  let count = tail.getUint16(at + 10, true)
  let size = tail.getUint32(at + 12, true)
  let offset = tail.getUint32(at + 16, true)
  if ((count === 0xffff || size === 0xffffffff || offset === 0xffffffff) && at >= 20 && tail.getUint32(at - 20, true) === EOCD64_LOCATOR) {
    const start = Number(tail.getBigUint64(at - 12, true))
    const end = await view(blob, start, start + 56)
    if (end.byteLength < 56 || end.getUint32(0, true) !== EOCD64) return null
    count = Number(end.getBigUint64(32, true))
    size = Number(end.getBigUint64(40, true))
    offset = Number(end.getBigUint64(48, true))
  }
  const dir = await view(blob, offset, offset + size)
  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  for (let i = 0, p = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== CENTRAL) return null
    const nameLength = dir.getUint16(p + 28, true)
    const extraLength = dir.getUint16(p + 30, true)
    const path = decoder.decode(new Uint8Array(dir.buffer, p + 46, nameLength))
    let compressedSize = dir.getUint32(p + 20, true)
    let headerOffset = dir.getUint32(p + 42, true)
    // Zip64 sizes sit in an extra field, only those that don't fit the 32-bit ones, in this order.
    for (let x = p + 46 + nameLength, end = x + extraLength; x + 4 <= end; x += 4 + dir.getUint16(x + 2, true)) {
      if (dir.getUint16(x, true) !== 1) continue
      let v = x + 4
      if (dir.getUint32(p + 24, true) === 0xffffffff) v += 8
      if (compressedSize === 0xffffffff) {
        compressedSize = Number(dir.getBigUint64(v, true))
        v += 8
      }
      if (headerOffset === 0xffffffff) headerOffset = Number(dir.getBigUint64(v, true))
      break
    }
    if (!path.endsWith('/') && !path.startsWith('__MACOSX/')) {
      entries.push({ name: path.slice(path.lastIndexOf('/') + 1), method: dir.getUint16(p + 10, true), compressedSize, headerOffset })
    }
    p += 46 + nameLength + extraLength + dir.getUint16(p + 32, true)
  }
  return entries
}

/** Unpacks one file. `onRead` gets the compressed bytes read so far. */
export async function openZipEntry(blob: Blob, entry: ZipEntry, onRead?: (bytes: number) => void): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
  const local = await view(blob, entry.headerOffset, entry.headerOffset + 30)
  if (local.byteLength < 30 || local.getUint32(0, true) !== LOCAL) throw new Error(`${entry.name} is damaged in the zip file.`)
  const start = entry.headerOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true)
  let read = 0
  const raw = blob
    .slice(start, start + entry.compressedSize)
    .stream()
    .pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
          read += chunk.byteLength
          onRead?.(read)
          controller.enqueue(chunk)
        }
      })
    )
  if (entry.method === 0) return raw
  if (entry.method === 8) return raw.pipeThrough(new DecompressionStream('deflate-raw'))
  throw new Error(`${entry.name} uses a compression this app can’t read.`)
}
