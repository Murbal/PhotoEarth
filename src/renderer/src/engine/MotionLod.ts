import { Cartesian3 } from 'cesium'

/** How much coarser tiles get while the camera moves. */
export interface MotionDetail {
  /** Screen-space error multiplier, for all tiles. */
  sse: number
  /**
   * Strength of the distance-based reduction (Cesium's dynamicScreenSpaceErrorDensity): far
   * tiles in a view toward the horizon get coarser, what is near stays as it is.
   */
  density: number
}

/** From the finest to the coarsest. */
export const MOTION_DETAIL: readonly MotionDetail[] = [
  { sse: 1.5, density: 2e-4 },
  { sse: 2, density: 3e-4 },
  { sse: 2.5, density: 4e-4 },
  { sse: 3, density: 4e-4 }
]

/** The frame rate to hold while the camera moves. */
const TARGET_FPS = 120
const BUDGET_MS = 1000 / TARGET_FPS
/** Work (ms) on this thread per frame above which detail drops; the rest of the budget absorbs uneven frames. */
const TOO_SLOW_MS = BUDGET_MS * 0.8
/** Below this there is room for the next finer level. */
const ROOMY_MS = BUDGET_MS * 0.5
/** Frames per decision, and frames ignored after a change while the tiles swap. */
const WINDOW = 20
const SETTLE = 10
/** Above this height (m) the distance reduction weakens: everything is far away then. */
const FULL_DENSITY_BELOW = 3000

/**
 * Picks the motion detail that holds the frame rate on this machine and in this scene. Detail
 * drops during a movement as soon as frames take too long, and only comes back at the start of
 * a later one, so tiles don't flip back and forth while you look at them.
 */
export class MotionLod {
  private level = 0
  private readonly work: number[] = []
  private skip = SETTLE
  /** The last full window's typical frame, if the level hasn't changed since. */
  private typical: number | null = null

  get detail(): MotionDetail {
    return MOTION_DETAIL[this.level]
  }

  /** The camera starts moving. */
  start(): void {
    if (this.typical !== null && this.typical < ROOMY_MS && this.level > 0) this.level--
    this.typical = null
    this.work.length = 0
    this.skip = SETTLE
  }

  /** One frame drawn while moving, with the time this thread spent on it. Returns whether the detail changed. */
  frame(workMs: number): boolean {
    if (this.skip > 0) {
      this.skip--
      return false
    }
    this.work.push(workMs)
    if (this.work.length < WINDOW) return false
    // The slower frames, without the few that a tile upload held up.
    this.typical = [...this.work].sort((a, b) => a - b)[Math.floor(WINDOW * 0.75)]
    this.work.length = 0
    if (this.typical <= TOO_SLOW_MS || this.level === MOTION_DETAIL.length - 1) return false
    this.level++
    this.typical = null
    this.skip = SETTLE
    return true
  }
}

/** The density for a camera (world coordinates): full toward the horizon, none straight down. */
export function distanceLodDensity(density: number, position: Cartesian3, direction: Cartesian3, height: number): number {
  const down = Math.abs(Cartesian3.dot(position, direction)) / Cartesian3.magnitude(position)
  return (density * (1 - Math.min(1, down))) / Math.max(1, height / FULL_DENSITY_BELOW)
}
