import { describe, expect, it } from 'vitest'
import { PathHeights } from '@renderer/lib/pathHeights'
import { ribbon, RIBBON_STRIDE, type PlanLine } from '@renderer/lib/paths'
import { fillGround, MAX_COURSE, routeCourses, routeLevel, routeLevelAt, routePlan, routeStats, splitCourse } from '@renderer/lib/routes'

const line = (points: number[], heights?: number[]): PlanLine => ({ kind: 'route', points, bridge: new Array<boolean>(points.length / 2).fill(false), heights })

describe('routeStats', () => {
  it('adds up the lines without the gaps between them, and ignores small ups and downs', () => {
    const lines = [
      { points: [0, 0, 0.01, 0, 0.02, 0, 0.03, 0], elevations: [100, 102, 100, 160] },
      { points: [1, 0, 1.01, 0], elevations: [0, 40] }
    ]
    const { length, ascent } = routeStats({ lines })
    expect(length).toBeGreaterThan(4 * 1110)
    expect(length).toBeLessThan(4 * 1115)
    expect(ascent).toBe(100)
  })

  it('has no ascent without elevations', () => {
    expect(routeStats({ lines: [{ points: [0, 0, 0.01, 0], elevations: null }] }).ascent).toBeNull()
  })
})

describe('routeLevelAt', () => {
  it('gets coarser with height, and finer again only well below the border', () => {
    expect([0, 2500, 2600, 5100, 400_000].map((h) => routeLevelAt(h, null))).toEqual([0, 0, 1, 2, 8])
    expect(routeLevelAt(2400, 1)).toBe(1)
    expect(routeLevelAt(2000, 1)).toBe(0)
    expect(routeLevelAt(2600, 0)).toBe(1)
    expect(routeLevel(3)).toEqual({ reach: 320_000, step: 32 })
  })
})

describe('routeCourses', () => {
  it('keeps the parts of lines in reach, with the line each is from', () => {
    const away = line([50_000, 0, 51_000, 0])
    // Passes by, leaves and comes back.
    const passing = line([-9000, 500, 9000, 500, 9000, 50_000, -100, 50_000, -100, 600])
    const { courses, lineOf, step } = routeCourses([away, passing], 0, 0, 1000, 4)
    expect(step).toBe(4)
    expect(new Set(lineOf)).toEqual(new Set([1]))
    expect(courses[0].x[0]).toBe(-9000)
    expect(courses.at(-1)!.y.at(-1)).toBe(600)
    expect(courses.every((c) => c.n <= MAX_COURSE)).toBe(true)
  })

  it('spreads the points of very long routes', () => {
    const { courses, step } = routeCourses([line([0, 0, 800_000, 0])], 0, 0, 1e6, 4)
    expect(step).toBe(20)
    expect(courses.reduce((sum, c) => sum + c.n, 0)).toBeLessThan(41_000)
  })

  it('carries the heights of the file along', () => {
    const { courses } = routeCourses([line([0, 0, 400, 0, 400, 400], [100, 200, 300])], 0, 0, 5000, 4)
    const [c] = courses
    expect(c.heights![0]).toBe(100)
    expect(c.heights!.at(-1)).toBe(300)
    c.heights!.forEach((h, i) => expect(Math.abs(h - 100 - (c.x[i] + c.y[i]) / 4)).toBeLessThan(0.01))
  })
})

describe('splitCourse', () => {
  it('makes parts that share their ends', () => {
    const [course] = routeCourses([line([0, 0, 3000, 0], [0, 300])], 0, 0, 5000, 4).courses
    const long = { ...course, n: 2501, x: Float64Array.from({ length: 2501 }, (_, i) => i), y: new Float64Array(2501), bridge: new Uint8Array(2501), heights: undefined }
    const parts = splitCourse(long)
    expect(parts).toHaveLength(3)
    parts.slice(1).forEach((p, k) => expect(p.x[0]).toBe(parts[k].x.at(-1)))
    expect(parts.at(-1)!.x.at(-1)).toBe(2500)
    expect(parts.every((p) => p.n === p.x.length && p.n <= MAX_COURSE)).toBe(true)
  })
})

describe('fillGround', () => {
  it('goes from the ground read to the heights of the file without a jump', () => {
    const n = 301
    const ground = new Float64Array(n).fill(NaN).fill(90, 0, 100)
    fillGround(ground, new Float64Array(n).fill(120), 4)
    expect(ground[99]).toBe(90)
    for (let i = 1; i < n; i++) expect(Math.abs(ground[i] - ground[i - 1])).toBeLessThan(1)
    expect(ground[n - 1]).toBe(120)
  })

  it('bridges a short gap between two stretches of ground, and takes the file where nothing was read', () => {
    const ground = Float64Array.from([10, NaN, NaN, NaN, 10])
    fillGround(ground, new Float64Array(5).fill(50), 4)
    ground.forEach((g) => expect(Math.abs(g - 10)).toBeLessThan(2))
    const none = new Float64Array(3).fill(NaN)
    fillGround(none, Float64Array.from([1, 2, 3]), 4)
    expect([...none]).toEqual([1, 2, 3])
  })
})

describe('drawing routes', () => {
  it('marks each course with its route’s color', () => {
    const plan = routePlan({ points: [8, 46, 8.001, 46], elevations: [1000, 1010] }, (x, y) => ({ x: (x - 8) * 76_000, y: (y - 46) * 111_000 }), [1050, 1060])
    const { courses } = routeCourses([plan], 0, 0, 1000, 4)
    const { vertices } = ribbon(courses, courses.map((c) => c.heights!), 6371000, undefined, () => 5)
    expect(vertices[RIBBON_STRIDE - 1]).toBe(5)
    expect(vertices[2]).toBeCloseTo(1050, 1)
  })

  it('looks points up in a bounded grid however far the lines go', () => {
    const { courses } = routeCourses([line([0, 0, 900_000, 900_000])], 0, 0, 2e6, 4)
    const heights = new PathHeights(courses)
    const s = 500
    heights.readMesh([-s, -s, 7, s, -s, 7, s, s, 7, -s, s, 7], [0, 1, 2, 0, 2, 3], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 6371000, 1)
    expect(heights.surface[0][1]).toBeCloseTo(7, 0)
    expect((heights as unknown as { start: Uint32Array }).start.length).toBeLessThan(1.1e6)
  })
})
