// Which parts of the landscape a ridge hides from the camera (pure, no Cesium), worked out from
// nothing but boxes that hold the ground: the bounding boxes of the 3D tiles.
//
// The ground can't be lower than the bottom of the box it lies in, whatever its shape. So around
// the camera, in rings and directions, each cell gets the lowest bottom of the boxes above it,
// and a line of sight that passes below that bottom has hit the ground. A box that is too large
// only hides less than it could.
//
// The coarsest boxes, thousands of kilometers wide, reach over their neighbors' ground and far
// below it. So where a tile covers a place, the boxes of much larger ones don't count: that
// ground is the small tile's. Only the small tile's own overhang can be off, by a few meters.

/** Center (3), then per axis its unit vector and half size (4 × 3), in any frame with meters. */
export type BoxLike = ArrayLike<number>

/** Directions around the camera, 1° apart. Twice as many, and narrower rings, found hardly more. */
const DIRECTIONS = 360
/** Rings grow by this factor from the first one's radius, out to farther than mountains can be seen. */
const RING_GROWTH = 1.04
const FIRST_RING = 10
const LOG_GROWTH = Math.log(RING_GROWTH)
const RINGS = Math.ceil(Math.log(250_000 / FIRST_RING) / LOG_GROWTH)
/** Beyond this there is no ring. */
export const SIGHT_REACH = FIRST_RING * RING_GROWTH ** RINGS

const STEP = (2 * Math.PI) / DIRECTIONS
const SIN = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.sin((i + 0.5) * STEP))
const COS = Float64Array.from({ length: DIRECTIONS }, (_, i) => Math.cos((i + 0.5) * STEP))
/** Distance at which ring k begins. */
const INNER = Float64Array.from({ length: RINGS + 1 }, (_, k) => (k === 0 ? 0 : FIRST_RING * RING_GROWTH ** k))
const ringAt = (distance: number): number =>
  distance < FIRST_RING ? 0 : Math.min(RINGS - 1, Math.floor(Math.log(distance / FIRST_RING) / LOG_GROWTH))

/** No box covers the cell: there may be nothing to hide behind. */
const UNCOVERED = 1e9
/** Sizes are told apart by powers of two; a box this many of them larger than another is much larger. */
const MUCH_LARGER = 3
const SIZES = 32
const NOTHING = -1e9

/** Seen from above: a rectangle around the box (center, direction, half sizes), and its lowest and highest point. */
const plan = { x: 0, y: 0, ax: 1, ay: 0, a: 0, b: 0, low: 0, high: 0, near: 0, far: 0, from: 0, to: 0 }

export class HiddenTerrain {
  /** Steepest line of sight (rise per meter) that has hit the ground by the end of each ring, by direction. */
  private readonly blocked = new Float32Array(DIRECTIONS * RINGS).fill(NOTHING)
  private readonly lowest = new Float32Array(DIRECTIONS * RINGS)
  /** Size of the smallest box over each cell. */
  private readonly smallest = new Uint8Array(DIRECTIONS * RINGS)
  private readonly boxes: BoxLike[][] = Array.from({ length: SIZES }, () => [])
  private readonly eye = [0, 0, 0]
  private readonly east = [1, 0, 0]
  private readonly north = [0, 1, 0]
  private readonly up = [0, 0, 1]
  private slack = 0

  /**
   * Starts over for a camera at `eye`, with `up` pointing away from the ground. What is found
   * holds for every camera within `slack` meters of it.
   */
  begin(eye: readonly [number, number, number], up: readonly [number, number, number], slack: number): void {
    this.slack = slack
    for (let i = 0; i < 3; i++) {
      this.eye[i] = eye[i]
      this.up[i] = up[i]
    }
    // Any direction across will do for "east".
    const [x, y, z] = up
    const east = Math.hypot(x, y) > 1e-6 ? [-y, x, 0] : [1, 0, 0]
    const size = Math.hypot(east[0], east[1])
    for (let i = 0; i < 3; i++) this.east[i] = east[i] / size
    this.north[0] = y * this.east[2] - z * this.east[1]
    this.north[1] = z * this.east[0] - x * this.east[2]
    this.north[2] = x * this.east[1] - y * this.east[0]
    this.lowest.fill(UNCOVERED)
    this.smallest.fill(SIZES)
    for (const of of this.boxes) of.length = 0
  }

  /** Adds a box with ground in it. All of them together have to hold all of the ground around the camera. */
  add(box: BoxLike): void {
    this.boxes[Math.min(SIZES - 1, 32 - Math.clz32(Math.max(box[6], box[10], box[14])))].push(box)
  }

