// Footpaths, tracks and imported routes as smooth lines on the ground (pure, no Cesium).
// engine/paths/ reads the surface below them and draws them. Positions are meters in a local frame.
import type { PathKind } from '@shared/types'

/** A footpath or track from the map, or a route of the user's. */
export type LineKind = PathKind | 'route'

export interface PlanLine {
  kind: LineKind
  /** x, y, x, y, … */
  points: number[]
  /** Per point: it is on a bridge. */
  bridge: boolean[]
  /** Per point, its height where the source gives one (meters). */
  heights?: number[]
}

/** A line as evenly spaced points. */
export interface PathCourse {
  kind: LineKind
  n: number
  x: Float64Array
  y: Float64Array
  bridge: Uint8Array
  /** From the line's own heights. */
  heights?: Float64Array
}

/** Ends this close (meters) are the same place: tiles store positions to about half a meter. */
const JOIN_M = 1.5
/** Corners are rounded by cutting this much (meters) off both sides at most. */
const CORNER_M = 5
/** Distance between the points of a course seen from nearby (meters). */
export const COURSE_STEP = 4

/** What is drawn at a height of the camera: the higher, the farther paths reach and the coarser they are. */
export interface PathLevel {
  /** Up to this height above the ground (meters). */
  maxAgl: number
  /** How far from the focus paths are drawn (meters): beyond the corners of a view straight down. */
  reach: number
  /** Distance between the points of a course (meters): about three pixels at most. */
  step: number
}
export const PATH_LEVELS: readonly PathLevel[] = [
  { maxAgl: 2500, reach: 3000, step: COURSE_STEP },
  { maxAgl: 5000, reach: 6000, step: 10 },
  { maxAgl: 10_000, reach: 9000, step: 20 }
]
/** Above this height over the ground (meters) no paths are drawn. */
export const PATHS_MAX_AGL = PATH_LEVELS[PATH_LEVELS.length - 1].maxAgl
/** A level is left for the one below it this far under their border, so hovering there doesn't switch back and forth. */
const LEVEL_MARGIN = 0.85

/**
 * The camera's height over the ground. In a tilted view from high up the ground below it isn't
 * loaded; then it is the height over what it looks at, or else over the sea.
 */
export function pathsHeight(
  camera: { heightAgl: number | null; height: number; heightMsl: number } | null,
  target: { height: number } | null
): number | null {
  if (!camera) return null
  return camera.heightAgl ?? (target ? Math.max(0, camera.height - target.height) : camera.heightMsl)
}

/** Index of the level for a height above the ground, coming from `current`. */
export function pathLevelAt(agl: number, current: number | null): number {
  const last = PATH_LEVELS.length - 1
  const at = (height: number): number => {
    const k = PATH_LEVELS.findIndex((l) => height <= l.maxAgl)
    return k < 0 ? last : k
  }
  const level = at(agl)
  return current !== null && level < current ? Math.min(current, at(agl / LEVEL_MARGIN)) : level
}

/** Up to this height above the ground (meters) paths are centred on the camera, so turning it doesn't move them. */
const CENTRED_BELOW = 500
/**
 * How far ahead of the camera (meters along the ground) paths are centred: from high up on what it
 * looks at, but never so far that those below it are lost. Pitch in radians.
 */
export function pathFocus(agl: number, pitch: number, reach: number): number {
  const most = Math.min(1.5 * Math.max(0, agl - CENTRED_BELOW), 0.6 * reach)
  return pitch < 0 ? Math.min(most, Math.max(0, agl) / Math.tan(Math.min(Math.PI / 2, -pitch))) : most
}

/** Distance of a line from a place. */
function lineDistance({ points: p }: PlanLine, x: number, y: number): number {
  let best = Infinity
  for (let i = 0; i + 3 < p.length; i += 2) {
    const [dx, dy] = [p[i + 2] - p[i], p[i + 3] - p[i + 1]]
    const t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (y - p[i + 1]) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(p[i] + t * dx - x, p[i + 1] + t * dy - y))
  }
  return best
}

/**
 * The lines within `reach` of a place, the nearest first and only as many as make up `maxPoints`
 * points `step` apart. `reach` in the result is how far out none is missing.
 */
