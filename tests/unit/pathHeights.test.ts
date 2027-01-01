import { describe, expect, it } from 'vitest'
import { PathHeights } from '@renderer/lib/pathHeights'
import type { PathCourse } from '@renderer/lib/paths'

const R = 6371000
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const course = (points: Array<[number, number]>): PathCourse => ({
  kind: 'path',
  n: points.length,
  x: Float64Array.from(points, (p) => p[0]),
  y: Float64Array.from(points, (p) => p[1]),
  bridge: new Uint8Array(points.length)
})

/** A grid of triangles over ±half meters, at the heights of `h` above the curved earth. */
function mesh(half: number, n: number, h: (x: number, y: number) => number): { positions: number[]; indices: number[] } {
  const positions: number[] = []
  const indices: number[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = -half + (2 * half * i) / n
      const y = -half + (2 * half * j) / n
      const height = h(x, y)
      const px = x * (1 + height / R)
      const py = y * (1 + height / R)
      positions.push(px, py, height - (px * px + py * py) / (2 * R))
      if (i === n || j === n) continue
      const a = j * (n + 1) + i
      indices.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1)
    }
  }
  return { positions, indices }
}

describe('PathHeights', () => {
  it('reads a sloping mesh at every point on it, far from the origin too', () => {
    const points = Array.from({ length: 200 }, (_, i): [number, number] => [-2900 + i * 29, 2800 - i * 27.3])
    const heights = new PathHeights([course(points.slice(0, 90)), course(points.slice(90))])
    const plane = (x: number, y: number): number => 1800 + 0.3 * x - 0.2 * y
    const { positions, indices } = mesh(3000, 20, plane)
    heights.readMesh(positions, indices, IDENTITY, R, 5)
    const read = [...heights.surface[0], ...heights.surface[1]]
    points.forEach(([x, y], i) => expect(Math.abs(read[i] - plane(x, y))).toBeLessThan(0.05))
    expect([...heights.changed].sort()).toEqual([0, 1])
  })

  it('leaves points beside the mesh without a height', () => {
    const heights = new PathHeights([course([[0, 0], [150, 0]]), course([[500, 500], [504, 500]])])
    const { positions, indices } = mesh(100, 2, () => 10)
    heights.readMesh(positions, indices, IDENTITY, R, 5)
    expect(heights.surface[0][0]).toBeCloseTo(10)
    expect(heights.surface[0][1]).toBeNaN()
    expect([...heights.changed]).toEqual([0])
  })

  it('moves the mesh into the frame', () => {
    const heights = new PathHeights([course([[1000, 50], [1004, 50]])])
    const { positions, indices } = mesh(100, 2, () => 0)
    // A quarter turn about the vertical, then 1000 m east and 300 m up.
    heights.readMesh(positions, indices, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1000, 0, 300, 1], R, 5)
    expect(heights.surface[0][0]).toBeCloseTo(300, 0)
  })

  it('takes the finest mesh, in whatever order they come', () => {
    const coarse = mesh(100, 1, () => 50)
    const fine = mesh(100, 8, () => 42)
    for (const order of [[coarse, fine], [fine, coarse]]) {
      const heights = new PathHeights([course([[3, 5], [7, 5]])])
      for (const m of order) heights.readMesh(m.positions, m.indices, IDENTITY, R, m === fine ? 2 : 40)
      expect(heights.surface[0][0]).toBeCloseTo(42)
      expect(heights.errorAt(0, 0)).toBe(2)
    }
  })

  it('takes the top where a mesh has surfaces above each other', () => {
    const roof = mesh(20, 1, () => 30)
    const floor = mesh(20, 1, () => 20)
    const heights = new PathHeights([course([[1, 2], [5, 2]])])
    for (const m of [floor, roof, floor]) heights.readMesh(m.positions, m.indices, IDENTITY, R, 1)
    expect(heights.surface[0][0]).toBeCloseTo(30)
  })

  it('has nothing to read without lines', () => {
    const heights = new PathHeights([])
    expect(heights.reaches(0, 0, 1e6)).toBe(false)
    const { positions, indices } = mesh(100, 2, () => 0)
    expect(() => heights.readMesh(positions, indices, IDENTITY, R, 1)).not.toThrow()
  })
})
