import {
  Cartesian4,
  Sampler,
  Texture,
  TextureMagnificationFilter,
  TextureMinificationFilter,
  type CesiumContext,
  type Scene
} from 'cesium'
import { tileRowInBounds, tileUrl, type LightPollutionSource, type MosaicPlan } from '../lib/lightPollutionSources'

/** A Web Mercator XYZ tile set a mosaic is drawn from. */
export interface MosaicSource {
  id: string
  imagery: Pick<LightPollutionSource['imagery'], 'url' | 'tileSize' | 'bounds'>
}

export interface MosaicOptions {
  /** Texture pixels per source pixel. */
  scale: number
  /** Color of tiles the source doesn't have; null leaves them transparent. */
  missing: string | null
  /** For log messages. */
  name: string
}

/** One mosaic as the shader sees it. */
export interface MosaicLayer {
  /** Null while there is none. */
  readonly texture: Texture | null
  /** The mosaic in world Web Mercator units (0–1, y from the north): west, north, width, height. */
  readonly rect: Cartesian4
}

/** A source tile's image; null when the source has none there. */
async function fetchTile(url: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  const res = await fetch(url, { signal })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  // Unconverted, so the colors match the legend (and the atlas palette decodes, as for readouts).
  return createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' })
}

/**
 * One level of a map overlay on the 3D Tiles: the source's tiles in a block around the view,
 * drawn into one texture. A new block is drawn off screen and swapped in when all its tiles
 * have settled, so the old one stays up meanwhile.
 */
export class MosaicLevel implements MosaicLayer {
  texture: Texture | null = null
  readonly rect = new Cartesian4(0, 0, 1, 1)
  /** The block in the texture (`complete`: every tile arrived). */
  private current: { key: string; complete: boolean } | null = null
  private pendingKey: string | null = null
  private abort: AbortController | null = null

  constructor(
    private readonly scene: Scene,
    private readonly options: MosaicOptions,
    private readonly onChange: () => void
  ) {}

  /** Shows `plan`'s block of `source` (null: none). */
  show(source: MosaicSource, plan: MosaicPlan | null): void {
    if (!plan) return this.release()
    const key = `${source.id}/${plan.z}/${plan.x0}/${plan.y0}/${plan.nx}/${plan.ny}`
    if (key === this.pendingKey || (key === this.current?.key && this.current.complete)) return
    void this.load(source, plan, key)
  }

  release(): void {
    this.abort?.abort()
    this.abort = null
    this.pendingKey = null
    this.current = null
    if (!this.texture) return
    this.texture.destroy()
    this.texture = null
    this.onChange()
  }

  private async load(source: MosaicSource, plan: MosaicPlan, key: string): Promise<void> {
    this.abort?.abort()
    const abort = (this.abort = new AbortController())
    this.pendingKey = key
    const { url, tileSize: sourceSize, bounds } = source.imagery
    const { missing, name } = this.options
    const size = Math.round(sourceSize * this.options.scale)
    const canvas = document.createElement('canvas')
    canvas.width = plan.nx * size
    canvas.height = plan.ny * size
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      this.pendingKey = null
      return
    }
    const n = 2 ** plan.z
    let complete = true
    const jobs: Array<Promise<void>> = []
    for (let j = 0; j < plan.ny; j++) {
      const y = plan.y0 + j
      if (!tileRowInBounds(plan.z, y, bounds)) continue
      for (let i = 0; i < plan.nx; i++) {
        const x = (plan.x0 + i) % n
        jobs.push(
          fetchTile(tileUrl(url, plan.z, x, y), abort.signal).then(
            (image) => {
              if (abort.signal.aborted) return image?.close()
              if (!image) {
                if (!missing) return
                ctx.fillStyle = missing
                ctx.fillRect(i * size, j * size, size, size)
                return
              }
              ctx.drawImage(image, i * size, j * size, size, size)
              image.close()
            },
            (error: unknown) => {
              // A missing piece stays transparent and is fetched again when the camera next stops.
              complete = false
              if (!abort.signal.aborted) console.warn(`[photoearth] ${name} tile failed`, error)
            }
          )
        )
      }
    }
    await Promise.all(jobs)
    if (abort.signal.aborted) return
    this.abort = null
    this.pendingKey = null
    const context = (this.scene as unknown as { context: CesiumContext }).context
    const texture = new Texture({
      context,
      source: canvas,
      flipY: false,
      // Else filtering bleeds the (black) color of transparent pixels into the edges.
      preMultiplyAlpha: true,
      sampler: new Sampler({
        minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
        // The overlay is mostly seen at grazing angles, toward the horizon.
        maximumAnisotropy: 4
      })
    })
    texture.generateMipmap()
    this.texture?.destroy()
    this.texture = texture
    Cartesian4.fromArray(plan.rect, 0, this.rect)
    this.current = { key, complete }
    this.onChange()
  }
}
