import { Cartesian3 } from 'cesium'
import { describe, expect, it } from 'vitest'
import { distanceLodDensity, MOTION_DETAIL, MotionLod } from '@renderer/engine/MotionLod'

const run = (lod: MotionLod, ms: number, frames: number) => {
  let changes = 0
  for (let i = 0; i < frames; i++) if (lod.frame(ms)) changes++
  return changes
}

describe('MotionLod', () => {
  it('keeps the finest detail while frames are fast enough', () => {
    const lod = new MotionLod()
    lod.start()
    expect(run(lod, 6, 1000)).toBe(0)
    expect(lod.detail).toBe(MOTION_DETAIL[0])
  })

  it('drops detail step by step while frames are too slow, and stops at the coarsest', () => {
    const lod = new MotionLod()
    lod.start()
    expect(run(lod, 9, 30)).toBe(1)
    expect(lod.detail).toBe(MOTION_DETAIL[1])
    expect(run(lod, 9, 1000)).toBe(MOTION_DETAIL.length - 2)
    expect(lod.detail).toBe(MOTION_DETAIL.at(-1))
  })

  it('is not put off by single slow frames', () => {
    const lod = new MotionLod()
    lod.start()
    for (let i = 0; i < 500; i++) expect(lod.frame(i % 10 === 0 ? 40 : 5)).toBe(false)
  })

  it('gets finer again only at the start of a later movement with room to spare', () => {
    const lod = new MotionLod()
    lod.start()
    run(lod, 9, 30)
    run(lod, 3, 200)
    expect(lod.detail).toBe(MOTION_DETAIL[1])
    lod.start()
    expect(lod.detail).toBe(MOTION_DETAIL[0])
    run(lod, 9, 30)
    run(lod, 6, 200)
    lod.start()
    expect(lod.detail).toBe(MOTION_DETAIL[1])
  })
})

describe('distanceLodDensity', () => {
  const position = Cartesian3.fromDegrees(7.7, 46, 2000)
  const up = Cartesian3.normalize(position, new Cartesian3())
  const level = Cartesian3.normalize(Cartesian3.cross(up, Cartesian3.UNIT_Z, new Cartesian3()), new Cartesian3())
  const down = Cartesian3.negate(up, new Cartesian3())

  it('is full toward the horizon in any compass direction, and nothing straight down', () => {
    expect(distanceLodDensity(2e-4, position, level, 2000)).toBeCloseTo(2e-4, 8)
    expect(distanceLodDensity(2e-4, position, Cartesian3.cross(level, up, new Cartesian3()), 2000)).toBeCloseTo(2e-4, 8)
    expect(distanceLodDensity(2e-4, position, down, 2000)).toBeCloseTo(0, 8)
  })

  it('weakens with height', () => {
    expect(distanceLodDensity(2e-4, position, level, 30_000)).toBeCloseTo(2e-5, 8)
  })
})
