import type { Scene } from 'cesium'

/**
 * Turns for creating 3D tile content. Cesium parses each tile's glTF and sets up its model on
 * this thread as soon as the response arrives, so a burst of arrivals runs back to back
 * between two frames and the camera stutters. While the camera moves, up to two tiles get their
 * turn after a rendered frame, one by one, if that frame has time left (and one after a few that
 * didn't, so loading never stops). At rest, tiles go at once, and those that still wait from
 * before follow in steps: all together, they froze the picture for up to half a second.
 * (vite/cesium.ts makes Cesium wait on `tileset.contentGate`.)
 */
export class ContentGate {
  private readonly waiting: Waiting[] = []
  private moving = false
  private frameStart = 0
  /** Frames in a row that left no time for a tile. */
  private passedOver = 0
  /** Turns given since the last frame. */
  private turns = 0
  /** Whether a tile is being created, with a look at the clock to follow. */
  private working = false
  private readonly removeListeners: Array<() => void>

  constructor(
    scene: Scene,
    private readonly afterThisTask: (run: () => void) => void = nextTask()
  ) {
    this.removeListeners = [
      // Raised for every frame, also when nothing has to be drawn.
      scene.preUpdate.addEventListener(() => {
        this.frameStart = performance.now()
        if (!this.moving) for (let i = 0; i < TILES_PER_FRAME_RESTING && this.waiting.length > 0; i++) this.next().turn()
      }),
      scene.postRender.addEventListener(() => this.release())
    ]
  }

  destroy(): void {
    this.removeListeners.forEach((remove) => remove())
    for (const { turn } of this.waiting.splice(0)) turn()
  }

  setMoving(moving: boolean): void {
    this.moving = moving
  }

  /** For `tileset.contentGate`: resolves when this tile may create its content. */
  readonly acquire = (tile?: GatedTile): Promise<void> => {
    if (!this.moving && this.waiting.length === 0) return Promise.resolve()
    return new Promise((turn) => this.waiting.push({ tile, turn }))
  }

  private release(): void {
    if (this.working || !this.moving || this.waiting.length === 0) return
    if (this.outOfTime() && this.passedOver < MAX_PASSED_OVER) {
      this.passedOver++
      return
    }
    this.passedOver = 0
    this.turns = 0
    this.createNext()
  }

  private outOfTime(): boolean {
    return performance.now() - this.frameStart > ROOM_FOR_A_TILE_MS
  }

  private createNext(): void {
    if (this.waiting.length === 0) return
    this.turns++
    this.next().turn()
    // The content is created in promise callbacks, which have all run by the next task.
    this.working = true
    this.afterThisTask(() => {
      this.working = false
      if (this.moving && this.turns < TILES_PER_FRAME && !this.outOfTime()) this.createNext()
    })
  }

  /** Takes out the next one in the order of their requests (TileRequests), as it is by now. */
  private next(): Waiting {
    let next = 0
    const priority = (i: number): number => this.waiting[i].tile?._priority ?? 0
    for (let i = 1; i < this.waiting.length; i++) if (priority(i) < priority(next)) next = i
    return this.waiting.splice(next, 1)[0]
  }
}

interface GatedTile {
  /** Lower first. */
  _priority: number
}

interface Waiting {
  tile?: GatedTile
  turn: () => void
}

/** A frame that took longer than this has no room left for creating a tile (120 fps: 8.3 ms). */
const ROOM_FOR_A_TILE_MS = 5
/**
 * Most of a tile's work follows in later frames, where the clock doesn't see it coming: without
 * a limit, flights dropped from 150 to 125 fps. Two keep up with what arrives (~300 a second).
 */
const TILES_PER_FRAME = 2
const TILES_PER_FRAME_RESTING = 40
const MAX_PASSED_OVER = 3

/** Runs callbacks in a task of their own, without the delay of a timer. */
function nextTask(): (run: () => void) => void {
  const { port1, port2 } = new MessageChannel()
  const queue: Array<() => void> = []
  port1.onmessage = () => queue.shift()?.()
  return (run) => {
    queue.push(run)
    port2.postMessage(null)
  }
}
