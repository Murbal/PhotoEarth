import { PbfWriter } from 'pbf'
import { describe, expect, it } from 'vitest'
import {
  courseOf,
  COURSE_STEP,
  groundAlong,
  joinLines,
  levelGround,
  meetHeights,
  meetings,
  nearestLines,
  pathFocus,
  pathLevelAt,
  PATH_LEVELS,
  pathsHeight,
  ribbon,
  RIBBON_STRIDE,
  type PathCourse,
  type PlanLine
} from '@renderer/lib/paths'
import { clipLine, parsePathTile } from '../../src/host/pathTiles'

const plan = (points: number[], kind: PlanLine['kind'] = 'path'): PlanLine => ({ kind, points, bridge: points.filter((_, i) => i % 2 === 0).map(() => false) })
const none = (n: number) => new Uint8Array(n)

describe('pathLevelAt', () => {
  it('reaches farther from higher up', () => {
    expect([2, 2400, 4000, 8200, 20_000].map((agl) => pathLevelAt(agl, null))).toEqual([0, 0, 1, 2, 2])
    for (let k = 1; k < PATH_LEVELS.length; k++) expect(PATH_LEVELS[k].reach).toBeGreaterThan(PATH_LEVELS[k - 1].reach)
  })
  it('changes up at once, but down only well below the border', () => {
    expect(pathLevelAt(2600, 0)).toBe(1)
    expect(pathLevelAt(2400, 1)).toBe(1)
    expect(pathLevelAt(2000, 1)).toBe(0)
    expect(pathLevelAt(4900, 2)).toBe(2)
    expect(pathLevelAt(300, 2)).toBe(0)
  })
})

describe('pathsHeight', () => {
  it('falls back to the height over the view center, then over the sea', () => {
    expect(pathsHeight({ heightAgl: 0, height: 950, heightMsl: 900 }, { height: 100 })).toBe(0)
    expect(pathsHeight({ heightAgl: null, height: 2500, heightMsl: 2466 }, { height: 600 })).toBe(1900)
    expect(pathsHeight({ heightAgl: null, height: 2500, heightMsl: 2466 }, { height: 2900 })).toBe(0)
    expect(pathsHeight({ heightAgl: null, height: 2e7, heightMsl: 2e7 }, null)).toBe(2e7)
    expect(pathsHeight(null, null)).toBeNull()
  })
})

describe('pathFocus', () => {
  const rad = Math.PI / 180
  it('is where the camera looks from high up, and the camera itself near the ground', () => {
    expect(pathFocus(8200, -70.5 * rad, 9000)).toBeCloseTo(8200 / Math.tan(70.5 * rad), 6)
    expect(pathFocus(8200, -90 * rad, 9000)).toBeCloseTo(0, 6)
    expect(pathFocus(400, -20 * rad, 3000)).toBe(0)
  })
  it('stays near enough for the paths below the camera, toward the horizon and above it too', () => {
    for (const pitch of [-5, 0, 30]) expect(pathFocus(4000, pitch * rad, 6000)).toBe(3600)
  })
})

describe('nearestLines', () => {
  it('measures to the line, not just to its points, and leaves out what is too far', () => {
    const passing = plan([-5000, 100, 5000, 100])
    expect(nearestLines([plan([0, 900, 0, 950]), passing], 0, 0, 500, 4, 1e6)).toEqual({ lines: [passing], reach: 500 })
  })
  it('takes the nearest when there are too many, and tells how far they go', () => {
    const lines = [300, 100, 200].map((y) => plan([0, y, 40, y]))
    expect(nearestLines(lines, 0, 0, 1000, 4, 25)).toEqual({ lines: [lines[1], lines[2]], reach: 300 })
    // Coarser points: all of them fit.
    expect(nearestLines(lines, 0, 0, 1000, 20, 25).lines).toHaveLength(3)
  })
})