export function nearestLines(lines: PlanLine[], x: number, y: number, reach: number, step: number, maxPoints: number): { lines: PlanLine[]; reach: number } {
  const near = lines
    .map((line) => ({ line, distance: lineDistance(line, x, y) }))
    .filter((l) => l.distance < reach)
    .sort((a, b) => a.distance - b.distance)
  let points = 0
  for (let k = 0; k < near.length; k++) {
    const { points: p } = near[k].line
    let length = 0
    for (let i = 2; i < p.length; i += 2) length += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1])
    points += Math.max(2, Math.round(length / step) + 1)
    if (points > maxPoints) return { lines: near.slice(0, k).map((l) => l.line), reach: near[k].distance }
  }
  return { lines: near.map((l) => l.line), reach }
}

/** Cells in a row of the numbering below: more than there are across any frame. */
const ROW = 2 ** 20
function forNear(x: number, y: number, size: number, visit: (key: number) => void): void {
  const at = cellKey(x, y, size)
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) visit(at + dj * ROW + di)
}
const cellKey = (x: number, y: number, size: number): number => Math.floor(y / size) * ROW + Math.floor(x / size)

/** Joins lines of one kind end to end, where exactly two ends meet. */
export function joinLines(lines: PlanLine[]): PlanLine[] {
  const ends = new Map<number, Array<{ line: number; last: boolean; x: number; y: number }>>()
  lines.forEach(({ points: p }, line) => {
    for (const last of [false, true]) {
      const k = last ? p.length - 2 : 0
      const key = cellKey(p[k], p[k + 1], JOIN_M)
      const list = ends.get(key)
      const end = { line, last, x: p[k], y: p[k + 1] }
      if (list) list.push(end)
      else ends.set(key, [end])
    }
  })
  /** The one other end at this line's end, if there is just one. */
  const partner = (line: number, last: boolean): { line: number; last: boolean } | null => {
    const p = lines[line].points
    const x = p[last ? p.length - 2 : 0]
    const y = p[last ? p.length - 1 : 1]
    const found: Array<{ line: number; last: boolean }> = []
    forNear(x, y, JOIN_M, (key) => {
      for (const e of ends.get(key) ?? []) if (!(e.line === line && e.last === last) && Math.hypot(e.x - x, e.y - y) <= JOIN_M) found.push(e)
    })
    return found.length === 1 && lines[found[0].line].kind === lines[line].kind ? found[0] : null
  }
  const used = new Set<number>()
  const out: PlanLine[] = []
  for (let start = 0; start < lines.length; start++) {
    if (used.has(start)) continue
    // Back to the chain's first line, then along it.
    let at = { line: start, last: false }
    for (const seen = new Set([start]); ; ) {
      const before = partner(at.line, at.last)
      if (!before || seen.has(before.line) || used.has(before.line)) break
      seen.add(before.line)
      at = { line: before.line, last: !before.last }
    }
    const joined: PlanLine = { kind: lines[start].kind, points: [], bridge: [] }
    for (let next: { line: number; last: boolean } | null = at; next && !used.has(next.line); ) {
      used.add(next.line)
      const { points, bridge } = lines[next.line]
      const n = points.length / 2
      for (let i = joined.points.length ? 1 : 0; i < n; i++) {
        const k = next.last ? n - 1 - i : i
        joined.points.push(points[2 * k], points[2 * k + 1])
        joined.bridge.push(bridge[k])
      }
      next = partner(next.line, !next.last)
    }
    out.push(joined)
  }
  return out
}

