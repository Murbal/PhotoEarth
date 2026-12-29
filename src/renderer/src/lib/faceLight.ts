// When direct sun hits a mountain face or wall, and at what angle (pure, no Cesium). Points spread
// over the face each get a surface normal and a traced skyline. The sun lights a point while it is
// above that skyline and in front of the surface. The skylines don't depend on the date, so a
// whole year is then a matter of looking sun positions up in them.

import { azDelta, wrap360 } from './panorama'
import { skylineAt } from './horizon'
import { sunDirectionENU, type SunPosition } from './sun'
import { heightAt, type ShadowLevel } from './terrainShadow'
import type { ViewshedPoint } from './viewshed'
import { addDays, daysInYear, formatDateParts, offsetMinutes, zonedToUtc } from './time'

export type Vec3 = [number, number, number]

/** Height grids around the face: ~12 m cells on it, out to 80 km for the skyline. */
export const FACE_LEVEL_HALF = [3000, 20000, 80000] as const
export const FACE_LEVEL_CELLS = [512, 512, 384] as const
export const FACE_SKYLINE_BINS = 360

/** Time step of the year grid, minutes. */
export const FACE_STEP = 10
export const FACE_ROWS = 1440 / FACE_STEP

/** Light skimming the surface below this angle picks out its texture, degrees. */
export const RAKING_ANGLE = 30
/** "Low sun": warm light, degrees. */
export const LOW_SUN_ALTITUDE = 10
/** Sidelight: this far from the viewer's side of the face, degrees. */
const SIDE_RANGE = [45, 135] as const
/** A moment counts once this share of the face is lit. */
export const MIN_SHARE = 0.25

const DEG = 180 / Math.PI

/** Upward unit normal of the terrain at a point. */
export function terrainNormal(levels: readonly (ShadowLevel | null)[], x: number, y: number): Vec3 {
  const c = heightAt(levels, x, y)?.cell ?? 1
  const h = (dx: number, dy: number) => heightAt(levels, x + dx, y + dy)?.height ?? 0
  const gx = (h(c, 0) - h(-c, 0)) / (2 * c)
  const gy = (h(0, c) - h(0, -c)) / (2 * c)
  const l = Math.hypot(gx, gy, 1)
  return [-gx / l, -gy / l, 1 / l]
}

/**
 * Normal of the plane that fits an outline best, on the side of `viewer` (who can see the face,
 * having just outlined it). Null when the corners are in a line.
 */
export function outlineNormal(corners: readonly ViewshedPoint[], viewer: ViewshedPoint): Vec3 | null {
  const o = corners[0]
  if (!o) return null
  const n: Vec3 = [0, 0, 0]
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i]
    const q = corners[(i + 1) % corners.length]
    const a = [p.x - o.x, p.y - o.y, p.height - o.height]
    const b = [q.x - o.x, q.y - o.y, q.height - o.height]
    n[0] += a[1] * b[2] - a[2] * b[1]
    n[1] += a[2] * b[0] - a[0] * b[2]
    n[2] += a[0] * b[1] - a[1] * b[0]
  }
  const l = Math.hypot(...n)
  if (!(l > 2)) return null
  const side = n[0] * (viewer.x - o.x) + n[1] * (viewer.y - o.y) + n[2] * (viewer.height - o.height)
  return n.map((v) => (v / l) * (side < 0 ? -1 : 1)) as Vec3
}

/** Steepness of a surface, degrees: 0 flat, 90 a wall. */
export const slopeOf = (n: Vec3): number => Math.acos(Math.min(1, Math.abs(n[2]))) * DEG
/** Compass direction a surface faces. */
export const aspectOf = (n: Vec3): number => wrap360(Math.atan2(n[0], n[1]) * DEG)

export function meanNormal(normals: readonly Vec3[]): Vec3 {
  const s: Vec3 = [0, 0, 0]
  for (const n of normals) for (let i = 0; i < 3; i++) s[i] += n[i]
  const l = Math.hypot(...s) || 1
  return [s[0] / l, s[1] / l, s[2] / l]
}

/**
 * Whether the drawn outline describes the surface better than the terrain does. World Terrain has
 * no buildings and rounds small cliffs off, so a wall outlined on one is much steeper than it.
 */
export function prefersOutline(outline: Vec3 | null, terrain: Vec3): boolean {
  return !!outline && slopeOf(outline) > 50 && slopeOf(outline) - slopeOf(terrain) > 20
}

export interface FacePoint {
  normal: Vec3
  /** Skyline elevation by azimuth (lib/horizon.ts). */
  skyline: ArrayLike<number>
}

export interface FaceLight {
  /** Share of the face in direct sun, 0–1. */
  share: number
  /** Mean angle between the sunlight and the lit surface: 0 skims it, 90 hits it head-on. Null when unlit. */
  angle: number | null
}

export function faceLightAt(points: readonly FacePoint[], sun: SunPosition): FaceLight {
  const s = sunDirectionENU(sun)
  let lit = 0
  let angles = 0
  for (const p of points) {
    const facing = p.normal[0] * s[0] + p.normal[1] * s[1] + p.normal[2] * s[2]
    if (facing <= 0 || sun.altitude <= skylineAt(p.skyline, sun.azimuth)) continue
    lit++
    angles += Math.asin(Math.min(1, facing)) * DEG
  }
  return { share: points.length ? lit / points.length : 0, angle: lit ? angles / lit : null }
}

