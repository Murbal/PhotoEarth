import { describe, expect, it, vi } from 'vitest'
import { enableEarlyDepth, type EarlyDepthContext } from '@renderer/engine/EarlyDepth'

/** The math of vite/cesium.ts's early depth patch: the depth a tile writes, and the one it is rasterized at. */
function depths(near: number, far: number, tileDistance: number) {
  const perLog = 1 / Math.log(far - near + 1)
  const at = Math.max(tileDistance, near * (2 + 2 / perLog))
  const atDepth = at - near + 1
  const limit = perLog * (Math.log(atDepth) + at / atDepth) - 1e-6
  return {
    written: (w: number) => perLog * Math.log(w - near + 1),
    rasterized: (w: number) => limit - (perLog * at * at) / atDepth / w,
    at
  }
}

describe('early depth test for the 3D tiles', () => {
  it('never rasterizes a tile beyond the depth it writes', () => {
    let worst = Number.POSITIVE_INFINITY
    for (const near of [0.1, 0.5, 1, 1.5, 2, 5, 20, 100, 1000, 20_000])
      for (const far of [5e4, 1e6, 5e7])
        for (let tile = 0.01; tile < far; tile *= 1.7) {
          const d = depths(near, far, tile)
          for (let w = near; w <= far; w *= 1.05) worst = Math.min(worst, d.written(w) - Math.max(0, d.rasterized(w)))
        }
    expect(worst).toBeGreaterThanOrEqual(0)
  })

  it('stays close to it around the tile, so what lies behind something nearer is rejected', () => {
    const { written, rasterized } = depths(0.1, 1e6, 5000)
    expect(rasterized(5000)).toBeGreaterThan(written(4980))
    expect(rasterized(6000)).toBeGreaterThan(written(5600))
  })

  it('is only used where the driver has both extensions', () => {
    const context = (missing?: string): EarlyDepthContext => ({
      _gl: { getExtension: vi.fn((name: string) => (name === missing ? null : { DEPTH_CLAMP_EXT: 7 })) as never }
    })
    for (const missing of ['EXT_depth_clamp', 'EXT_conservative_depth']) {
      const c = context(missing)
      enableEarlyDepth(c)
      expect(c.earlyDepth).toBeUndefined()
    }
    const c = context()
    enableEarlyDepth(c)
    expect(c.earlyDepth).toEqual({ DEPTH_CLAMP: 7, clamping: false })
  })
})
