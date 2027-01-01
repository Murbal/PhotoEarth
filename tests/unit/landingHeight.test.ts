import { Cartesian3, Cartographic } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LandingHeight, type LandingGround } from '@renderer/engine/LandingHeight'

const at = (height: number, longitude = 8) => Cartesian3.fromDegrees(longitude, 46.5, height)
const heightOf = (p: Cartesian3) => Cartographic.fromCartesian(p).height

/** A flight of a second down to 1000 m, over ground of an unknown height. */
function flight(ground: Partial<LandingGround> = {}) {
  let found!: (height: number | undefined) => void
  const actual = new Promise<number | undefined>((resolve) => (found = resolve))
  const camera = { position: at(5000) }
  const preloadFlightCamera = { position: at(1000) }
  const known = vi.fn()
  const landing = new LandingHeight({ camera, preloadFlightCamera, requestRender: () => {} }, { estimate: 600, actual, ...ground }, 1000, known)
  const settled = vi.fn()
  void landing.settled.then(settled)
  return {
    camera, preloadFlightCamera, landing, known, settled,
    find: async (height: number | undefined) => {
      found(height)
      await vi.advanceTimersByTimeAsync(0)
    },
    /** A frame of the flight, or after it. */
    frame: (time: number, flying = true) => {
      vi.setSystemTime(time)
      vi.spyOn(performance, 'now').mockReturnValue(time)
      if (flying) camera.position = at(5000 - 4000 * Math.min(1, time / 1000), 7 + Math.min(1, time / 1000))
      if (flying && time >= 1000) landing.land()
      landing.update(time)
      return heightOf(camera.position)
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockReturnValue(0)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('landing height', () => {
  it('raises the rest of the flight without a jump, and lands at the exact height', async () => {
    const f = flight()
    expect(f.frame(200)).toBeCloseTo(4200, 0)
    await f.find(900)
    expect(f.known).toHaveBeenCalledWith(900)
    expect(heightOf(f.preloadFlightCamera.position)).toBeCloseTo(1300, 0)
    let last = f.frame(200)
    for (let t = 210; t < 1000; t += 10) {
      const height = f.frame(t)
      // 40 m down per frame by itself.
      expect(Math.abs(height - last + 40)).toBeLessThan(8)
      last = height
    }
    expect(f.frame(1000)).toBeCloseTo(1300, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.settled).toHaveBeenCalled()
  })

  it('doesn’t add up when a frame is drawn again without a step of the flight', async () => {
    const f = flight()
    f.frame(200)
    await f.find(900)
    const height = f.frame(600)
    f.landing.update(620)
    expect(heightOf(f.camera.position)).toBeCloseTo(height, 3)
  })

  it('eases to the exact height after landing if it comes too late', async () => {
    const f = flight()
    expect(f.frame(1000)).toBeCloseTo(1000, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.settled).not.toHaveBeenCalled()
    vi.spyOn(performance, 'now').mockReturnValue(3000)
    await f.find(598)
    expect(f.frame(3200, false)).toBeCloseTo(999, 1)
    expect(f.frame(3400, false)).toBeCloseTo(998, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.settled).toHaveBeenCalled()
  })

  it('leaves a camera alone that has moved on, or was stopped', async () => {
    const f = flight()
    f.frame(1000)
    f.camera.position = at(1000, 8.001)
    await f.find(900)
    expect(f.frame(1500, false)).toBeCloseTo(1000, 1)
    const g = flight()
    g.frame(500)
    g.landing.stop()
    await g.find(900)
    expect(g.frame(900)).toBeCloseTo(1400, 0)
    expect(g.known).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(g.settled).toHaveBeenCalled()
  })

  it('stays at the estimate if there is no exact height', async () => {
    const f = flight()
    f.frame(200)
    await f.find(undefined)
    expect(f.frame(1000)).toBeCloseTo(1000, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.settled).toHaveBeenCalled()
  })

  it('lets the destination load at once unless the estimate may be far off', async () => {
    expect(flight().landing.destinationKnown).toBe(true)
    const f = flight({ rough: true })
    expect(f.landing.destinationKnown).toBe(false)
    await f.find(900)
    expect(f.landing.destinationKnown).toBe(true)
  })
})
