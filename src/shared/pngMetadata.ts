// Pure PNG iTXt/tEXt metadata reader & writer (ISO/IEC 15948).
// Embeds exact PhotoEarth view reconstruction JSON inside exported viewfinder PNGs
// without affecting image display in any standard viewer.

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const PHOTOEARTH_PNG_KEYWORD = 'PhotoEarth'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false
  }
  return true
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  )
}

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff
  bytes[offset + 1] = (value >>> 16) & 0xff
  bytes[offset + 2] = (value >>> 8) & 0xff
  bytes[offset + 3] = value & 0xff
}

function chunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

/** Builds an uncompressed UTF-8 PNG `iTXt` chunk: [len(4)][iTXt(4)][data][crc(4)]. */
function buildITXtChunk(keyword: string, text: string): Uint8Array {
  const keyBytes = encoder.encode(keyword)
  const textBytes = encoder.encode(text)
  // keyword + \0 + compressionFlag(0) + compressionMethod(0) + langTag(\0) + translatedKey(\0) + text
  const dataLen = keyBytes.length + 5 + textBytes.length
  const chunk = new Uint8Array(12 + dataLen)
  writeUint32(chunk, 0, dataLen)
  chunk[4] = 0x69 // 'i'
  chunk[5] = 0x54 // 'T'
  chunk[6] = 0x58 // 'X'
  chunk[7] = 0x74 // 't'
  chunk.set(keyBytes, 8)
  const sep = 8 + keyBytes.length
  chunk[sep] = 0 // null terminator after keyword
  chunk[sep + 1] = 0 // compression flag: uncompressed
  chunk[sep + 2] = 0 // compression method
  chunk[sep + 3] = 0 // empty language tag + null
  chunk[sep + 4] = 0 // empty translated keyword + null
  chunk.set(textBytes, sep + 5)
  const crc = crc32(chunk, 4, 8 + dataLen)
  writeUint32(chunk, 8 + dataLen, crc)
  return chunk
}

function parseITXt(data: Uint8Array): { keyword: string; text: string } | null {
  const keyEnd = data.indexOf(0)
  if (keyEnd <= 0 || keyEnd + 5 > data.length) return null
  const keyword = decoder.decode(data.subarray(0, keyEnd))
  const compressionFlag = data[keyEnd + 1]
  // Only uncompressed iTXt chunks are read.
  if (compressionFlag !== 0) return null
  const langEnd = data.indexOf(0, keyEnd + 3)
  if (langEnd < 0) return null
  const transEnd = data.indexOf(0, langEnd + 1)
  if (transEnd < 0) return null
  return { keyword, text: decoder.decode(data.subarray(transEnd + 1)) }
}

function parseTEXt(data: Uint8Array): { keyword: string; text: string } | null {
  const keyEnd = data.indexOf(0)
  if (keyEnd <= 0) return null
  const keyword = decoder.decode(data.subarray(0, keyEnd))
  return { keyword, text: decoder.decode(data.subarray(keyEnd + 1)) }
}

/**
 * Inserts (or replaces) an uncompressed UTF-8 `iTXt` metadata chunk immediately before `IEND`.
 * Returns the original bytes unchanged if the input is not a valid PNG.
 */
export function embedPngText(png: Uint8Array, keyword: string, text: string): Uint8Array {
  if (!isPng(png)) return png
  const parts: Uint8Array[] = [PNG_SIGNATURE]
  let offset = 8
  let inserted = false
  const newChunk = buildITXtChunk(keyword, text)

  while (offset + 12 <= png.length) {
    const length = readUint32(png, offset)
    const total = 12 + length
    if (offset + total > png.length) return png
    const type = chunkType(png, offset + 4)
    const data = png.subarray(offset + 8, offset + 8 + length)

    // Drop any existing chunk with the same keyword so re-embedding does not duplicate it.
    if (type === 'iTXt') {
      const parsed = parseITXt(data)
      if (parsed?.keyword === keyword) {
        offset += total
        continue
      }
    } else if (type === 'tEXt') {
      const parsed = parseTEXt(data)
      if (parsed?.keyword === keyword) {
        offset += total
        continue
      }
    }

    if (type === 'IEND' && !inserted) {
      parts.push(newChunk)
      inserted = true
    }
    parts.push(png.subarray(offset, offset + total))
    offset += total
    if (type === 'IEND') break
  }

  if (!inserted) return png
  const totalBytes = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(totalBytes)
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

/** Extracts the text of a PNG `iTXt` (or `tEXt`) chunk with the given keyword, or null. */
export function extractPngText(png: Uint8Array, keyword: string): string | null {
  if (!isPng(png)) return null
  let offset = 8
  while (offset + 12 <= png.length) {
    const length = readUint32(png, offset)
    const total = 12 + length
    if (offset + total > png.length) return null
    const type = chunkType(png, offset + 4)
    if (type === 'iTXt' || type === 'tEXt') {
      const data = png.subarray(offset + 8, offset + 8 + length)
      const parsed = type === 'iTXt' ? parseITXt(data) : parseTEXt(data)
      if (parsed?.keyword === keyword) return parsed.text
    }
    offset += total
    if (type === 'IEND') break
  }
  return null
}