describe('joinLines', () => {
  it('joins pieces whichever way they run', () => {
    const joined = joinLines([plan([10, 0, 20, 0]), plan([10.4, 0, 0, 0]), plan([20, 0.3, 30, 5])])
    expect(joined).toHaveLength(1)
    const xs = joined[0].points.filter((_, i) => i % 2 === 0)
    expect(xs[0] < xs[xs.length - 1] ? xs : xs.reverse()).toHaveLength(4)
    expect(joined[0].bridge).toHaveLength(4)
  })

  it('leaves junctions, other kinds and rings alone', () => {
    expect(joinLines([plan([0, 0, 10, 0]), plan([10, 0, 20, 0]), plan([10, 0, 10, 9])])).toHaveLength(3)
    expect(joinLines([plan([0, 0, 10, 0]), plan([10, 0, 20, 0], 'track')])).toHaveLength(2)
    const ring = joinLines([plan([0, 0, 10, 0, 10, 10]), plan([10, 10, 0, 10, 0, 0])])
    expect(ring).toHaveLength(1)
    expect(ring[0].points).toHaveLength(10)
  })
})

describe('courseOf', () => {
  it('spaces points evenly, keeps the ends and rounds corners without leaving the path', () => {
    const c = courseOf(plan([0, 0, 40, 0, 40, 40]))!
    expect([c.x[0], c.y[0], c.x[c.n - 1], c.y[c.n - 1]]).toEqual([0, 0, 40, 40])
    let sharpest = 0
    for (let i = 1; i < c.n; i++) {
      const step = Math.hypot(c.x[i] - c.x[i - 1], c.y[i] - c.y[i - 1])
      expect(step).toBeGreaterThan(COURSE_STEP * 0.8)
      expect(step).toBeLessThan(COURSE_STEP * 1.2)
      expect(Math.min(Math.abs(c.y[i]), Math.abs(c.x[i] - 40))).toBeLessThan(2)
      if (i > 1) {
        const turn = Math.atan2(c.y[i] - c.y[i - 1], c.x[i] - c.x[i - 1]) - Math.atan2(c.y[i - 1] - c.y[i - 2], c.x[i - 1] - c.x[i - 2])
        sharpest = Math.max(sharpest, Math.abs(turn))
      }
    }
    expect(sharpest).toBeLessThan(Math.PI / 3)
  })
  it('has nothing for a line without length', () => expect(courseOf(plan([3, 3, 3, 3]))).toBeNull())
})

const flatCourse = (x0: number, y0: number, dx: number, dy: number, n: number): PathCourse => ({
  kind: 'path',
  n,
  x: Float64Array.from({ length: n }, (_, i) => x0 + i * dx),
  y: Float64Array.from({ length: n }, (_, i) => y0 + i * dy),
  bridge: none(n)
})

/** The ground below a single line, all steps taken. */
const groundBelow = (surface: Float64Array, step = COURSE_STEP): Float64Array => {
  const ground = [groundAlong(surface, none(surface.length), step)]
  levelGround([flatCourse(0, 0, step, 0, surface.length)], ground, step)
  return ground[0]
}

describe('groundAlong', () => {
  const slope = Float64Array.from({ length: 80 }, (_, i) => 300 + i * 1.2)

  it('keeps open ground as it is', () => {
    groundAlong(slope, none(80)).forEach((g, i) => expect(g).toBeCloseTo(slope[i], 6))
  })
  it('takes modeled trees off a slope', () => {
    const wooded = slope.map((h, i) => h + (i % 9 > 2 ? 8 + (i % 4) * 3 : 0))
    groundBelow(wooded).forEach((g, i) => i > 8 && i < 71 && expect(Math.abs(g - slope[i])).toBeLessThan(3))
  })
  it('does the same with points farther apart', () => {
    const coarse = Float64Array.from({ length: 40 }, (_, i) => 300 + i * 6)
    groundBelow(coarse, 20).forEach((g, i) => expect(g).toBeCloseTo(coarse[i], 6))
    const roof = groundBelow(coarse.map((h, i) => (i === 20 ? h + 15 : h)), 20)
    expect(Math.abs(roof[20] - coarse[20])).toBeLessThan(4)
  })
  it('keeps bridges up', () => {
    const river = Float64Array.from({ length: 40 }, () => 100)
    const bridge = none(40)
    for (let i = 15; i < 22; i++) [river[i], bridge[i]] = [106, 1]
    expect(groundAlong(river, bridge)[18]).toBeGreaterThan(104)
  })
  it('fills short gaps between readings, not long ones', () => {
    const sparse = slope.map((h, i) => (i % 6 === 0 && (i < 30 || i > 50) ? h : NaN))
    const g = groundAlong(sparse, none(80))
    expect(g[9]).toBeCloseTo(slope[9], 6)
    expect(g[40]).toBeNaN()
  })
})

