import { Cesium3DTile, RequestScheduler, type Scene } from 'cesium'

/**
 * Which 3D tiles are requested first, and how many at once. Loading a view is a matter of
 * waiting for Google's server (~75 ms per tile), not of decoding, so this is what sets how
 * soon a view looks right and how soon it is complete.
 *
 * - Order: a tile is only drawn once all its siblings have arrived, and so have those of every
 *   level above it. Cesium loads the middle of the view to full detail first, so the picture
 *   stayed coarse until the last tile toward the edges came in. Here the tiles that hold up
 *   the coarsest part of the picture go first, and the view sharpens step by step.
 * - Parallel requests: more than Cesium's 18 per server (HTTP/3 takes them all on one
 *   connection), within a budget per minute.
 * - Flights: the destination loads first at the detail of a moving camera, so that it looks right
 *   on arrival, and at full detail with the slots that the view on the way leaves free.
 * - Outside the view, or hidden behind a ridge: a tile's siblings there are loaded last (at rest and in flights the picture
 *   doesn't wait for them, see vite/cesium.ts), ready for when the camera turns.
 * - Cesium sends requests once per frame. Here the next tile goes out as soon as an answer
 *   arrives, or slots would stay empty for 10–17 % of the time.
 * - Cesium prepares a request (copies and parses the URL) for every tile it still wants, each
 *   frame, and drops all but the few there is room for. Only those few are prepared here.
 */

/** Requests in flight. With more, each one only waits longer: 128 loaded no faster than 64. */
export const PARALLEL_REQUESTS = 48

/**
 * Google allows 12,000 tile requests per minute and project. A full budget covers a first visit
 * at the Ultra preset (1,300–2,600 tiles) at full speed; any minute stays below
 * BURST + 60 × PER_SECOND = 11,900.
 */
const BURST = 3500
const PER_SECOND = 140

/** Requests that may be sent now: `burst` at once, refilled at `perSecond`. */
export class RequestBudget {
  private left: number
  private at: number | null = null

  constructor(
    private readonly burst = BURST,
    private readonly perSecond = PER_SECOND
  ) {
    this.left = burst
  }

  /** Whole requests available at `now` (milliseconds). */
  available(now: number): number {
    if (this.at !== null) this.left = Math.min(this.burst, this.left + (Math.max(0, now - this.at) / 1000) * this.perSecond)
    this.at = now
    return Math.floor(this.left)
  }

  spend(): void {
    this.left--
  }

  /** A request that never reached Google: it was answered from the browser's cache. */
  refund(): void {
    this.left = Math.min(this.burst, this.left + 1)
  }
}

/** Cesium3DTilePass.PRELOAD_FLIGHT */
const PRELOAD_FLIGHT = 4
/** Tile lists go a little earlier: nothing below them can be requested before they arrive. */
const TILE_LIST_FIRST = 0.5
/** The edge of the view comes up to this much later than its middle, reached at this foveated factor. */
const MIDDLE_FIRST = 1
const EDGE_FACTOR = 0.3
/**
 * Bands, further apart than priorities within one (steps of detail: a factor of two in error):
 * a flight's destination as the moving camera will show it on arrival, then what is in view,
 * then the destination's full detail, then tiles outside the view.
 */
const DESTINATION_FIRST = -40
const DESTINATION_DETAIL = 20
/**
 * Slots that a destination's full detail leaves free. With all of them taken, every answer takes
 * longer, and the view on the way, which needs several in a row, stayed blurred.
 */
const KEPT_FREE = 24
const OFF_SCREEN = 40

export interface RequestedTile {
  parent?: RequestedTile
  hasRenderableContent: boolean
  _screenSpaceError: number
  _foveatedFactor: number
  _visible?: boolean
  /** Ours (FastTiles): a ridge hides the tile. */
  peHidden?: boolean
  /** Ours (vite/cesium.ts): the content's URL as the tileset file gives it. */
  _contentUri?: string
}

/**
 * Load priority, lower first: by the error of the drawn tile that waits for this one.
 * `flightError`: for a flight's destination, the error allowed while the camera moves.
 */
export function loadPriority(tile: RequestedTile, flightError?: number, offScreenLast = false): number {
  // Tiles that only hold a tile list aren't drawn: what waits is the drawable tile above them.
  let waiting = tile.parent
  while (waiting && !waiting.hasRenderableContent && waiting.parent) waiting = waiting.parent
  const error = waiting ? Math.min(1e9, Math.max(1e-3, waiting._screenSpaceError)) : 1e9
  let priority = MIDDLE_FIRST * Math.min(1, tile._foveatedFactor / EDGE_FACTOR) - Math.log2(error)
  if (tile._contentUri?.includes('.json')) priority -= TILE_LIST_FIRST
  // With the tiles around it: the descent shows them.
  if (flightError !== undefined && error > flightError) return priority + DESTINATION_FIRST
  if (offScreenLast && (tile._visible === false || tile.peHidden)) return priority + OFF_SCREEN
  return flightError === undefined ? priority : priority + DESTINATION_DETAIL
}

interface TileInternals extends RequestedTile {
  tileset: {
    _pass: number
    maximumScreenSpaceError: number
    statistics: { numberOfAttemptedRequests: number }
    /** Ours (vite/cesium.ts). */
    waitForOffScreenTiles?: boolean
    requestTile(tile: TileInternals): void
  }
  hasEmptyContent: boolean
  contentUnloaded: boolean
  isDestroyed(): boolean
  _serverKey: string
  _priority: number
  updatePriority(): void
  requestContent(): Promise<unknown> | undefined
}

