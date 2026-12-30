import {
  ContextLimits,
  Sampler,
  Texture,
  TextureMagnificationFilter,
  TextureMinificationFilter,
  TextureWrap,
  type CesiumContext
} from 'cesium'
import milkyWayUrl from '../assets/milkyway-gal-8k.jpg'

/** Rows uploaded per frame: 4 MB at 8K, a few milliseconds. */
const STRIP_ROWS = 128

/** Decodes the star map off the main thread. */
async function decode(maxSize: number): Promise<ImageBitmap> {
  const response = await fetch(milkyWayUrl)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const image = await createImageBitmap(await response.blob())
  const scale = Math.min(1, maxSize / Math.max(image.width, image.height))
  if (scale === 1) return image
  try {
    return await createImageBitmap(image, {
      resizeWidth: Math.round(image.width * scale),
      resizeHeight: Math.round(image.height * scale),
      resizeQuality: 'high'
    })
  } finally {
    image.close()
  }
}

/**
 * The 8K Milky Way map (~180 MB of graphics memory with its mipmaps). Uploading it in one go
 * from an `<img>` froze the app for ~0.4 s, so nothing loads before the first `update`, the
 * image is decoded off the main thread, and it is uploaded one strip per frame.
 */
export class MilkyWayTexture {
  private image: ImageBitmap | null = null
  private strip: ImageBitmap | null = null
  private uploading: Texture | null = null
  private row = 0
  private started = false
  private destroyed = false
  private complete: Texture | null = null

  constructor(private readonly requestRender: () => void) {}

  /** The finished texture; null while it is loading. */
  get texture(): Texture | null {
    return this.complete
  }

  /** Call each frame the map is wanted: starts loading it, then uploads the next strip. */
  update(context: CesiumContext): void {
    if (this.destroyed || this.complete) return
    if (!this.started) {
      this.started = true
      void this.load()
      return
    }
    const { image, strip } = this
    if (!image || !strip) return
    this.uploading ??= this.create(context, image)
    this.uploading.copyFrom({ source: strip, yOffset: this.row })
    this.row += strip.height
    strip.close()
    this.strip = null
    if (this.row < image.height) {
      this.cutStrip(image).catch(this.fail)
      return
    }
    this.uploading.generateMipmap()
    this.complete = this.uploading
    this.uploading = null
    this.releaseImages()
    this.requestRender()
  }

  destroy(): void {
    this.destroyed = true
    this.releaseImages()
    this.uploading?.destroy()
    this.complete?.destroy()
    this.uploading = null
    this.complete = null
  }

  private async load(): Promise<void> {
    try {
      const image = await decode(ContextLimits.maximumTextureSize || 4096)
      if (this.destroyed) return image.close()
      this.image = image
      await this.cutStrip(image)
    } catch (error) {
      this.fail(error)
    }
  }

  private async cutStrip(image: ImageBitmap): Promise<void> {
    // Bottom strip first and upside down, as WebGL expects. Flipping the whole image at once
    // would block the main thread for ~0.1 s.
    const rows = Math.min(STRIP_ROWS, image.height - this.row)
    const strip = await createImageBitmap(image, 0, image.height - this.row - rows, image.width, rows, { imageOrientation: 'flipY' })
    if (this.destroyed) return strip.close()
    this.strip = strip
    this.requestRender()
  }

  /** The sky keeps its stars and goes without the Milky Way. */
  private fail = (error: unknown): void => {
    if (this.destroyed) return
    console.error('[photoearth] Milky Way map', error)
    this.releaseImages()
    this.uploading?.destroy()
    this.uploading = null
  }

  private create(context: CesiumContext, { width, height }: ImageBitmap): Texture {
    return new Texture({
      context,
      width,
      height,
      // Bitmaps are uploaded as they are: `cutStrip` has flipped them.
      flipY: false,
      sampler: new Sampler({
        wrapS: TextureWrap.REPEAT,
        wrapT: TextureWrap.CLAMP_TO_EDGE,
        minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
        maximumAnisotropy: Math.max(1, Math.min(ContextLimits.maximumTextureFilterAnisotropy || 1, 8))
      })
    })
  }

  private releaseImages(): void {
    this.image?.close()
    this.strip?.close()
    this.image = null
    this.strip = null
  }
}