const steepest = (ground: Float64Array[], step = COURSE_STEP): number =>
  Math.max(...ground.flatMap((g) => [...g].slice(1).map((h, i) => Math.abs(h - g[i]) / step)))

describe('levelGround', () => {
  it('keeps slopes as they are', () => {
    const slope = Float64Array.from({ length: 80 }, (_, i) => 300 + i * 1.2)
    const ground = [slope.slice()]
    levelGround([flatCourse(0, 0, 4, 0, 80)], ground)
    ground[0].forEach((g, i) => expect(g).toBeCloseTo(slope[i], 6))
  })
  it('keeps a line on its slope where the top of a cliff was read beside it', () => {
    for (const step of [4, 20]) {
      const slope = Float64Array.from({ length: 80 }, (_, i) => 300 + i * 0.3 * step)
      // Across the middle, and up to the end.
      for (const to of [60, 80]) {
        const ground = [slope.map((h, i) => (i > 40 && i < to ? h + 50 * step : h))]
        levelGround([flatCourse(0, 0, step, 0, 80)], ground, step)
        ground[0].forEach((g, i) => expect(Math.abs(g - slope[i])).toBeLessThan(0.6 * step))
      }
    }
  })
  it('brings a short line read off a cliff down to the one it leaves, and those leading on from it', () => {
    const courses = [flatCourse(0, 0, 4, 0, 60), flatCourse(100, 0, 0, 4, 10), flatCourse(100, 36, 4, 0, 8)]
    const ground = [300, 460, 455].map((h, k) => new Float64Array(courses[k].n).fill(h))
    levelGround(courses, ground)
    meetHeights(courses, ground)
    for (const g of ground) for (const h of g) expect(h).toBeCloseTo(300, 6)
  })
  it('follows a slope too steep for a path, but for a limit on it', () => {
    const steep = Float64Array.from({ length: 100 }, (_, i) => 300 + i * 3.8)
    const ground = [steep.slice()]
    levelGround([flatCourse(0, 0, 4, 0, 100)], ground)
    expect(ground[0][99]).toBeGreaterThan(300 + 99 * 3.1)
  })
  it('leaves a bridge up above a path that ends below it', () => {
    const bridge = flatCourse(0, 0, 4, 0, 60)
    bridge.bridge.fill(1)
    const courses = [bridge, flatCourse(120, 0, 0, 4, 30)]
    const ground = [new Float64Array(60).fill(400), new Float64Array(30).fill(300)]
    levelGround(courses, ground)
    expect(ground[0].every((h) => h === 400)).toBe(true)
  })
  it('keeps heights from coarse tiles out of view away from the others', () => {
    // One line leads out of view, where only a tile of the whole earth is loaded; another meets it there.
    const courses = [flatCourse(0, 0, 4, 0, 60), flatCourse(160, 0, 0, 4, 30), flatCourse(80, 0, 0, 4, 30)]
    const errors = [new Float64Array(60).fill(5).fill(3e5, 30), new Float64Array(30).fill(5), new Float64Array(30).fill(10)]
    for (const junk of [-5.8e6, 5000]) {
      const surface = courses.map((c, k) => Float64Array.from({ length: c.n }, (_, i) => (errors[k][i] > 1000 ? junk : 300)))
      const ground = surface.map((h, k) => groundAlong(h, courses[k].bridge, COURSE_STEP, errors[k]))
      const met = meetings(courses)
      levelGround(courses, ground, COURSE_STEP, met, errors)
      meetHeights(courses, ground, COURSE_STEP, met)
      expect(steepest(ground)).toBeLessThan(0.9)
      // Next to them a few points are smoothed with them.
      for (const h of ground[0].slice(0, 25)) expect(h).toBeCloseTo(300, 6)
      for (const h of ground[2]) expect(h).toBeCloseTo(300, 6)
      // It is led to the other one, which is at most a step's climb off there, and smoothed.
      for (const h of ground[1]) expect(Math.abs(h - 300)).toBeLessThan(12)
    }
  })
  it('leaves unread parts unread', () => {
    const ground = [new Float64Array(40).fill(300).fill(NaN, 10, 20).fill(420, 30)]
    levelGround([flatCourse(0, 0, 4, 0, 40)], ground)
    expect([...ground[0]].map(Number.isNaN)).toEqual(Array.from({ length: 40 }, (_, i) => i >= 10 && i < 20))
    expect(ground[0][39]).toBeCloseTo(300, 6)
  })
})

