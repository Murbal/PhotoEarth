import type { Scene } from 'cesium'

/**
 * Turns for creating 3D tile content. Cesium parses each tile's glTF and sets up its model on
 * this thread as soon as the response arrives, so a burst of arrivals runs back to back
 * between two frames and the camera stutters. While the camera moves, one tile gets its turn
 * after a rendered frame that left time for it (or after a few that didn't, so loading never
 * stops); at rest every waiting tile goes at once. (vite/cesium.ts makes Cesium wait on
 * `tileset.contentGate`.)
 */
export class ContentGate {
  private readonly waiting: Array<() => void> = []
  private perFrame = Number.POSITIVE_INFINITY
  private frameStart = 0
  /** Frames in a row that left no time for a tile. */
  private passedOver = 0
  private readonly removeListeners: Array<() => void>

  constructor(scene: Scene) {
    this.removeListeners = [
      scene.preUpdate.addEventListener(() => (this.frameStart = performance.now())),
      scene.postRender.addEventListener(() => this.release())
    ]
  }

  destroy(): void {
    this.removeListeners.forEach((remove) => remove())
    this.flush()
  }

  setMoving(moving: boolean): void {
    this.perFrame = moving ? TILES_PER_FRAME_MOVING : Number.POSITIVE_INFINITY
    if (!moving) this.flush()
  }

  /** For `tileset.contentGate`: resolves when this tile may create its content. */
  readonly acquire = (): Promise<void> => {
    if (this.perFrame === Number.POSITIVE_INFINITY && this.waiting.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.waiting.push(resolve))
  }

  private release(): void {
    if (this.waiting.length === 0) return
    const busy = this.perFrame !== Number.POSITIVE_INFINITY && performance.now() - this.frameStart > ROOM_FOR_A_TILE_MS
    if (busy && this.passedOver < MAX_PASSED_OVER) {
      this.passedOver++
      return
    }
    this.passedOver = 0
    for (let n = this.perFrame; n > 0 && this.waiting.length > 0; n--) this.waiting.shift()!()
  }

  private flush(): void {
    while (this.waiting.length > 0) this.waiting.shift()!()
  }
}

/** Tiles whose content may be created after each frame while the camera moves. */
const TILES_PER_FRAME_MOVING = 1
/** A frame that took longer than this has no room left for creating a tile (120 fps: 8.3 ms). */
const ROOM_FOR_A_TILE_MS = 5
const MAX_PASSED_OVER = 3
