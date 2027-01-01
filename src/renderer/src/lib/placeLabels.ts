import { PLACE_TILE_MAX_ZOOM } from '@shared/placeNames'
import type { LatLng, PlaceName, PlaceNameKind } from '@shared/types'

/**
 * Pure logic behind the map's place-name labels (engine/PlaceLabels.ts): which vector tiles
 * cover a view, how the names of tiles of different zooms merge, how far each stays labeled,
 * and which labels fit on screen without overlapping.
 *
 * Small zooms carry only the important names of a wide area, bigger ones the local detail.
 */

export interface TileCoord {
  z: number
  x: number
  y: number
}

export const tileKey = (t: TileCoord): string => `${t.z}/${t.x}/${t.y}`

/** The web mercator square ends here. */
const MAX_LATITUDE = 85.05
const EQUATOR_M = 40075017
/** Smallest zoom queried: four tiles of it cover a hemisphere. */
const MIN_ZOOM = 2

/** Ground size of a tile in meters. */
export function tileSize(z: number, latitude: number): number {
  const lat = Math.min(MAX_LATITUDE, Math.abs(latitude))
  return (EQUATOR_M * Math.cos((lat * Math.PI) / 180)) / 2 ** z
}

/** Fractional tile coordinates of a point. */
export function tilePosition(z: number, { latitude, longitude }: LatLng): { x: number; y: number } {
  const n = 2 ** z
  const lat = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * Math.PI) / 180
  return { x: ((longitude + 180) / 360) * n, y: ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n }
}

/** The tile, or null beyond the poles; wraps around the antimeridian. */
function tile(z: number, x: number, y: number): TileCoord | null {
  const n = 2 ** z
  return y < 0 || y >= n ? null : { z, x: ((x % n) + n) % n, y }
}

/** The tile containing a point. */
export function tileAt(z: number, point: LatLng): TileCoord {
  const { x, y } = tilePosition(z, point)
  return tile(z, Math.floor(x), Math.min(2 ** z - 1, Math.max(0, Math.floor(y))))!
}

/** The 2×2 block of tiles whose centers are nearest a point, so it is never near an edge. */
export function tilesAround(z: number, point: LatLng): TileCoord[] {
  const { x, y } = tilePosition(z, point)
  const x0 = Math.floor(x - 0.5)
  const y0 = Math.floor(y - 0.5)
  return [tile(z, x0, y0), tile(z, x0 + 1, y0), tile(z, x0, y0 + 1), tile(z, x0 + 1, y0 + 1)].filter((t) => t !== null)
}

/** The finest tiles used are at least this share of the view's distance: four of them span most of the view. */
const TILE_PER_DISTANCE = 0.6

/** The finest zoom whose tiles still span a view from `distance` meters away. */
export function zoomForDistance(distance: number, latitude: number): number {
  for (let z = PLACE_TILE_MAX_ZOOM; z > MIN_ZOOM; z--) if (tileSize(z, latitude) >= distance * TILE_PER_DISTANCE) return z
  return MIN_ZOOM
}

/**
 * The tiles to load for a view whose target is `distance` meters from the camera, most
 * important first: the surroundings, two zooms coarser, then the detail around the target.
 */
export function tilesForView(target: LatLng, distance: number): TileCoord[] {
  const z = zoomForDistance(distance, target.latitude)
  const fine = tilesAround(z, target)
  return z - 2 >= MIN_ZOOM ? [...tilesAround(z - 2, target), ...fine] : fine
}

export interface KnownPlace {
  id: string
  name: string
  kind: PlaceNameKind
  latitude: number
  longitude: number
  /** Best rank seen (see PlaceName.rank). */
  rank: number
  elevation: number | null
  /** Zoom its position is from: bigger ones are more exact. */
  zoom: number
  /** Summits only: how far away it stays labeled, by how far it stands out in its tiles. */
  reach: number
}

export function distanceMeters(a: LatLng, b: LatLng): number {
  const toRad = Math.PI / 180
  const dLat = (b.latitude - a.latitude) * toRad
  const dLon = (b.longitude - a.longitude) * toRad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * toRad) * Math.cos(b.latitude * toRad) * Math.sin(dLon / 2) ** 2
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Same name this close together is one place mapped twice (a town and its municipality, say). */
const DUPLICATE_M = 2500
/**
 * Names taken from one tile, best first. Tiles list up to a few hundred; the rest would find
 * no room on screen, and bigger zooms bring them back up close.
 */
export const MAX_PLACES_PER_TILE = 80
export const MAX_PEAKS_PER_TILE = 50

/** Ranks up to this compare worldwide; above, only within a neighborhood. */
const GLOBAL_RANK = 10

type Group = 'area' | 'settlement' | 'peak'
const groupOf = (kind: PlaceNameKind): Group =>
  kind === 'peak' ? 'peak' : kind === 'country' || kind === 'state' ? 'area' : 'settlement'

const PEAK_MIN_REACH_M = 8000
const PEAK_MAX_REACH_M = 200000

/** A summit that leads its part of a wide tile shows from farther than one that leads a small tile. */
function peakReach(z: number, latitude: number, rank: number): number {
  const reach = tileSize(z, latitude) * (rank <= 1 ? 3 : rank <= 3 ? 2 : 1.2)
  return Math.min(PEAK_MAX_REACH_M, Math.max(PEAK_MIN_REACH_M, reach))
}

/** The known places, also by name so that merging stays fast. */
export class KnownPlaces {
  readonly byId = new Map<string, KnownPlace>()
  private readonly byName = new Map<string, KnownPlace[]>()