describe('meetings', () => {
  it('finds ends at other lines and the ends of a ring, not the neighbors of an end', () => {
    const through = flatCourse(0, 0, 4, 0, 40)
    const ring = courseOf(plan([0, 200, 80, 200, 80, 280, 0, 280, 0, 200]))!
    const met = meetings([through, flatCourse(80, 0, 0, 4, 30), ring])
    expect(met).toEqual([
      { course: 1, end: 0, other: 0, at: 20, passing: true, below: false },
      { course: 2, end: 0, other: 2, at: ring.n - 1, passing: false, below: false },
      { course: 2, end: ring.n - 1, other: 2, at: 0, passing: false, below: false }
    ])
    expect(meetings([flatCourse(0, 0, 1, 0, 2)])).toEqual([])
  })
})

describe('meetHeights', () => {
  it('leads a side path to the one it ends at', () => {
    const courses = [flatCourse(0, 0, 4, 0, 40), flatCourse(80, 0, 0, 4, 30)]
    const ground = [new Float64Array(40).fill(100), new Float64Array(30).fill(106)]
    meetHeights(courses, ground)
    expect(ground[0].every((h) => h === 100)).toBe(true)
    expect(ground[1][0]).toBe(100)
    expect(ground[1][6]).toBeGreaterThan(102)
    expect(ground[1][29]).toBe(106)
  })
  it('brings ends that meet to one height', () => {
    const courses = [flatCourse(0, 0, 4, 0, 30), flatCourse(116, 0, 4, 0, 30), flatCourse(116, 0, 0, 4, 30)]
    const ground = [101, 104, 99].map((h) => new Float64Array(30).fill(h))
    meetHeights(courses, ground)
    expect([ground[0][29], ground[1][0], ground[2][0]]).toEqual([99, 99, 99])
  })
  it('spreads the difference over a short line instead of bending its end', () => {
    const courses = [flatCourse(0, 0, 4, 0, 40), flatCourse(80, 0, 0, 4, 4)]
    const ground = [new Float64Array(40).fill(100), new Float64Array(4).fill(106)]
    meetHeights(courses, ground)
    expect(ground[1][0]).toBe(100)
    expect(steepest(ground)).toBeLessThan(0.2)
  })
  it('follows a line that is itself led to another', () => {
    const courses = [flatCourse(0, 0, 4, 0, 40), flatCourse(80, 0, 0, 4, 30), flatCourse(80, 20, 4, 0, 30)]
    const ground = [100, 106, 106].map((h, k) => new Float64Array(courses[k].n).fill(h))
    meetHeights(courses, ground)
    expect(ground[2][0]).toBeCloseTo(ground[1][5], 1)
  })
})

