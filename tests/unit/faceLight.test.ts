import { describe, expect, it } from 'vitest'
import {
  aspectOf, dayWindows, emptyFaceGrid, faceLightAt, faceMatches, faceSeasons, FACE_ROWS, fillFaceDay, gridDate,
  lightDirection, outlineNormal, prefersOutline, slopeOf, terrainNormal, type FacePoint, type Vec3
} from '@renderer/lib/faceLight'
import { previewLight, SKY_LIGHT } from '@renderer/lib/lightPreview'
import { sunPosition } from '@renderer/lib/sun'
import type { ShadowLevel } from '@renderer/lib/terrainShadow'

const flat = new Float32Array(360)
const wall = (normal: Vec3, skyline: ArrayLike<number> = flat): FacePoint => ({ normal, skyline })
const SOUTH: Vec3 = [0, -1, 0]
const NORTH: Vec3 = [0, 1, 0]
const ALL = { low: false, raking: false, side: false }

function yearOf(points: FacePoint[], latitude = 46.5, longitude = 8) {
  const grid = emptyFaceGrid(2027, 'Europe/Zurich')
  for (let d = 0; d < grid.days; d++) fillFaceDay(grid, d, points, (utc) => sunPosition(utc, latitude, longitude))
  return grid
}

describe('surface of a face', () => {
  it('reads slope and direction from the terrain', () => {
    const n = 64
    const heights = new Float32Array(n * n)
    // Rises 1:1 toward the north, so it faces south at 45°.
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = j * 10
    const level: ShadowLevel = { cx: 0, cy: 0, half: 320, n, heights, minHeight: 0, maxHeight: 640 }
    const normal = terrainNormal([level], 0, 0)
    expect(slopeOf(normal)).toBeCloseTo(45, 3)
    expect(aspectOf(normal)).toBeCloseTo(180, 3)
  })

  it('takes a wall from its outline, on the side it was seen from', () => {
    const corners = [{ x: 0, y: 0, height: 0 }, { x: 40, y: 0, height: 0 }, { x: 40, y: 0, height: 30 }, { x: 0, y: 0, height: 30 }]
    const south = outlineNormal(corners, { x: 20, y: -100, height: 10 })!
    expect(aspectOf(south)).toBeCloseTo(180, 5)
    expect(aspectOf(outlineNormal([...corners].reverse(), { x: 20, y: 100, height: 10 })!)).toBeCloseTo(0, 5)
    expect(prefersOutline(south, [0, 0, 1])).toBe(true)
    expect(prefersOutline(south, south)).toBe(false)
    expect(outlineNormal([corners[0], corners[1], { x: 80, y: 0, height: 0 }], { x: 0, y: 0, height: 9 })).toBeNull()
  })
})

describe('light on a face', () => {
  it('needs the sun in front of the surface and above the skyline', () => {
    expect(faceLightAt([wall(SOUTH)], { azimuth: 180, altitude: 30 })).toEqual({ share: 1, angle: expect.closeTo(60, 5) })
    expect(faceLightAt([wall(NORTH)], { azimuth: 180, altitude: 30 })).toEqual({ share: 0, angle: null })
    const ridge = new Float32Array(360).fill(35)
    expect(faceLightAt([wall(SOUTH), wall(SOUTH, ridge)], { azimuth: 180, altitude: 30 }).share).toBe(0.5)
  })

  it('names the side the light comes from', () => {
    // Viewer south of the face, looking north: west is on the left.
    expect(lightDirection(270, 180)).toBe('light from the left')
    expect(lightDirection(90, 180)).toBe('light from the right')
    expect(lightDirection(180, 180)).toBe('light from behind you')
    expect(lightDirection(0, 180)).toBe('light toward you')
  })
})

describe('the year', () => {
  it('lights a north wall only in summer, mornings and evenings', () => {
    const grid = yearOf([wall(NORTH)])
    const seasons = faceSeasons(grid, ALL, 0)
    expect(seasons).toHaveLength(1)
    expect(gridDate(grid, seasons[0].from).slice(0, 7)).toBe('2027-03')
    expect(gridDate(grid, seasons[0].to).slice(0, 7)).toBe('2027-09')
    expect(gridDate(grid, seasons[0].best).slice(0, 7)).toBe('2027-06')
    expect(dayWindows(grid, seasons[0].best, ALL, 0)).toHaveLength(2)
  })

  it('joins a season over New Year', () => {
    // Lit only around noon on the first and last days of the year.
    const grid = yearOf([wall(SOUTH)])
    const noon = (d: number) => d * FACE_ROWS + 75
    for (let i = 0; i < grid.share.length; i++) grid.share[i] = 0
    for (const d of [0, 1, 2, 363, 364]) grid.share[noon(d)] = 1
    const seasons = faceSeasons(grid, ALL, 180)
    expect(seasons).toEqual([{ from: 363, to: 2, best: 363, bestMinutes: 755 }])
  })

  it('filters by low sun, raking and side light', () => {
    const grid = emptyFaceGrid(2027, 'UTC')
    grid.share[0] = 1
    grid.angle[0] = 20
    grid.altitude[0] = 5
    grid.azimuth[0] = 100
    const every = { low: true, raking: true, side: true }
    expect(faceMatches(grid, 0, every, 180)).toBe(true)
    grid.angle[0] = 50
    expect(faceMatches(grid, 0, every, 180)).toBe(false)
    expect(faceMatches(grid, 0, { ...every, raking: false }, 180)).toBe(true)
    expect(faceMatches(grid, 0, { ...every, raking: false }, 100)).toBe(false)
    grid.share[0] = 0.1
    expect(faceMatches(grid, 0, ALL, 180)).toBe(false)
  })
})

describe('light preview', () => {
  const brightness = (alt: number, facing: number) => {
    const { sun, sky } = previewLight(alt)
    return sky.map((c, i) => c + sun[i] * facing)
  }
  it('keeps flat ground close to the photo under a high sun', () => {
    for (const c of brightness(60, Math.sin(Math.PI / 3))) expect(c).toBeGreaterThan(0.95)
    for (const c of brightness(60, Math.sin(Math.PI / 3))) expect(c).toBeLessThan(1.2)
  })
  it('makes a slope facing a low sun warm and brighter than flat ground', () => {
    const [r, , b] = brightness(4, 1)
    expect(r).toBeGreaterThan(b * 1.2)
    expect(r).toBeGreaterThan(2 * brightness(4, Math.sin((4 * Math.PI) / 180))[0])
  })
  it('is sky light alone once the sun is down', () => {
    expect(brightness(-2, 1)).toEqual(SKY_LIGHT)
  })
})