/** One calendar year by local time of day. Cell = day · FACE_ROWS + row, at the row's start time. */
export interface FaceGrid {
  year: number
  days: number
  timeZone: string
  share: Float32Array
  /** Light angle on the surface (NaN when unlit). */
  angle: Float32Array
  altitude: Float32Array
  azimuth: Float32Array
}

export function emptyFaceGrid(year: number, timeZone: string): FaceGrid {
  const days = daysInYear(year)
  const make = () => new Float32Array(days * FACE_ROWS)
  return { year, days, timeZone, share: make(), angle: make(), altitude: make(), azimuth: make() }
}

export const gridDate = (grid: Pick<FaceGrid, 'year'>, day: number): string => addDays(formatDateParts(grid.year, 1, 1), day)

/** Fills one day of the grid. */
export function fillFaceDay(
  grid: FaceGrid,
  day: number,
  points: readonly FacePoint[],
  position: (utc: number) => SunPosition
): void {
  const date = gridDate(grid, day)
  const start = zonedToUtc(date, 0, grid.timeZone)
  const end = zonedToUtc(addDays(date, 1), 0, grid.timeZone)
  const linear = end - start === 86_400_000 && offsetMinutes(start, grid.timeZone) === offsetMinutes(end, grid.timeZone)
  for (let row = 0; row < FACE_ROWS; row++) {
    const minutes = row * FACE_STEP
    const sun = position(linear ? start + minutes * 60_000 : zonedToUtc(date, minutes, grid.timeZone))
    const i = day * FACE_ROWS + row
    // Below −5° nothing is lit whatever the skyline.
    const light = sun.altitude > -5 ? faceLightAt(points, sun) : { share: 0, angle: null }
    grid.share[i] = light.share
    grid.angle[i] = light.angle ?? Number.NaN
    grid.altitude[i] = sun.altitude
    grid.azimuth[i] = sun.azimuth
  }
}

export interface FaceFilters {
  low: boolean
  raking: boolean
  side: boolean
}

/** Whether a cell has the wanted light. `viewer` is the compass direction from the face to the viewer. */
export function faceMatches(grid: FaceGrid, i: number, filters: FaceFilters, viewer: number): boolean {
  if (grid.share[i] < MIN_SHARE) return false
  if (filters.low && grid.altitude[i] > LOW_SUN_ALTITUDE) return false
  if (filters.raking && !(grid.angle[i] <= RAKING_ANGLE)) return false
  if (filters.side) {
    const off = Math.abs(azDelta(grid.azimuth[i], viewer))
    if (off < SIDE_RANGE[0] || off > SIDE_RANGE[1]) return false
  }
  return true
}

/** Where the light comes from for a viewer looking at the face. */
export function lightDirection(sunAzimuth: number, viewer: number): string {
  const off = azDelta(sunAzimuth, viewer)
  const size = Math.abs(off)
  if (size < SIDE_RANGE[0]) return 'light from behind you'
  if (size > SIDE_RANGE[1]) return 'light toward you'
  // The viewer looks along viewer + 180°, so an azimuth clockwise of their own is on their left.
  return off > 0 ? 'light from the left' : 'light from the right'
}

/** Matching stretches of one day, local minutes [start, end). */
export function dayWindows(grid: FaceGrid, day: number, filters: FaceFilters, viewer: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (let row = 0; row < FACE_ROWS; row++) {
    if (!faceMatches(grid, day * FACE_ROWS + row, filters, viewer)) continue
    const last = out[out.length - 1]
    if (last && last[1] === row * FACE_STEP) last[1] += FACE_STEP
    else out.push([row * FACE_STEP, (row + 1) * FACE_STEP])
  }
  return out
}

export interface FaceSeason {
  /** Day of the year (0-based), inclusive. `from` > `to` when the season runs over New Year. */
  from: number
  to: number
  /** The day with the most matching light, and the middle of its longest stretch (minutes). */
  best: number
  bestMinutes: number
}

/** Gaps this short (days) don't end a season. */
const SEASON_GAP = 3

/** Times of year with matching light. */
export function faceSeasons(grid: FaceGrid, filters: FaceFilters, viewer: number): FaceSeason[] {
  const windows = Array.from({ length: grid.days }, (_, d) => dayWindows(grid, d, filters, viewer))
  const total = (d: number) => windows[d].reduce((sum, [a, b]) => sum + b - a, 0)
  const seasons: Array<{ from: number; to: number }> = []
  for (let d = 0; d < grid.days; d++) {
    if (windows[d].length === 0) continue
    const last = seasons[seasons.length - 1]
    if (last && d - last.to <= SEASON_GAP + 1) last.to = d
    else seasons.push({ from: d, to: d })
  }
  const first = seasons[0]
  const last = seasons[seasons.length - 1]
  if (seasons.length > 1 && first.from + grid.days - last.to <= SEASON_GAP + 1) {
    seasons.shift()
    last.to = first.to
  }
  return seasons.map(({ from, to }) => {
    let best = from
    for (let d = from; ; d = (d + 1) % grid.days) {
      if (total(d) > total(best)) best = d
      if (d === to) break
    }
    const [a, b] = windows[best].reduce((x, y) => (y[1] - y[0] > x[1] - x[0] ? y : x))
    return { from, to, best, bestMinutes: (a + b) / 2 }
  })
}
