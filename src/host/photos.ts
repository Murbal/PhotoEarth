import { MAX_PHOTO_BYTES, MAX_THUMB_BYTES, PHOTO_FILE, sanitizeName, thumbFile } from '@shared/locations'
import type { LocationPhoto } from '@shared/types'
import { joinPath, type HostFs } from './fs'

export type PhotoType = 'jpg' | 'png' | 'webp' | 'gif' | 'avif'

export const PHOTO_MIME: Record<PhotoType, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif'
}

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))

/**
 * Whether an ISO media file (ftyp box) is AVIF: its main brand says so, or, with a generic main
 * brand such as mif1, one of the compatible brands listed after it.
 */
function isAvif(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4, 8) !== 'ftyp') return false
  const boxSize = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
  const end = Math.min(boxSize, bytes.length)
  const brands = [ascii(bytes, 8, 12)]
  for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(bytes, i, i + 4))
  return brands.some((brand) => brand === 'avif' || brand === 'avis')
}

/** The image type from the file's first bytes (never from its name). */
export function sniffImage(bytes: Uint8Array): PhotoType | null {
  if (bytes.length < 12) return null
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG' && bytes[4] === 0x0d && bytes[5] === 0x0a) return 'png'
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'gif'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp'
  if (isAvif(bytes)) return 'avif'
  return null
}

export interface PhotoInput {
  name: unknown
  data: unknown
  thumb: unknown
  width: unknown
  height: unknown
}

/** IPC delivers typed arrays as Uint8Array, but accept a bare ArrayBuffer too. */
export function asBytes(v: unknown): Uint8Array | null {
  if (v instanceof Uint8Array) return v
  if (v instanceof ArrayBuffer) return new Uint8Array(v)
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
  return null
}

export class PhotoError extends Error {}

const MB = 1024 * 1024

/**
 * Reference photos live in their own directory under userData: copied in on import, served
 * read-only to the renderer by the photo:// scheme, and deleted with their location.
 */
export class PhotoStore {
  constructor(
    private readonly fs: HostFs,
    readonly dir: string
  ) {}

  /** Validates and writes an original and its thumbnail. Throws PhotoError with a user-facing message. */
  save(input: PhotoInput): LocationPhoto {
    const data = asBytes(input.data)
    const thumb = asBytes(input.thumb)
    if (!data || !thumb) throw new PhotoError('The photo could not be read.')
    if (data.byteLength > MAX_PHOTO_BYTES) {
      throw new PhotoError(`Photos can be at most ${MAX_PHOTO_BYTES / MB} MB (this one is ${(data.byteLength / MB).toFixed(1)} MB).`)
    }
    const type = sniffImage(data)
    if (!type) throw new PhotoError('Only JPEG, PNG, WebP, GIF and AVIF images can be added.')
    if (thumb.byteLength > MAX_THUMB_BYTES || sniffImage(thumb) !== 'jpg') throw new PhotoError('The photo could not be read.')
    const dim = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100_000, Math.round(v))) : 0)
    const id = crypto.randomUUID()
    const photo: LocationPhoto = {
      id,
      file: `${id}.${type}`,
      name: sanitizeName(input.name, `photo.${type}`).slice(0, 260),
      bytes: data.byteLength,
      width: dim(input.width),
      height: dim(input.height),
      addedAt: new Date().toISOString()
    }
    this.fs.writeBytes(joinPath(this.dir, photo.file), data)
    try {
      this.fs.writeBytes(joinPath(this.dir, thumbFile(photo)), thumb)
    } catch (err) {
      this.remove(photo)
      throw err
    }
    return photo
  }

  remove(photo: Pick<LocationPhoto, 'id' | 'file'>): void {
    for (const file of [photo.file, thumbFile(photo)]) {
      if (PHOTO_FILE.test(file)) this.fs.remove(joinPath(this.dir, file))
    }
  }

  /** The path of a stored file, or null for any name the store wouldn't have written. */
  resolve(file: string): string | null {
    return PHOTO_FILE.test(file) ? joinPath(this.dir, file) : null
  }

  /**
   * Deletes stored files that no location refers to (left by a crash between writing a photo
   * and saving its location). Only names the store writes are ever touched.
   */
  removeOrphans(photos: Iterable<Pick<LocationPhoto, 'id' | 'file'>>): number {
    const keep = new Set<string>()
    for (const p of photos) keep.add(p.file).add(thumbFile(p))
    let removed = 0
    for (const file of this.fs.list(this.dir)) {
      if (PHOTO_FILE.test(file) && !keep.has(file)) {
        this.fs.remove(joinPath(this.dir, file))
        removed++
      }
    }
    return removed
  }
}