describe('ribbon', () => {
  it('leaves out what has no height, and only refers to its own vertices', () => {
    const g = new Float64Array(20).fill(50)
    g.fill(NaN, 8, 12)
    const { vertices, indices } = ribbon([flatCourse(0, 0, 4, 0, 20)], [g], 6371000)
    expect(vertices.length / RIBBON_STRIDE).toBe(32)
    expect(indices).toHaveLength((7 + 7) * 6)
    expect(Math.max(...indices)).toBe(31)
    expect(vertices.every(Number.isFinite)).toBe(true)
  })
  it('curves around bends seen from close by, through the same points', () => {
    const c = courseOf(plan([0, 0, 40, 0, 40, 40]))!
    const g = new Float64Array(c.n).fill(50)
    const turns = ({ vertices: v }: { vertices: Float32Array }): number => {
      let most = 0
      const heading = (k: number) => Math.atan2(v[k * RIBBON_STRIDE + 4], v[k * RIBBON_STRIDE + 3])
      for (let k = 2; k < v.length / RIBBON_STRIDE; k += 2) most = Math.max(most, Math.abs(heading(k) - heading(k - 2)))
      return most
    }
    const fine = ribbon([c], [g], 6371000, () => true)
    expect(turns(fine)).toBeLessThan(0.6 * turns(ribbon([c], [g], 6371000)))
    expect(fine.vertices.length / RIBBON_STRIDE).toBe(2 * (4 * (c.n - 1) + 1))
    expect(fine.vertices[fine.vertices.length - RIBBON_STRIDE]).toBeCloseTo(40, 2)
  })
})

describe('clipLine', () => {
  it('cuts a line at the tile border, into pieces where it leaves and returns', () => {
    expect(clipLine([{ x: -10, y: 5 }, { x: 50, y: 5 }, { x: 150, y: 5 }, { x: 150, y: 20 }, { x: 50, y: 20 }], 100)).toEqual([
      [{ x: 0, y: 5 }, { x: 50, y: 5 }, { x: 100, y: 5 }],
      [{ x: 100, y: 20 }, { x: 50, y: 20 }]
    ])
    expect(clipLine([{ x: -5, y: -5 }, { x: -5, y: 200 }], 100)).toEqual([])
  })
})

/** Encodes two-point lines as the `transportation` layer of a vector tile. */
function encode(features: Array<Record<string, string>>): Uint8Array {
  const keys = [...new Set(features.flatMap((f) => Object.keys(f)))]
  const values = [...new Set(features.flatMap((f) => Object.values(f)))]
  const layer = new PbfWriter()
  layer.writeVarintField(15, 2)
  layer.writeStringField(1, 'transportation')
  layer.writeVarintField(5, 4096)
  for (const props of features) {
    const f = new PbfWriter()
    f.writePackedVarint(2, Object.entries(props).flatMap(([k, v]) => [keys.indexOf(k), values.indexOf(v)]))
    f.writeVarintField(3, 2)
    // Move to (0, 0), then a line to (4096, 0): the tile's top edge.
    f.writePackedVarint(4, [9, 0, 0, 10, 8192, 0])
    layer.writeBytesField(2, f.finish())
  }
  for (const k of keys) layer.writeStringField(3, k)
  for (const v of values) {
    const value = new PbfWriter()
    value.writeStringField(1, v)
    layer.writeBytesField(4, value.finish())
  }
  const tile = new PbfWriter()
  tile.writeBytesField(3, layer.finish())
  return tile.finish()
}

describe('parsePathTile', () => {
  it('keeps footpaths and tracks above ground, and nothing else', () => {
    const lines = parsePathTile(
      encode([
        { class: 'path', subclass: 'footway' },
        { class: 'track' },
        { class: 'minor' },
        { class: 'path', subclass: 'platform' },
        { class: 'path', subclass: 'path', brunnel: 'tunnel' }
      ]),
      { z: 1, x: 1, y: 1 }
    )
    expect(lines.map((l) => l.kind)).toEqual(['path', 'track'])
    expect(lines[0].points.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 0, 180, 0])
  })

  it('has nothing for a tile without ways', () => {
    expect(parsePathTile(new PbfWriter().finish(), { z: 14, x: 0, y: 0 })).toEqual([])
  })
})
