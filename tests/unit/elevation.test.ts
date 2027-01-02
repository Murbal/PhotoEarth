import { Cartesian3, Cartesian4, Ellipsoid, type Scene } from 'cesium'
import { describe, expect, it } from 'vitest'
import { ElevationLayer, elevationCamera } from '@renderer/engine/ElevationLayer'
import { ELEVATION_STOPS, elevationLabels } from '@renderer/lib/elevation'
import { defaultSettings, sanitizeSettings } from '@shared/settings'

describe('the elevation scale', () => {
  it('rises from stop to stop', () => {
    const heights = ELEVATION_STOPS.map(([h]) => h)
    expect(heights).toEqual([...new Set(heights)].sort((a, b) => a - b))
  })

  it('is labeled from the first stop to the last, evenly', () => {
    // An odd number of stops, or the last one would have no label.
    expect(ELEVATION_STOPS.length % 2).toBe(1)
    expect(elevationLabels('metric')).toEqual(['0', '500', '2,000', '4,500 m'])
    expect(elevationLabels('imperial')).toEqual(['0', '1,600', '6,600', '14,800 ft'])
  })
})

describe('the camera term of the elevation shader', () => {
  it.each([0, 1.7, 3000, 400_000])('gives the height of a camera at %d m', (height) => {
    for (const latitude of [0, 46.5, -89]) {
      const position = Cartesian3.fromDegrees(8, latitude, height)
      // As 32-bit floats, which is how the GPU gets it.
      const c = elevationCamera(position, new Cartesian4())
      const excess = Math.fround(c.w)
      const ratio = Math.sqrt(1 + excess)
      const h = ((Cartesian3.magnitude(position) / ratio) * excess) / (ratio + 1)
      expect(Math.abs(h - Ellipsoid.WGS84.cartesianToCartographic(position).height)).toBeLessThan(0.01 + height * 1e-5)
    }
  })
})

describe('the elevation overlay', () => {
  it('has an opacity of its own, kept within range', () => {
    expect(defaultSettings().elevationLayer).toEqual({ opacity: 0.5 })
    expect(sanitizeSettings({ overlay: 'elevation', elevationLayer: { opacity: 4 } })).toMatchObject({ overlay: 'elevation', elevationLayer: { opacity: 1 } })
  })

  it('draws only while it is on, and a frame for each change', () => {
    let frames = 0
    const scene = { preRender: { addEventListener: () => () => undefined }, requestRender: () => void frames++ } as unknown as Scene
    const layer = new ElevationLayer(scene)
    layer.configure(false, 0.5)
    expect([layer.binding.params.x, frames]).toEqual([0, 0])
    layer.configure(true, 0.5)
    layer.configure(true, 0.5)
    expect([layer.binding.params.x, frames]).toEqual([0.5, 1])
    layer.configure(false, 0.5)
    expect([layer.binding.params.x, frames]).toEqual([0, 2])
  })
})
