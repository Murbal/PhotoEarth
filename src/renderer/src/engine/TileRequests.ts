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
}

/** Cesium3DTilePass.PRELOAD_FLIGHT */
const PRELOAD_FLIGHT = 4
/** Steps of detail (a factor of two in screen-space error each). */
const FLIGHT_DESTINATION_FIRST = 40
/** Tile lists go a little earlier: nothing below them can be requested before they arrive. */
const TILE_LIST_FIRST = 0.5
/** The edge of the view comes up to this much later than its middle, reached at this foveated factor. */
const MIDDLE_FIRST = 1
const EDGE_FACTOR = 0.3

export interface RequestedTile {
  parent?: RequestedTile
  hasRenderableContent: boolean
  _screenSpaceError: number
  _foveatedFactor: number
  /** Ours (vite/cesium.ts): the content's URL as the tileset file gives it. */
  _contentUri?: string
}

/** Load priority, lower first: by the error of the drawn tile that waits for this one. */
export function loadPriority(tile: RequestedTile, flightDestination: boolean): number {
  // Tiles that only hold a tile list aren't drawn: what waits is the drawable tile above them.
  let waiting = tile.parent
  while (waiting && !waiting.hasRenderableContent && waiting.parent) waiting = waiting.parent
  const error = waiting ? Math.min(1e9, Math.max(1e-3, waiting._screenSpaceError)) : 1e9
  let priority = MIDDLE_FIRST * Math.min(1, tile._foveatedFactor / EDGE_FACTOR) - Math.log2(error)
  if (tile._contentUri?.includes('.json')) priority -= TILE_LIST_FIRST
  if (flightDestination) priority -= FLIGHT_DESTINATION_FIRST
  return priority
}

interface TileInternals extends RequestedTile {
  tileset: { _pass: number; statistics: { numberOfAttemptedRequests: number } }
  hasEmptyContent: boolean
  _serverKey: string
  _priority: number
  updatePriority(): void
  requestContent(): Promise<unknown> | undefined
}

let installed = false

/** Replaces Cesium's order and limits for 3D tile requests; safe to call again. */
export function installTileRequests(scene: Scene, budget = new RequestBudget()): void {
  if (installed) return
  installed = true
  // Cesium's overall limit and its queue for the next frame have to hold them too.
  RequestScheduler.maximumRequests += PARALLEL_REQUESTS
  RequestScheduler.priorityHeapLength = PARALLEL_REQUESTS

  const proto = Cesium3DTile.prototype as unknown as TileInternals
  proto.updatePriority = function (this: TileInternals) {
    // Predicted poses (TilePreloader) use the same pass, but only a flight's destination is sure.
    const flightDestination = this.tileset._pass === PRELOAD_FLIGHT && scene.camera._currentFlight !== undefined
    this._priority = loadPriority(this, flightDestination)
  }

  // Requests that can still go out in this tick (null: not counted yet). Cesium asks in order of priority.
  let room: number | null = null
  scene.preUpdate.addEventListener(() => (room = null))
  const requestContent = proto.requestContent
  proto.requestContent = function (this: TileInternals) {
    if (this.hasEmptyContent) return undefined
    if (room === null) {
      const server = this._serverKey
      RequestScheduler.requestsByServer[server] = PARALLEL_REQUESTS
      const slots = PARALLEL_REQUESTS - (RequestScheduler.numberOfActiveRequestsByServer(server) ?? 0)
      room = Math.max(0, Math.min(slots, budget.available(performance.now())))
    }
    if (room === 0) {
      // As Cesium counts a request it had no room for: the tileset isn't loaded yet.
      ++this.tileset.statistics.numberOfAttemptedRequests
      return undefined
    }
    const request = requestContent.call(this)
    if (request) {
      room--
      budget.spend()
    }
    return request
  }
}