/** Rounds a line's corners and spaces its points evenly, `step` meters apart; null for one too short to draw. */
export function courseOf(line: PlanLine, step = COURSE_STEP): PathCourse | null {
  const { points: p, heights: h } = line
  const n = p.length / 2
  const xs = [p[0]]
  const ys = [p[1]]
  const on = [line.bridge[0]]
  const hs = [h?.[0] ?? 0]
  const add = (x: number, y: number, bridge: boolean, height: number): void => {
    if (Math.hypot(x - xs[xs.length - 1], y - ys[ys.length - 1]) < 0.01) return
    xs.push(x)
    ys.push(y)
    on.push(bridge)
    hs.push(height)
  }
  for (let i = 1; i < n - 1; i++) {
    const [x, y] = [p[2 * i], p[2 * i + 1]]
    const [ax, ay] = [p[2 * i - 2] - x, p[2 * i - 1] - y]
    const [bx, by] = [p[2 * i + 2] - x, p[2 * i + 3] - y]
    const a = Math.min(0.5, CORNER_M / Math.max(1e-6, Math.hypot(ax, ay)))
    const b = Math.min(0.5, CORNER_M / Math.max(1e-6, Math.hypot(bx, by)))
    // A quadratic curve from a point before the corner to one after it.
    for (let k = 0; k <= 4; k++) {
      const t = k / 4
      const u = a * (1 - t) ** 2
      const v = b * t ** 2
      add(x + ax * u + bx * v, y + ay * u + by * v, line.bridge[i], h ? h[i] + (h[i - 1] - h[i]) * u + (h[i + 1] - h[i]) * v : 0)
    }
  }
  add(p[2 * n - 2], p[2 * n - 1], line.bridge[n - 1], h?.[n - 1] ?? 0)
  const along = [0]
  for (let i = 1; i < xs.length; i++) along.push(along[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]))
  const length = along[along.length - 1]
  if (length < 1) return null
  const m = Math.max(2, Math.round(length / step) + 1)
  const course: PathCourse = { kind: line.kind, n: m, x: new Float64Array(m), y: new Float64Array(m), bridge: new Uint8Array(m) }
  if (h) course.heights = new Float64Array(m)
  for (let i = 0, k = 1; i < m; i++) {
    const s = (length * i) / (m - 1)
    while (k < along.length - 1 && along[k] < s) k++
    const t = Math.min(1, (s - along[k - 1]) / (along[k] - along[k - 1]))
    course.x[i] = xs[k - 1] + t * (xs[k] - xs[k - 1])
    course.y[i] = ys[k - 1] + t * (ys[k] - ys[k - 1])
    if (course.heights) course.heights[i] = hs[k - 1] + t * (hs[k] - hs[k - 1])
    course.bridge[i] = (t < 0.5 ? on[k - 1] : on[k]) ? 1 : 0
  }
  return course
}

/** Points without a height are filled in between known ones this close (points). */
export const MAX_GAP = 12
/** Anything on the surface that is shorter than this along the path (meters each way) is a tree or a roof, not a hill. */
const OPENING_M = 28
/** What stands out less than the first is ground, more than the second a tree (meters). */
const BUMP = [1.2, 3.5]
/** Paths climb at most this steeply; what is higher above its surroundings is a crown or a cliff's top. */
const MAX_SLOPE = 0.8
/** What is this much higher than a path could climb (meters) was read off a cliff beside it. */
const MISREAD_M = 3.5
/** Steeper than this between two points is the wall of a cliff, not a path's own climb. */
const WALL_SLOPE = 2
/**
 * Heights are only corrected by others read from tiles at most this many times and meters coarser.
 * Out of view they can come from tiles so coarse that they are off by more than any mountain.
 */
const COARSER = [4, 8]
const coarser = (error: number, than: number): boolean => error > COARSER[0] * than + COARSER[1]
/** Heights are averaged this far to both sides (meters). */
const SMOOTH_M = 16
/** A distance along a course as a number of its points. */
const inPoints = (meters: number, step: number): number => Math.max(1, Math.round(meters / step))

/** Smallest (or, for sign −1, largest) value within `r` points. */
function extreme(v: Float64Array, r: number, sign: 1 | -1): Float64Array {
  return v.map((_, i) => {
    let best = Infinity
    for (let k = Math.max(0, i - r); k <= Math.min(v.length - 1, i + r); k++) best = Math.min(best, sign * v[k])
    return sign * best
  })
}

/**
 * Heights with `opening` more of them before the first, carrying on its slope: a hill that ends with
 * the line would count as a bump otherwise. Trees don't disturb the slope, a median, or the height,
 * the lowest near the end.
 */
function extended(h: Float64Array, opening: number): Float64Array {
  const n = Math.min(h.length, 3 * opening)
  const slopes: number[] = []
  for (let i = 0; i < n; i++) for (let j = i + Math.max(1, Math.floor(n / 3)); j < n; j++) slopes.push((h[j] - h[i]) / (j - i))
  const slope = slopes.sort((a, b) => a - b)[slopes.length >> 1] ?? 0
  let base = Infinity
  for (let i = 0; i <= Math.min(opening, h.length - 1); i++) base = Math.min(base, h[i] - slope * i)
  const out = new Float64Array(h.length + opening)
  for (let k = 1; k <= opening; k++) out[opening - k] = base - slope * k
  out.set(h, opening)
  return out
}

