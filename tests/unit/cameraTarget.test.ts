import { Cartesian3, Cartographic, Ellipsoid, type Scene } from 'cesium'
import { describe, expect, it } from 'vitest'
import { cameraTarget } from '@renderer/engine/util'

const sceneSeeing = (hit: Cartesian3, seaLevel: Cartesian3) =>
  ({
    canvas: { clientWidth: 1000, clientHeight: 800 },
    ellipsoid: Ellipsoid.WGS84,
    pickPositionSupported: true,
    pickPosition: () => hit,
    camera: { positionWC: Cartesian3.fromDegrees(37.4, 40.65, 5000), pickEllipsoid: () => seaLevel }
  }) as unknown as Scene

describe('the point the camera looks at', () => {
  const seaLevel = Cartesian3.fromDegrees(37.4, 40.692, 0)

  it('is on the loaded ground', () => {
    const ground = Cartesian3.fromDegrees(37.4, 40.687, 750)
    expect(cameraTarget(sceneSeeing(ground, seaLevel))).toBe(ground)
  })

  it('is at sea level while only a coarse tile, kilometres down, has loaded', () => {
    const deep = Cartesian3.fromDegrees(37.4, 40.812, -15900)
    const at = Cartographic.fromCartesian(cameraTarget(sceneSeeing(deep, seaLevel)))
    expect(at.height).toBeCloseTo(0, 3)
  })
})