/** Gives the budget back what the browser's cache answered (Google lets the app see the sizes). */
function refundCached(budget: RequestBudget): void {
  if (typeof PerformanceObserver === 'undefined') return
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (entry.transferSize === 0 && entry.decodedBodySize > 0 && entry.name.startsWith(TILE_SERVER)) budget.refund()
    }
  }).observe({ type: 'resource' })
}
const TILE_SERVER = 'https://tile.googleapis.com/'

/** Tiles there was no room for, in order of priority. */
class Backlog {
  private tiles: TileInternals[] = []
  private taken = 0

  get empty(): boolean {
    return this.taken >= this.tiles.length
  }

  add(tile: TileInternals): void {
    this.tiles.push(tile)
  }

  /** The next one that still has to be requested. */
  take(): TileInternals | undefined {
    while (!this.empty) {
      const tile = this.tiles[this.taken++]
      if (!tile.isDestroyed() && tile.contentUnloaded) return tile
    }
    return undefined
  }

  clear(): void {
    this.tiles = []
    this.taken = 0
  }
}

let installed = false

/** Replaces Cesium's order and limits for 3D tile requests; safe to call again. */
export function installTileRequests(scene: Scene, budget = new RequestBudget()): void {
  if (installed) return
  installed = true
  // Cesium's overall limit and its queue for the next frame have to hold them too.
  RequestScheduler.maximumRequests += PARALLEL_REQUESTS
  RequestScheduler.priorityHeapLength = PARALLEL_REQUESTS

  // Predicted poses (TilePreloader) use the same pass, but only a flight's destination is sure.
  const flying = (): boolean => scene.camera._currentFlight !== undefined
  const isDestination = (tile: TileInternals): boolean => tile.tileset._pass === PRELOAD_FLIGHT && flying()

  const proto = Cesium3DTile.prototype as unknown as TileInternals
  proto.updatePriority = function (this: TileInternals) {
    const tileset = this.tileset
    this._priority = loadPriority(
      this,
      isDestination(this) ? tileset.maximumScreenSpaceError : undefined,
      tileset.waitForOffScreenTiles === false
    )
  }

  // Requests that can still go out in this tick (null: not counted yet). Cesium asks in order of priority.
  let room: number | null = null
  let server = ''
  const countRoom = (): number => {
    RequestScheduler.requestsByServer[server] = PARALLEL_REQUESTS
    const slots = PARALLEL_REQUESTS - (RequestScheduler.numberOfActiveRequestsByServer(server) ?? 0)
    return Math.max(0, Math.min(slots, budget.available(performance.now())))
  }

  // What is still waiting: the view's tiles until the next frame asks again, a flight's
  // destination until the preloader looks at it again, which it does only every few frames.
  const view = new Backlog()
  const destination = new Backlog()
  const destinationDetail = new Backlog()
  let destinationAsked = false
  let refilling = false
  let refillPlanned = false
  const refill = (): void => {
    refillPlanned = false
    if (!flying()) {
      destination.clear()
      destinationDetail.clear()
    }
    if (destination.empty && view.empty && destinationDetail.empty) return
    refilling = true
    let sent = false
    for (let left = countRoom(); left > 0; left--) {
      const tile = destination.take() ?? view.take() ?? (left > KEPT_FREE ? destinationDetail.take() : undefined)
      if (!tile) break
      tile.tileset.requestTile(tile)
      sent = true
    }
    refilling = false
    // Cesium only queued them.
    if (sent) RequestScheduler.update()
  }

  scene.preUpdate.addEventListener(() => {
    room = null
    destinationAsked = false
  })
  scene.postRender.addEventListener(() => {
    // A frame that asked for nothing: the tiles of the one before aren't wanted any more.
    if (room === null) view.clear()
    refill()
  })
  RequestScheduler.requestCompletedEvent.addEventListener(() => {
    if (refillPlanned) return
    refillPlanned = true
    // Once Cesium has finished with the answer.
    queueMicrotask(refill)
  })
  refundCached(budget)

  const requestContent = proto.requestContent
  const send = (tile: TileInternals): Promise<unknown> | undefined => {
    const request = requestContent.call(tile)
    if (request) budget.spend()
    return request
  }
  proto.requestContent = function (this: TileInternals) {
    if (this.hasEmptyContent) return undefined
    if (refilling) return send(this)
    if (room === null) {
      server = this._serverKey
      room = countRoom()
      view.clear()
    }
    const toDestination = isDestination(this)
    if (toDestination && !destinationAsked) {
      destinationAsked = true
      destination.clear()
      destinationDetail.clear()
    }
    // The view asks after the destination: its full detail waits for that (see `refill`).
    const last = toDestination && this._priority > 0
    if (room === 0 || last || (!toDestination && !destination.empty)) {
      // As Cesium counts a request it had no room for: the tileset isn't loaded yet.
      ++this.tileset.statistics.numberOfAttemptedRequests
      ;(last ? destinationDetail : toDestination ? destination : view).add(this)
      return undefined
    }
    const request = send(this)
    if (request) room--
    return request
  }
}
