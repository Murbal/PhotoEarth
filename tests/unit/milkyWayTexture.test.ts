import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CesiumContext } from 'cesium'

const gpu = vi.hoisted(() => ({ rows: [] as number[], mipmaps: 0, destroyed: 0 }))

vi.mock('cesium', async (original) => ({
  ...(await original<typeof import('cesium')>()),
  ContextLimits: { maximumTextureSize: 16384, maximumTextureFilterAnisotropy: 16 },
  Texture: class {
    copyFrom({ source, yOffset }: { source: { height: number }; yOffset: number }) {
      expect(yOffset).toBe(gpu.rows.length)
      for (let i = 0; i < source.height; i++) gpu.rows.push(yOffset + i)
    }
    generateMipmap() {
      gpu.mipmaps++
    }
    destroy() {
      gpu.destroyed++
    }
  }
}))

const { MilkyWayTexture } = await import('@renderer/engine/MilkyWayTexture')

const context = {} as CesiumContext
const settled = () => new Promise((r) => setTimeout(r, 0))
let open = 0
let cut: unknown[] = []

function bitmap(width: number, height: number) {
  open++
  return { width, height, close: () => void open-- }
}

beforeEach(() => {
  Object.assign(gpu, { rows: [], mipmaps: 0, destroyed: 0 })
  open = 0
  cut = []
  vi.stubGlobal('fetch', vi.fn(async () => new Response('jpeg')))
  vi.stubGlobal('createImageBitmap', async (_: unknown, _x?: number, y?: number, w?: number, h?: number, options?: ImageBitmapOptions) => {
    if (h === undefined) return bitmap(600, 300)
    cut.push([y!, h, options?.imageOrientation])
    return bitmap(w!, h)
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('Milky Way map', () => {
  it('loads nothing until it is wanted, then uploads one strip per frame', async () => {
    const requestRender = vi.fn()
    const map = new MilkyWayTexture(requestRender)
    await settled()
    expect(fetch).not.toHaveBeenCalled()

    map.update(context)
    for (const rows of [128, 256]) {
      await settled()
      map.update(context)
      // Another frame before the next strip is cut uploads nothing.
      map.update(context)
      expect(gpu.rows.length).toBe(rows)
      expect(map.texture).toBeNull()
    }
    await settled()
    map.update(context)
    expect(gpu.rows.length).toBe(300)
    // From the bottom of the image up, each strip upside down.
    expect(cut).toEqual([[172, 128, 'flipY'], [44, 128, 'flipY'], [0, 44, 'flipY']])
    expect(gpu.mipmaps).toBe(1)
    expect(map.texture).not.toBeNull()
    expect(open).toBe(0)
    // The three strips and the finished map each ask for a frame.
    expect(requestRender).toHaveBeenCalledTimes(4)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('frees everything when destroyed halfway', async () => {
    const map = new MilkyWayTexture(() => undefined)
    map.update(context)
    await settled()
    map.update(context)
    map.destroy()
    await settled()
    expect(open).toBe(0)
    expect(gpu.destroyed).toBe(1)
  })

  it('gives up after a failed load', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const map = new MilkyWayTexture(() => undefined)
    for (let i = 0; i < 3; i++) {
      map.update(context)
      await settled()
    }
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(map.texture).toBeNull()
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })
})