  /** Lowers the cells under a box to its bottom. */
  private cover(box: BoxLike, size: number): void {
    this.outline(box)
    const { low, near, far, x, y, ax, ay } = plan
    if (near >= SIGHT_REACH) return
    // A direction stands for all those up to half a step beside it.
    const wider = Math.min(far, SIGHT_REACH) * STEP * 0.5
    const a = plan.a + wider
    const b = plan.b + wider
    const ca = x * ax + y * ay
    const cb = y * ax - x * ay
    const { lowest, smallest } = this
    for (let i = plan.from - 1; i <= plan.to + 1; i++) {
      const j = ((i % DIRECTIONS) + DIRECTIONS) % DIRECTIONS
      // Where the ray in this direction enters and leaves the rectangle.
      const da = SIN[j] * ax + COS[j] * ay
      const db = COS[j] * ax - SIN[j] * ay
      let enter = 0
      let leave = SIGHT_REACH
      if (Math.abs(da) > 1e-9) {
        const p = (ca - a) / da
        const q = (ca + a) / da
        enter = Math.max(enter, Math.min(p, q))
        leave = Math.min(leave, Math.max(p, q))
      } else if (Math.abs(ca) > a) continue
      if (Math.abs(db) > 1e-9) {
        const p = (cb - b) / db
        const q = (cb + b) / db
        enter = Math.max(enter, Math.min(p, q))
        leave = Math.min(leave, Math.max(p, q))
      } else if (Math.abs(cb) > b) continue
      if (leave < enter) continue
      const row = j * RINGS
      const last = row + ringAt(leave)
      for (let k = row + ringAt(enter); k <= last; k++) {
        if (size >= smallest[k] + MUCH_LARGER) continue
        if (low < lowest[k]) lowest[k] = low
        if (size < smallest[k]) smallest[k] = size
      }
      if (i - plan.from + 1 >= DIRECTIONS) break
    }
  }

  /** Works out the lines of sight once all boxes are in. */
  finish(): void {
    const { lowest, blocked } = this
    // From small to large: the small ones decide where the large ones count.
    this.boxes.forEach((boxes, size) => {
      for (const box of boxes) this.cover(box, size)
    })
    for (let j = 0; j < DIRECTIONS; j++) {
      const row = j * RINGS
      // With the ground above the camera (inside a hill, or wrong data) nothing can be said.
      const below = lowest[row] <= 0
      let steepest = NOTHING
      for (let k = 0; k < RINGS; k++) {
        const low = lowest[row + k]
        // The boxes may cover only the near or the far part of the ring.
        if (below && k > 0 && low !== UNCOVERED) steepest = Math.max(steepest, low > 0 ? low / INNER[k + 1] : low / INNER[k])
        blocked[row + k] = steepest
      }
    }
  }

  /** Whether the ground hides all of the box. */
  hides(box: BoxLike): boolean {
    this.outline(box)
    const { near, far, high, from, to } = plan
    const ring = ringAt(near) - 1
    if (ring < 1) return false
    const steepest = high > 0 ? high / near : high / far
    for (let i = from; i <= to; i++) {
      if (this.blocked[(((i % DIRECTIONS) + DIRECTIONS) % DIRECTIONS) * RINGS + ring] <= steepest) return false
    }
    return true
  }

  /** Whether the ground hides a point. True for every point of a box that `hides` is true for. */
  hidesPoint(x: number, y: number, z: number): boolean {
    return this.hides([x, y, z, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
  }

  /** Writes the box as seen from above, grown by the slack, into `plan`. */
  private outline(box: BoxLike): void {
    const { eye, east, north, up, slack } = this
    const dx = box[0] - eye[0]
    const dy = box[1] - eye[1]
    const dz = box[2] - eye[2]
    const x = dx * east[0] + dy * east[1] + dz * east[2]
    const y = dx * north[0] + dy * north[1] + dz * north[2]
    const z = dx * up[0] + dy * up[1] + dz * up[2]
    // Along the axis that reaches farthest sideways, and across it.
    let ax = 1
    let ay = 0
    let longest = 0
    for (let k = 3; k < 15; k += 4) {
      const e = (box[k] * east[0] + box[k + 1] * east[1] + box[k + 2] * east[2]) * box[k + 3]
      const n = (box[k] * north[0] + box[k + 1] * north[1] + box[k + 2] * north[2]) * box[k + 3]
      const size = Math.sqrt(e * e + n * n)
      if (size > longest) {
        longest = size
        ax = e / size
        ay = n / size
      }
    }
    let a = slack
    let b = slack
    let c = slack
    for (let k = 3; k < 15; k += 4) {
      const half = box[k + 3]
      const e = (box[k] * east[0] + box[k + 1] * east[1] + box[k + 2] * east[2]) * half
      const n = (box[k] * north[0] + box[k + 1] * north[1] + box[k + 2] * north[2]) * half
      a += Math.abs(e * ax + n * ay)
      b += Math.abs(n * ax - e * ay)
      c += Math.abs(box[k] * up[0] + box[k + 1] * up[1] + box[k + 2] * up[2]) * half
    }
    const ca = Math.abs(x * ax + y * ay)
    const cb = Math.abs(y * ax - x * ay)
    plan.x = x
    plan.y = y
    plan.ax = ax
    plan.ay = ay
    plan.a = a
    plan.b = b
    plan.low = z - c
    plan.high = z + c
    const na = Math.max(0, ca - a)
    const nb = Math.max(0, cb - b)
    plan.near = Math.sqrt(na * na + nb * nb)
    plan.far = Math.sqrt((ca + a) * (ca + a) + (cb + b) * (cb + b))
    if (plan.near === 0) {
      plan.from = 0
      plan.to = DIRECTIONS - 1
      return
    }
    const middle = Math.atan2(x, y)
    let left = 0
    let right = 0
    for (let i = 0; i < 4; i++) {
      const p = i & 1 ? a : -a
      const q = i & 2 ? b : -b
      let turn = Math.atan2(x + p * ax - q * ay, y + p * ay + q * ax) - middle
      if (turn > Math.PI) turn -= 2 * Math.PI
      else if (turn < -Math.PI) turn += 2 * Math.PI
      left = Math.min(left, turn)
      right = Math.max(right, turn)
    }
    plan.from = Math.floor((middle + left) / STEP)
    plan.to = Math.floor((middle + right) / STEP)
  }
}
