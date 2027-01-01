// Imported routes as lines on the map (pure, no Cesium). engine/paths/RouteLayer.ts draws them.
import type { RouteLine, SavedRoute } from '@shared/types'
import { courseOf, COURSE_STEP, type PathCourse, type PlanLine } from './paths'
import { haversine, profileStats, type ProfileSample } from './profile'

// ───────────────────────────── length and ascent ─────────────────────────────

/** Ups and downs smaller than this are GPS noise (meters). */
const ASCENT_NOISE = 5

/** Meters. `ascent` is null when the file has no elevations. */
export function routeStats(route: Pick<SavedRoute, 'lines'>): { length: number; ascent: number | null } {
  let length = 0
  let ascent: number | null = null
  for (const { points, elevations } of route.lines) {
    const samples: ProfileSample[] = []
    let distance = 0
    for (let i = 0; i < points.length; i += 2) {
      const at = { longitude: points[i], latitude: points[i + 1] }
      if (i > 0) distance += haversine(samples[samples.length - 1], at)
      samples.push({ ...at, distance, elevation: elevations?.[i / 2] ?? null })
    }
    length += distance
    const stats = profileStats(samples, ASCENT_NOISE)
    if (stats) ascent = (ascent ?? 0) + stats.ascent
  }
  return { length, ascent }
}

// ───────────────────────────── what is drawn from where ─────────────────────────────

/** Up to this height above the ground (meters) routes are drawn in the finest level, 0. Each further one reaches twice as high, with half the points. */
const LOWEST = 2500
/** A level is left for the one below it this far under their border. */
const LEVEL_MARGIN = 0.85
const MAX_LEVEL = 14

/** The level for a height above the ground, coming from `current`. */
export function routeLevelAt(agl: number, current: number | null): number {
  const at = (height: number): number => Math.min(MAX_LEVEL, Math.max(0, Math.ceil(Math.log2(height / LOWEST))))
  const level = at(agl)
  return current !== null && level < current ? Math.min(current, at(agl / LEVEL_MARGIN)) : level
}

/** How far around the camera routes are drawn (meters), and how far apart their points are. */
export function routeLevel(level: number): { reach: number; step: number } {
  return { reach: Math.min(1_500_000, 40_000 * 2 ** level), step: COURSE_STEP * 2 ** level }
}

/** Points of all lines together at most: beyond, they are farther apart. */
const MAX_POINTS = 40_000
/** Points in a course at most. A change along it estimates the ground of all of it again. */
export const MAX_COURSE = 1000

/** The stretches of a line with a point within `reach` of a place, whole pieces of it. */
function within(line: PlanLine, x: number, y: number, reach: number): PlanLine[] {
  const { points: p, heights } = line
  const out: PlanLine[] = []
  const n = p.length / 2
  const inside = (i: number): boolean => {
    const [ax, ay] = [p[2 * i], p[2 * i + 1]]
    const [dx, dy] = [p[2 * i + 2] - ax, p[2 * i + 3] - ay]
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(ax + t * dx - x, ay + t * dy - y) < reach
  }
  for (let i = 0; i < n - 1; i++) {
    if (!inside(i)) continue
    const from = i
    while (i + 1 < n - 1 && inside(i + 1)) i++
    const to = i + 2
    out.push({ ...line, points: p.slice(2 * from, 2 * to), bridge: line.bridge.slice(from, to), heights: heights?.slice(from, to) })
  }
  return out
}

const lengthOf = ({ points: p }: PlanLine): number => {
  let length = 0
  for (let i = 2; i < p.length; i += 2) length += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1])
  return length
}

/** A course in parts of at most MAX_COURSE points, each starting with the last point of the one before. */
export function splitCourse(c: PathCourse): PathCourse[] {
  const parts = Math.max(1, Math.ceil((c.n - 1) / (MAX_COURSE - 1)))
  return Array.from({ length: parts }, (_, k) => {
    const from = Math.round(((c.n - 1) * k) / parts)
    const to = Math.round(((c.n - 1) * (k + 1)) / parts) + 1
    return { kind: c.kind, n: to - from, x: c.x.slice(from, to), y: c.y.slice(from, to), bridge: c.bridge.slice(from, to), heights: c.heights?.slice(from, to) }
  })
}

/** Courses for the lines around a place, `step` meters between their points or more, each with the index of its line. */
export function routeCourses(
  lines: PlanLine[],
  x: number,
  y: number,
  reach: number,
  step: number
): { courses: PathCourse[]; lineOf: number[]; step: number } {
  const near = lines.flatMap((line, index) => within(line, x, y, reach).map((part) => ({ part, index })))
  const length = near.reduce((sum, { part }) => sum + lengthOf(part), 0)
  const apart = Math.max(step, length / MAX_POINTS)
  const courses: PathCourse[] = []
  const lineOf: number[] = []
  for (const { part, index } of near) {
    const course = courseOf(part, apart)
    for (const c of course ? splitCourse(course) : []) {
      courses.push(c)
      lineOf.push(index)
    }
  }
  return { courses, lineOf, step: apart }
}

/** A route's points for the map: `toLocal` from degrees to the frame's meters, `heights` above the ellipsoid. */
export function routePlan(
  line: RouteLine,
  toLocal: (longitude: number, latitude: number) => { x: number; y: number },
  heights?: number[]
): PlanLine {
  const points: number[] = []
  for (let i = 0; i < line.points.length; i += 2) {
    const { x, y } = toLocal(line.points[i], line.points[i + 1])
    points.push(x, y)
  }
  return { kind: 'route', points, bridge: new Array<boolean>(points.length / 2).fill(false), heights }
}

/** The file's elevations are brought to the ground read next to them over this distance (meters). */
const BLEND_M = 200

/**
 * Fills the parts of a course whose ground hasn't been read (NaN) from the heights in the file.
 * Those can be tens of meters off, so they start at the height of the ground next to them.
 */
export function fillGround(ground: Float64Array, heights: Float64Array, step: number): void {
  const n = ground.length
  for (let i = 0; i < n; i++) {
    if (!Number.isNaN(ground[i])) continue
    const from = i
    while (i + 1 < n && Number.isNaN(ground[i + 1])) i++
    const before = from > 0 ? ground[from - 1] - heights[from - 1] : 0
    const after = i + 1 < n ? ground[i + 1] - heights[i + 1] : 0
    for (let k = from; k <= i; k++) {
      const a = Math.max(0, 1 - ((k - from + 1) * step) / BLEND_M)
      const b = Math.max(0, 1 - ((i - k + 1) * step) / BLEND_M)
      ground[k] = heights[k] + (before * a + after * b) / Math.max(1, a + b)
    }
  }
}
