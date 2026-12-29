import { describe, expect, it } from 'vitest'
import { destinationPoint, initialBearing, apparentElevationAngle } from '@renderer/lib/alignment'
import { moonPosition } from '@renderer/lib/moon'
import { standPicks, standRuns, standSpotsAt, type StandOptions, type StandSpot } from '@renderer/lib/standFinder'
import { EARTH_RADIUS, heightRange, type ShadowLevel } from '@renderer/lib/terrainShadow'
import { haversine } from '@renderer/lib/profile'

const DEG = 180 / Math.PI

function level(half: number, n: number, height: (x: number, y: number) => number): ShadowLevel {
  const heights = new Float32Array(n * n)
  const cell = (2 * half) / n
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = height(-half + (i + 0.5) * cell, -half + (j + 0.5) * cell)
  const { min, max } = heightRange(heights)
  return { cx: 0, cy: 0, half, n, heights, minHeight: min, maxHeight: max }
}

const subject = { longitude: 8, latitude: 46.5, height: 200 }

function options(height: (x: number, y: number) => number, body: { azimuth: number; altitude: number }): StandOptions {
  return {
    levels: [level(8000, 400, height), level(20000, 400, height)],
    radius: EARTH_RADIUS,
    subject,
    eyeHeight: 1.7,
    toGeo: (x, y) => destinationPoint(subject, Math.atan2(x, y) * DEG, Math.hypot(x, y)),
    position: () => body
  }
}

describe('where to stand', () => {
  it('finds the one distance on a plain where a tower top meets the body', () => {
    const [spot, ...rest] = standSpotsAt(0, options(() => 0, { azimuth: 90, altitude: 5 }))
    expect(rest).toEqual([])
    // (200 − 1.7) / tan 5°, a little less for the earth's curve.
    expect(spot.distance).toBeGreaterThan(2240)
    expect(spot.distance).toBeLessThan(2268)
    // The body is in the east, so the spot is in the west, and sees the subject right in line with it.
    expect(spot.longitude).toBeLessThan(subject.longitude)
    expect(initialBearing(spot, subject)).toBeCloseTo(90, 1)
    expect(apparentElevationAngle(spot.ground + 1.7, 200, haversine(spot, subject))).toBeCloseTo(5, 1)
    expect(spot.discM).toBeCloseTo(20.5, 0)
    // 0.26° off in height is about 5% of 5°.
    expect(spot.alongM).toBeGreaterThan(90)
    expect(spot.alongM).toBeLessThan(150)
  })

  it('leaves out spots whose view of the subject is blocked', () => {
    // A 150 m wall 1000 m west of the subject: the ray is only ~112 m up there.
    const wall = (x: number) => (x < -950 && x > -1100 ? 150 : 0)
    const spots = standSpotsAt(0, options(wall, { azimuth: 90, altitude: 5 }))
    expect(spots.every((s) => s.distance < 1200)).toBe(true)
  })

  it('leaves out spots where a ridge behind the subject hides the body', () => {
    // From 2.2 km west, a 900 m ridge 4 km east of the subject stands 8° high.
    const ridge = (x: number) => (x > 4000 && x < 4400 ? 900 : 0)
    expect(standSpotsAt(0, options(ridge, { azimuth: 90, altitude: 5 }))).toEqual([])
  })

  it('has nothing with the body down or a minimum distance beyond the spot', () => {
    expect(standSpotsAt(0, options(() => 0, { azimuth: 90, altitude: -3 }))).toEqual([])
    expect(standSpotsAt(0, { ...options(() => 0, { azimuth: 90, altitude: 5 }), minDistance: 3000 })).toEqual([])
  })

  it('uses the moon as seen from the spot, not from the subject', () => {
    const opts = options(() => 0, { azimuth: 0, altitude: 0 })
    opts.position = moonPosition
    const day = Date.UTC(2027, 0, 22)
    const spots = Array.from({ length: 288 }, (_, i) => standSpotsAt(day + i * 300_000, opts)).flat()
    expect(spots.length).toBeGreaterThan(3)
    for (const s of spots) {
      const moon = moonPosition(s.utc, s.latitude, s.longitude)
      expect(Math.abs(initialBearing(s, subject) - moon.azimuth)).toBeLessThan(0.05)
      expect(Math.abs(apparentElevationAngle(s.ground + 1.7, 200, haversine(s, subject)) - moon.altitude)).toBeLessThan(0.03)
    }
  })
})

describe('ground the terrain model cannot place well', () => {
  // The same spot height 300 m out, on flat ground and on a 45° slope.
  const body = { azimuth: 90, altitude: Math.atan2(198.3, 300) * DEG }

  it('keeps a close spot on flat ground', () => {
    expect(standSpotsAt(0, options(() => 0, body))).toHaveLength(1)
  })

  it('leaves out a close spot on a steep slope', () => {
    expect(standSpotsAt(0, options((_, y) => y, body))).toEqual([])
  })
})

describe('lines of spots', () => {
  const spot = (min: number, distance: number): StandSpot => ({
    utc: min * 60_000, distance, longitude: 0, latitude: 0, ground: 0, azimuth: 0, altitude: 0, discM: 0, alongM: 0
  })

  it('joins neighbors and keeps near and far lines apart', () => {
    const runs = standRuns([[spot(0, 1000), spot(0, 5000)], [spot(1, 1050), spot(1, 4800)], [spot(2, 1100)], [], [spot(4, 1150)]], 60_000)
    expect(runs.map((r) => r.map((s) => s.distance))).toEqual([[1000, 1050, 1100], [5000, 4800], [1150]])
  })

  it('offers even times, or the middle of a short line', () => {
    const runs = [[3, 4, 5, 6].map((m) => spot(m, 1000)), [7, 8, 9].map((m) => spot(m, 9000))]
    expect(standPicks(runs, 300_000).map((s) => s.utc / 60_000)).toEqual([5, 8])
  })

  it('skips spots next to the one before', () => {
    // 10 m of walking a minute, about 1 km from the subject: 250 m apart is a new picture.
    const run = Array.from({ length: 61 }, (_, m) => ({ ...spot(m, 1000 + m), latitude: (m * 10) / 111_195 }))
    expect(standPicks([run], 300_000).map((s) => s.utc / 60_000)).toEqual([0, 25, 55])
  })
})
