import { SIGHT_REACH, HiddenTerrain, type BoxLike } from '../lib/hiddenTerrain'

/**
 * Finds 3D tiles that a ridge hides, so that nothing finer is loaded or drawn there: low over
 * mountains and at eye level, that was a third to a half of a view's tiles. They are still drawn
 * as they are, coarse, so there is ground wherever the camera comes to look next. Used by
 * FastTiles, which sets each tile's detail, and TileRequests, which loads them last.
 *
 * The ridges come from the boxes of the tiles themselves (lib/hiddenTerrain.ts), which are known
 * as soon as a tile list has arrived: no terrain source is needed, and it can't be wrong about the
 * ground. Two places are looked at: where the camera is, and where a flight will end.
 */

/** What is read from a tile; FastTiles keeps its box. */
export interface BoxedTile {
  children: BoxedTile[]
  geometricError: number
  peBox?: BoxLike | null
  peEpoch?: number
}

/** The camera of a traversal pass. */
export interface PassView {
  /** World position. */
  px: number
  py: number
  pz: number
  /** Screen-space error of 1 m of geometric error at 1 m distance, and how much is allowed. */
  sseScale: number
  maximumError: number
}

/** Cesium3DTilePass */
const RENDER = 0
const PRELOAD_FLIGHT = 4
const DEFER_CHECK = 5

/** A new look around costs 2–4 ms: passes to let go by before the next one. */
const RESTING_PASSES = 4
const MOVING_PASSES = 10
/** In motion and for a flight's destination, boxes this much coarser do: half the time, and nearly as much found. */
const COARSER = 3
/** High above the ground hardly anything is hidden: look less often. */
const MOVING_PASSES_NOTHING_HIDDEN = 30
/** The pass for a flight's destination only runs every few frames by itself. */
const DESTINATION_PASSES = 2
/** How far a resting camera may drift before a new look around (meters). */
const RESTING_SLACK = 0.5
/** A step beyond this (meters) is a jump to another place, not motion that goes on. */
const JUMP = 300

/** What is hidden from one place. */
class Lookout {
  readonly terrain = new HiddenTerrain()
  /** Counts the looks around, over all lookouts: names the one a tile was checked against. */
  id = 0
  slack = -1
  coarse = false
  hidden = 0
  passes = 0
  boxes = -1
  epoch = -1
  error = 0
  root: BoxedTile | null = null
  readonly eye = [NaN, NaN, NaN]
  readonly last = [NaN, NaN, NaN]
}

const distance = (v: PassView, p: readonly number[]): number => Math.hypot(v.px - p[0], v.py - p[1], v.pz - p[2])

export class HiddenTiles {
  private looks = 0
  private readonly view = new Lookout()
  private readonly destination = new Lookout()
  private current: Lookout | null = null

  /** What the current pass is checked against; 0: nothing is hidden in it. */
  get look(): number {
    return this.current?.id ?? 0
  }

  /**
   * Starts a traversal pass. `epoch`: the transforms the tiles' boxes have to be from; `boxes`:
   * moves on when tiles got boxes that had none.
   */
  beginPass(pass: number, root: BoxedTile, view: PassView, epoch: number, boxes: number): void {
    const isView = pass === RENDER || pass === DEFER_CHECK
    this.current = null
    // Other passes ask for the ground anywhere, seen or not.
    if (!isView && pass !== PRELOAD_FLIGHT) return
    const at = isView ? this.view : this.destination
    const step = distance(view, at.last)
    at.last[0] = view.px
    at.last[1] = view.py
    at.last[2] = view.pz
    at.passes++
    const resting = step < 1e-3
    // Not a flight's destination but the place where a moving camera may be next: it is never there again.
    if (!isView && !resting) return
    const same = at.root === root && at.epoch === epoch
    const holds = same && distance(view, at.eye) <= at.slack
    const outdated = !holds || boxes !== at.boxes || view.maximumError < at.error / 1.2 || (isView && resting && at.coarse)
    const wait = !isView ? DESTINATION_PASSES : resting ? RESTING_PASSES : at.hidden > 0 ? MOVING_PASSES : MOVING_PASSES_NOTHING_HIDDEN
    // A camera that just stopped gets its view at once.
    if (outdated && (at.passes >= wait || !same || (resting && !holds))) {
      // The first step is NaN.
      const moving = !resting && step < JUMP
      const slack = moving ? Math.max(RESTING_SLACK, step * (MOVING_PASSES + 1)) : RESTING_SLACK
      this.lookAround(at, root, view, epoch, slack, !isView || moving)
      at.boxes = boxes
    } else if (!holds) return
    this.current = at
  }

  /** Whether the ground hides all of the box from the current pass's camera. */
  hides(box: BoxLike): boolean {
    const at = this.current
    if (!at || !at.terrain.hides(box)) return false
    at.hidden++
    return true
  }

  /** Whether the ground hides a point (world coordinates) from the camera, as of the last frame. */
  hidesPoint(x: number, y: number, z: number): boolean {
    return this.view.id > 0 && this.view.slack >= 0 && this.view.terrain.hidesPoint(x, y, z)
  }

  /** Forgets what was found. */
  clear(): void {
    this.current = null
    for (const at of [this.view, this.destination]) {
      at.root = null
      at.slack = -1
    }
  }

  private lookAround(at: Lookout, root: BoxedTile, view: PassView, epoch: number, slack: number, coarse: boolean): void {
    const { px, py, pz } = view
    const size = Math.hypot(px, py, pz)
    at.terrain.begin([px, py, pz], [px / size, py / size, pz / size], slack)
    this.addTiles(at.terrain, root, view, view.maximumError * (coarse ? COARSER : 1), epoch)
    at.terrain.finish()
    at.id = ++this.looks
    at.slack = slack
    at.coarse = coarse
    at.hidden = 0
    at.passes = 0
    at.epoch = epoch
    at.error = view.maximumError
    at.root = root
    at.eye[0] = px
    at.eye[1] = py
    at.eye[2] = pz
  }

  /** Adds the tiles that the view asks for at this error, or the finest known above them. */
  private addTiles(terrain: HiddenTerrain, root: BoxedTile, view: PassView, maximumError: number, epoch: number): void {
    const stack = [root]
    for (let tile = stack.pop(); tile; tile = stack.pop()) {
      const box = tile.peBox
      if (!box || tile.peEpoch !== epoch) continue
      const far = distanceTo(box, view)
      if (far > SIGHT_REACH) continue
      const { children } = tile
      const finer =
        children.length > 0 &&
        tile.geometricError * view.sseScale > maximumError * far &&
        children.every((c) => c.peBox && c.peEpoch === epoch)
      if (finer) for (const child of children) stack.push(child)
      else terrain.add(box)
    }
  }
}

/** Distance from the camera to the box. */
function distanceTo(b: BoxLike, v: PassView): number {
  const x = b[0] - v.px
  const y = b[1] - v.py
  const z = b[2] - v.pz
  let squared = 0
  for (let k = 3; k < 15; k += 4) {
    const outside = Math.abs(x * b[k] + y * b[k + 1] + z * b[k + 2]) - b[k + 3]
    if (outside > 0) squared += outside * outside
  }
  return Math.sqrt(squared)
}
