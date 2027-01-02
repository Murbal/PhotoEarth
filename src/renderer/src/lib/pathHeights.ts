// Surface heights at the points of the paths, read from the triangles of the loaded 3D tiles
// (pure, no Cesium). engine/paths/PathLayer.ts feeds it each tile once. A ray cast per point, as
// Cesium offers, goes through all triangles of a tile every time: hundreds of times the work.
import type { PathCourse } from './paths'

/** Points are looked up in squares of at least this size (meters): larger ones where the lines go far. */
const MIN_BIN = 32
const MAX_BINS = 1e6

export class PathHeights {
  /** Per course, the surface height at each of its points; NaN where none is known. */
  readonly surface: Float64Array[]
  /** Courses whose heights changed since this was last cleared. */
  readonly changed = new Set<number>()
  /** How coarse the source of each height was (Infinity: there is none): finer ones replace it. */
  readonly errors: Float64Array[]
  private readonly minX: number = Infinity
  private readonly minY: number = Infinity
  private readonly bin: number = MIN_BIN
  private readonly columns: number = 0
  private readonly rows: number = 0
  /** The points of bin b are at start[b] to start[b + 1]: their course, and their place in it. */
  private readonly start: Uint32Array
  private readonly courseAt: Uint32Array
  private readonly pointAt: Uint32Array
  private local = new Float64Array(0)

  constructor(private readonly courses: readonly PathCourse[]) {
    this.surface = courses.map((c) => new Float64Array(c.n).fill(NaN))
    this.errors = courses.map((c) => new Float64Array(c.n).fill(Infinity))
    let maxX = -Infinity
    let maxY = -Infinity
    let total = 0
    for (const c of courses) {
      total += c.n
      for (let i = 0; i < c.n; i++) {
        this.minX = Math.min(this.minX, c.x[i])
        this.minY = Math.min(this.minY, c.y[i])
        maxX = Math.max(maxX, c.x[i])
        maxY = Math.max(maxY, c.y[i])
      }
    }
    if (total > 0) {
      const width = maxX - this.minX
      const height = maxY - this.minY
      this.bin = Math.max(MIN_BIN, Math.sqrt((width * height) / MAX_BINS))
      this.columns = Math.floor(width / this.bin) + 1
      this.rows = Math.floor(height / this.bin) + 1
    }
    this.start = new Uint32Array(this.columns * this.rows + 1)
    this.courseAt = new Uint32Array(total)
    this.pointAt = new Uint32Array(total)
    const binOf = (c: PathCourse, i: number): number =>
      Math.floor((c.y[i] - this.minY) / this.bin) * this.columns + Math.floor((c.x[i] - this.minX) / this.bin)
    for (const c of courses) for (let i = 0; i < c.n; i++) this.start[binOf(c, i) + 1]++
    for (let b = 1; b < this.start.length; b++) this.start[b] += this.start[b - 1]
    const next = this.start.slice()
    courses.forEach((c, k) => {
      for (let i = 0; i < c.n; i++) {
        const at = next[binOf(c, i)]++
        this.courseAt[at] = k
        this.pointAt[at] = i
      }
    })
  }

  /** Whether there can be points within `radius` (meters) of a place. */
  reaches(x: number, y: number, radius: number): boolean {
    return (
      x + radius >= this.minX && y + radius >= this.minY && x - radius <= this.minX + this.columns * this.bin && y - radius <= this.minY + this.rows * this.bin
    )
  }

  /** How coarse the source of this point's height was (Infinity: there is none). */
  errorAt(course: number, point: number): number {
    return this.errors[course][point]
  }

  set(course: number, point: number, height: number, error: number): void {
    this.surface[course][point] = height
    this.errors[course][point] = error
    this.changed.add(course)
  }

  /**
   * Takes the heights of the points on a mesh, its highest where it has several. `toLocal` is the
   * column-major matrix from its positions to the frame of the courses, whose plane touches the
   * earth (of this radius) at the origin. Heights from a finer mesh stay.
   */
  readMesh(positions: ArrayLike<number>, indices: ArrayLike<number>, toLocal: ArrayLike<number>, radius: number, error: number): void {
    const { courses, surface, errors, minX, minY, bin, columns, rows, start } = this
    const m = toLocal
    if (this.local.length < positions.length) this.local = new Float64Array(positions.length)
    const v = this.local
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const px = positions[i]
      const py = positions[i + 1]
      const pz = positions[i + 2]
      const x = m[0] * px + m[4] * py + m[8] * pz + m[12]
      const y = m[1] * px + m[5] * py + m[9] * pz + m[13]
      const h = m[2] * px + m[6] * py + m[10] * pz + m[14] + (x * x + y * y) / (2 * radius)
      // Straight down to the ground: toward the earth's center.
      const up = 1 + h / radius
      v[i] = x / up
      v[i + 1] = y / up
      v[i + 2] = h
    }
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const a = 3 * indices[t]
      const b = 3 * indices[t + 1]
      const c = 3 * indices[t + 2]
      const ax = v[a]
      const ay = v[a + 1]
      const bx = v[b] - ax
      const by = v[b + 1] - ay
      const cx = v[c] - ax
      const cy = v[c + 1] - ay
      const area = bx * cy - by * cx
      // Upright, or not a triangle.
      if (!(Math.abs(area) > 1e-9)) continue
      const i0 = Math.max(0, Math.floor((ax + Math.min(0, bx, cx) - minX) / bin))
      const i1 = Math.min(columns - 1, Math.floor((ax + Math.max(0, bx, cx) - minX) / bin))
      const j0 = Math.max(0, Math.floor((ay + Math.min(0, by, cy) - minY) / bin))
      const j1 = Math.min(rows - 1, Math.floor((ay + Math.max(0, by, cy) - minY) / bin))
      for (let j = j0; j <= j1; j++) {
        const end = start[j * columns + i1 + 1]
        for (let at = start[j * columns + i0]; at < end; at++) {
          const k = this.courseAt[at]
          const i = this.pointAt[at]
          const known = errors[k][i]
          if (known < error) continue
          const x = courses[k].x[i] - ax
          const y = courses[k].y[i] - ay
          const s = (x * cy - y * cx) / area
          const u = (bx * y - by * x) / area
          // A hair wider than the triangle, or points right on an edge fall between two.
          if (s < -1e-6 || u < -1e-6 || s + u > 1 + 1e-6) continue
          const height = v[a + 2] + s * (v[b + 2] - v[a + 2]) + u * (v[c + 2] - v[a + 2])
          if (known === error && !(height > surface[k][i])) continue
          this.set(k, i, height, error)
        }
      }
    }
  }
}