/** Takes off everything on a profile that is narrower than the opening. */
function opened(h: Float64Array, opening: number): Float64Array {
  const both = extended(extended(h, opening).reverse(), opening).reverse()
  return extreme(extreme(both, opening, 1), opening, -1).slice(opening, opening + h.length)
}

/**
 * The ground along a course from the surface heights read at its points (NaN: none read there).
 * The surface has trees and roofs on it where they are modeled, and a line that climbs over each
 * looks torn. So these bumps are taken off. `levelGround` does the rest, with all courses known.
 * `step`: meters between the points. `errors`: as for `levelGround`.
 */
export function groundAlong(surface: Float64Array, bridge: Uint8Array, step = COURSE_STEP, errors: Float64Array = new Float64Array(surface.length)): Float64Array {
  const opening = inPoints(OPENING_M, step)
  const out = new Float64Array(surface.length).fill(NaN)
  const known: number[] = []
  surface.forEach((h, i) => !Number.isNaN(h) && known.push(i))
  /** Heights from a much coarser tile say nothing about what stands out next to them. */
  const alike = (a: number, b: number): boolean => !coarser(errors[a], errors[b]) && !coarser(errors[b], errors[a])
  for (let from = 0; from < known.length; ) {
    let to = from
    while (to + 1 < known.length && known[to + 1] - known[to] <= MAX_GAP && alike(known[to], known[to + 1])) to++
    const start = known[from]
    const h = new Float64Array(known[to] - start + 1)
    h[0] = surface[start]
    for (let k = from + 1; k <= to; k++) {
      const [a, b] = [known[k - 1], known[k]]
      for (let i = a + 1; i <= b; i++) h[i - start] = surface[a] + ((surface[b] - surface[a]) * (i - a)) / (b - a)
    }
    const g = opened(h, opening)
    for (let i = 0; i < h.length; i++) {
      const t = Math.max(0, Math.min(1, (h[i] - g[i] - BUMP[0]) / (BUMP[1] - BUMP[0])))
      out[start + i] = bridge[start + i] ? h[i] : g[i] + (h[i] - g[i]) * (1 - t * t * (3 - 2 * t))
    }
    // A short gap to the stretch before, of other coarseness, is filled from the finer side.
    const last = known[from - 1]
    if (start - last <= MAX_GAP) out.fill(errors[last] < errors[start] ? out[last] : out[start], last + 1, start)
    from = to + 1
  }
  return out
}

/** A line's end meets another line at most this far away (meters), and is led to its height over this distance. */
const MEET_M = 3
const LEAD_M = 48

/** The end of a course, and the point of another (or its own other end) that is at the same place. */
export interface Meeting {
  course: number
  /** Its first point or its last. */
  end: number
  other: number
  at: number
  /** The other line goes on there. */
  passing: boolean
  /** It does so on a bridge, maybe far above. */
  below: boolean
}

/** Where lines meet: at their ends. Takes a while for many lines, and is the same as long as they are. */
export function meetings(courses: readonly PathCourse[], step = COURSE_STEP): Meeting[] {
  // A line passing through has a point at most half a step away.
  const meet = Math.max(MEET_M, 0.6 * step)
  const cells = new Map<number, Array<[number, number]>>()
  courses.forEach((c, k) => {
    for (let i = 0; i < c.n; i++) {
      const key = cellKey(c.x[i], c.y[i], meet)
      const list = cells.get(key)
      if (list) list.push([k, i])
      else cells.set(key, [[k, i]])
    }
  })
  const out: Meeting[] = []
  courses.forEach((c, course) => {
    for (const end of [0, c.n - 1]) {
      forNear(c.x[end], c.y[end], meet, (key) => {
        for (const [other, at] of cells.get(key) ?? []) {
          const o = courses[other]
          if (Math.hypot(o.x[at] - c.x[end], o.y[at] - c.y[end]) > meet) continue
          const passing = at !== 0 && at !== o.n - 1
          // A ring meets itself; a line shorter than `meet` doesn't.
          if (other === course && (passing || at === end || (c.n - 1) * step <= 2 * meet)) continue
          out.push({ course, end, other, at, passing, below: passing && o.bridge[at] === 1 && c.bridge[end] === 0 })
        }
      })
    }
  })
  return out
}