  clear(): void {
    this.byId.clear()
    this.byName.clear()
  }

  /** Adds one tile's names, improving the ones already known. Returns whether anything changed. */
  merge(z: number, places: readonly PlaceName[]): boolean {
    const candidates = places.map((p): KnownPlace => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      latitude: p.location.latitude,
      longitude: p.location.longitude,
      rank: p.rank,
      elevation: p.elevation,
      zoom: z,
      reach: p.kind === 'peak' ? peakReach(z, p.location.latitude, p.rank) : 0
    }))
    const best = (peaks: boolean, limit: number) =>
      candidates
        .filter((p) => (p.kind === 'peak') === peaks)
        .sort(comparePriority)
        .slice(0, limit)
    let changed = false
    for (const p of [...best(false, MAX_PLACES_PER_TILE), ...best(true, MAX_PEAKS_PER_TILE)]) {
      if (this.add(p)) changed = true
    }
    return changed
  }

  private add(p: KnownPlace): boolean {
    const nameKey = `${groupOf(p.kind)}:${p.name}`
    const sameName = this.byName.get(nameKey) ?? []
    const known = this.byId.get(p.id) ?? sameName.find((o) => distanceMeters(o, p) < DUPLICATE_M)
    if (!known) {
      this.byId.set(p.id, p)
      this.byName.set(nameKey, [...sameName, p])
      return true
    }
    let changed = false
    // Mapped twice as different things: the more important one names it.
    if (known.kind !== p.kind && comparePriority(p, known) < 0) {
      known.kind = p.kind
      changed = true
    }
    if (p.rank < known.rank) {
      known.rank = p.rank
      changed = true
    }
    if (p.reach > known.reach) {
      known.reach = p.reach
      changed = true
    }
    if (p.zoom > known.zoom) {
      known.zoom = p.zoom
      known.latitude = p.latitude
      known.longitude = p.longitude
      changed = true
    }
    return changed
  }
}

/** State or canton labels fade in from this distance, country labels from COUNTRY_MIN_M. */
const AREA_MIN_M = 60000
const COUNTRY_MIN_M = 250000

type Ranked = Pick<KnownPlace, 'kind' | 'rank' | 'reach'>

/** How far away a place stays labeled: major cities from high up, hamlets only close by. */
export function rangeOf({ kind, rank, reach }: Ranked): number {
  switch (kind) {
    case 'country':
      return 2e7
    case 'state':
      return rank <= 4 ? 3e6 : 1e6
    case 'city':
    case 'town':
      if (rank <= 2) return 6e6
      if (rank <= 4) return 3e6
      if (rank <= 6) return 1.5e6
      if (rank <= 8) return 800000
      if (rank <= GLOBAL_RANK) return 400000
      return kind === 'city' ? 250000 : 160000
    case 'village':
      return 40000
    case 'suburb':
      return 15000
    case 'hamlet':
      return 12000
    case 'peak':
      return reach
  }
}

/** Areas are only labeled from high up, where the towns in them get too small to show. */
export function minRangeOf({ kind }: Pick<KnownPlace, 'kind'>): number {
  return kind === 'country' ? COUNTRY_MIN_M : kind === 'state' ? AREA_MIN_M : 0
}

/** Importance group; within one, `rank` (or for summits, height) decides. */
export function classOf({ kind, rank, reach }: Ranked): number {
  switch (kind) {
    case 'country':
      return 0
    case 'state':
      return 2
    case 'city':
    case 'town':
      if (rank <= 6) return 1
      if (rank <= GLOBAL_RANK) return 3
      return kind === 'city' ? 4 : 5
    case 'village':
      return 6
    case 'suburb':
    case 'hamlet':
      return 7
    case 'peak':
      return reach >= 50000 ? 5 : reach >= 15000 ? 6 : 7
  }
}

/** Label order: countries, main cities, states, then smaller places among the summits around them. */
export function comparePriority(a: KnownPlace, b: KnownPlace): number {
  const byClass = classOf(a) - classOf(b)
  if (byClass) return byClass
  if (a.kind === 'peak' && b.kind === 'peak') return (b.elevation ?? 0) - (a.elevation ?? 0) || b.reach - a.reach || a.rank - b.rank
  // Towns before summits, so the order stays consistent for any mix of them.
  if (a.kind === 'peak' || b.kind === 'peak') return a.kind === 'peak' ? 1 : -1
  return a.rank - b.rank
}

/**
 * Sliding-window rate limit: at most `limit` requests in any `windowMs`. Guards against a
 * bug re-requesting endlessly without ever cutting off normal exploring.
 */
export class RateLimiter {
  private sent: number[] = []

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  /** Milliseconds until `cost` more requests fit (0: now). */
  wait(cost: number, now: number): number {
    this.sent = this.sent.filter((t) => now - t < this.windowMs)
    const over = this.sent.length + cost - this.limit
    if (over <= 0) return 0
    // The window frees up as the oldest requests age out.
    return this.sent[Math.min(over, this.sent.length) - 1] + this.windowMs - now
  }

  record(cost: number, now: number): void {
    for (let i = 0; i < cost; i++) this.sent.push(now)
  }
}

export interface ScreenBox {
  x: number
  y: number
  width: number
  height: number
}

/** Whether two boxes come closer than `padding` pixels. */
export function overlaps(a: ScreenBox, b: ScreenBox, padding = 4): boolean {
  return !(
    a.x + a.width + padding <= b.x ||
    b.x + b.width + padding <= a.x ||
    a.y + a.height + padding <= b.y ||
    b.y + b.height + padding <= a.y
  )
}