/** A stretch of a course whose heights were read off a cliff. */
interface Misread {
  course: number
  from: number
  to: number
}

/** A point of a course, and that of another at the same place. */
interface Link {
  at: number
  other: number
  otherAt: number
}

/**
 * Limits how steeply the lines climb, along each and from one to the next: beside a cliff the
 * surface at a line's points can be the top of the cliff. A short line may have no other heights,
 * and only those it meets tell. Such stretches are brought down to the ground next to them; then
 * all is smoothed. `errors`: how coarse the tile was that each height was read from (meters).
 */
export function levelGround(
  courses: readonly PathCourse[],
  ground: Float64Array[],
  step = COURSE_STEP,
  met = meetings(courses, step),
  errors: readonly Float64Array[] = courses.map((c) => new Float64Array(c.n))
): void {
  const links: Link[][] = courses.map(() => [])
  for (const { course, end, other, at, below } of met) {
    // The height of a bridge says nothing about that of a path below it.
    if (below) continue
    links[course].push({ at: end, other, otherAt: at })
    links[other].push({ at, other: course, otherAt: end })
  }
  const rise = MAX_SLOPE * step
  const errorAt = errors.map(filled)
  const most = limited(ground, links, rise, errorAt)
  const misread = misreadStretches(ground, most)
  // What was read stands: a stretch brought down too far must not take its neighbors along. And
  // what was read from a coarse tile is brought up to what was read from finer ones.
  const known = most.map((m) => m.map((h) => -h))
  for (const { course, from, to } of misread) known[course].fill(Infinity, from, to + 1)
  const least = limited(known, links, rise, errorAt).map((m) => m.map((h) => -h))
  layStretches(ground, most, links, misread, step)
  most.forEach((m, k) => m.forEach((h, i) => (m[i] = Math.max(h, least[k][i]))))
  const level = limited(most, links, rise, errorAt)
  const reach = inPoints(SMOOTH_M, step)
  ground.forEach((g, k) => {
    g.set(level[k])
    for (let i = 0; i < g.length; i++) {
      if (Number.isNaN(g[i])) continue
      const start = i
      while (i + 1 < g.length && !Number.isNaN(g[i + 1])) i++
      g.set(smoothed(g.slice(start, i + 1), reach), start)
    }
  })
}

/** Errors with those of points between readings (Infinity) taken from the reading before, or the first. */
function filled(errors: Float64Array): Float64Array {
  let last = errors.find(Number.isFinite) ?? 0
  return errors.map((e) => (last = Number.isFinite(e) ? e : last))
}

/** The heights, lowered where they are more than `rise` per point above others, along the lines and across their links. */
function limited(heights: Float64Array[], links: Link[][], rise: number, errors: Float64Array[]): Float64Array[] {
  // Comparisons with NaN are false: no limit passes through unread parts.
  const out = heights.map((h) => h.slice())
  const waiting = new Set(out.keys())
  for (const k of waiting) {
    waiting.delete(k)
    const m = out[k]
    const e = errors[k]
    for (let i = 1; i < m.length; i++) if (m[i] > m[i - 1] + rise && !coarser(e[i - 1], e[i])) m[i] = m[i - 1] + rise
    for (let i = m.length - 2; i >= 0; i--) if (m[i] > m[i + 1] + rise && !coarser(e[i + 1], e[i])) m[i] = m[i + 1] + rise
    for (const { at, other, otherAt } of links[k]) {
      if (!(out[other][otherAt] > m[at] + rise) || coarser(e[at], errors[other][otherAt])) continue
      out[other][otherAt] = m[at] + rise
      waiting.add(other)
    }
  }
  return out
}

/** The stretches that are above their limit, and far so somewhere. */
function misreadStretches(ground: Float64Array[], most: Float64Array[]): Misread[] {
  const out: Misread[] = []
  ground.forEach((g, course) => {
    const m = most[course]
    for (let i = 0; i < g.length; i++) {
      if (!(g[i] > m[i])) continue
      const from = i
      let off = g[i] - m[i]
      while (i + 1 < g.length && g[i + 1] > m[i + 1]) {
        i++
        off = Math.max(off, g[i] - m[i])
      }
      if (off > MISREAD_M) out.push({ course, from, to: i })
    }
  })
  return out
}

/**
 * Brings stretches in `most` down to the heights known next to them. They keep the ups and downs
 * `read` there, but for the walls: on a slope steeper than thought they still climb.
 */
function layStretches(read: Float64Array[], most: Float64Array[], links: Link[][], misread: Misread[], step: number): void {
  const rise = MAX_SLOPE * step
  const unknown = most.map((m) => new Uint8Array(m.length))
  for (const { course, from, to } of misread) unknown[course].fill(1, from, to + 1)
  /** False if fewer than `enough` heights are known. */
  const lay = ({ course, from, to }: Misread, enough: number): boolean => {
    const g = most[course]
    const known: Array<[at: number, height: number]> = []
    const add = (at: number, other: number, otherAt: number): void => {
      const height = most[other][otherAt]
      if (!unknown[other][otherAt] && !Number.isNaN(height)) known.push([at, height])
    }
    if (from > 0) add(from - 1, course, from - 1)
    if (to + 1 < g.length) add(to + 1, course, to + 1)
    for (const { at, other, otherAt } of links[course]) if (at >= from && at <= to) add(at, other, otherAt)
    if (known.length < enough) return false
    known.sort((a, b) => a[0] - b[0])
    // From the point before the stretch to the one after it.
    const h = read[course]
    const shape = new Float64Array(to - from + 3)
    for (let i = from; i <= to + 1; i++) {
      const climb = h[i] - h[i - 1]
      shape[i - from + 1] = shape[i - from] + (Math.abs(climb) < WALL_SLOPE * step ? Math.max(-rise, Math.min(rise, climb)) : 0)
    }
    const offsets = known.map(([at, height]) => height - shape[at - from + 1])
    for (let i = from, k = 0; i <= to; i++) {
      while (k < known.length && known[k][0] < i) k++
      const [a, b] = [Math.max(0, k - 1), Math.min(k, known.length - 1)]
      const t = known[a][0] === known[b][0] ? 0 : Math.max(0, i - known[a][0]) / (known[b][0] - known[a][0])
      g[i] = Math.min(g[i], shape[i - from + 1] + offsets[a] + t * (offsets[b] - offsets[a]))
    }
    unknown[course].fill(0, from, to + 1)
    return true
  }
  // Those with ground on both sides first: a line leading on from one may have no other.
  for (let left = misread, enough = 2; left.length > 0 && enough > 0; ) {
    const rest = left.filter((m) => !lay(m, enough))
    enough = rest.length < left.length ? 2 : enough - 1
    left = rest
  }
}

/** Averages of up to `most` points to both sides, the nearer the heavier. */
function smoothed(g: Float64Array, most: number): Float64Array {
  return g.map((_, i) => {
    let sum = 0
    let weights = 0
    // As far to both sides, so the ends of a slope stay where they are.
    const r = Math.min(most, i, g.length - 1 - i)
    for (let k = -r; k <= r; k++) {
      const w = r + 1 - Math.abs(k)
      sum += w * g[i + k]
      weights += w
    }
    return sum / weights
  })
}

/** Lines that end at lines that end at others: each round brings the next ones to their height. */
const MEET_ROUNDS = 4

/** Brings the ends of lines to the height of the lines they meet, which were estimated on their own. */
export function meetHeights(courses: readonly PathCourse[], ground: Float64Array[], step = COURSE_STEP, met = meetings(courses, step)): void {
  const lead = inPoints(LEAD_M, step)
  const meetingsAt = new Map<string, Meeting[]>()
  for (const m of met) {
    const key = `${m.course} ${m.end}`
    const list = meetingsAt.get(key)
    if (list) list.push(m)
    else meetingsAt.set(key, [m])
  }
  const ends = [...meetingsAt.values()]
  for (let round = 0; round < MEET_ROUNDS; round++) {
    const shifts = ends.map((here) => {
      const { course, end } = here[0]
      const own = ground[course][end]
      let lowest = own
      let passing = Infinity
      for (const { other, at, passing: through } of here) {
        const height = ground[other][at]
        if (Number.isNaN(height)) continue
        if (through) passing = Math.min(passing, height)
        else lowest = Math.min(lowest, height)
      }
      // A line passing through keeps its height; where only ends meet, all go to the lowest.
      return (passing < Infinity ? passing : lowest) - own
    })
    if (!shifts.some((shift) => Math.abs(shift) > 0.01)) return
    ends.forEach((here, e) => {
      const { course, end } = here[0]
      const g = ground[course]
      const last = g.length - 1
      if (!(Math.abs(shifts[e]) > 0)) return
      // An end that meets nothing moves along, one that does is brought to its own height.
      const reach = meetingsAt.has(`${course} ${last - end}`) ? Math.min(lead, last) : lead
      for (let i = 0; i < Math.min(reach, g.length); i++) g[end === 0 ? i : end - i] += shifts[e] * (1 - i / reach)
    })
  }
}

/** Floats per vertex: position (3), direction (3), side (±1), how much wider at a bend, mark (see `ribbon`). */
export const RIBBON_STRIDE = 9

/** Pieces the strip has between two points where it is seen from close by. */
const FINE_PIECES = 4

/** A smooth curve through b (t = 0) and c (t = 1): Catmull–Rom. */
const curve = (a: number, b: number, c: number, d: number, t: number): number =>
  b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))

/** One stretch of a course with ground heights, as x, y, z triples; curved between the points where `near`. */
function stretch(c: PathCourse, g: Float64Array, from: number, to: number, near: (x: number, y: number) => boolean): number[] {
  const out: number[] = []
  for (let i = from; i <= to; i++) {
    out.push(c.x[i], c.y[i], g[i])
    if (i === to || !near(c.x[i], c.y[i])) continue
    const a = Math.max(from, i - 1)
    const d = Math.min(to, i + 2)
    for (let k = 1; k < FINE_PIECES; k++) {
      const t = k / FINE_PIECES
      for (const v of [c.x, c.y, g]) out.push(curve(v[a], v[i], v[i + 1], v[d], t))
    }
  }
  return out
}

/** What the shader tells footpaths and tracks apart by. */
const pathMark = ({ kind }: PathCourse): number => (kind === 'track' ? 1 : 0)

/**
 * The courses as strips of triangles, two vertices per point; parts without a ground height are
 * left out. `mark` is the number the shader picks a course's look by.
 */
export function ribbon(
  courses: PathCourse[],
  ground: Float64Array[],
  radius: number,
  near: (x: number, y: number) => boolean = () => false,
  mark: (course: PathCourse, index: number) => number = pathMark
): { vertices: Float32Array; indices: Uint32Array } {
  const strips: Array<{ points: number[]; mark: number }> = []
  courses.forEach((c, k) => {
    const g = ground[k]
    for (let i = 0; i < c.n; i++) {
      if (Number.isNaN(g[i])) continue
      const from = i
      while (i + 1 < c.n && !Number.isNaN(g[i + 1])) i++
      if (i > from) strips.push({ points: stretch(c, g, from, i, near), mark: mark(c, k) })
    }
  })
  const total = strips.reduce((sum, s) => sum + s.points.length / 3, 0)
  const vertices = new Float32Array(total * 2 * RIBBON_STRIDE)
  const indices = new Uint32Array((total - strips.length) * 6)
  let v = 0
  let at = 0
  for (const { points: p, mark } of strips) {
    const n = p.length / 3
    for (let i = 0; i < n; i++) {
      const a = 3 * Math.max(0, i - 1)
      const b = 3 * Math.min(n - 1, i + 1)
      const [x0, y0, h] = [p[3 * i], p[3 * i + 1], p[3 * i + 2]]
      const [dx, dy, dz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]
      const length = Math.hypot(dx, dy, dz) || 1
      // Half the bend's angle narrows the strip by its cosine.
      const step = Math.hypot(p[b] - x0, p[b + 1] - y0) + Math.hypot(x0 - p[a], y0 - p[a + 1])
      const wider = Math.min(2, step / Math.max(1e-6, Math.hypot(dx, dy)))
      const up = 1 + h / radius
      const [x, y] = [x0 * up, y0 * up]
      for (const side of [-1, 1]) {
        vertices.set([x, y, h - (x * x + y * y) / (2 * radius), dx / length, dy / length, dz / length, side, wider, mark], v * RIBBON_STRIDE)
        v++
      }
      if (i < n - 1) {
        indices.set([v - 2, v - 1, v, v - 1, v + 1, v], at)
        at += 6
      }
    }
  }
  return { vertices, indices }
}
