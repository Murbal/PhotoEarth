// The reachable area: every stop's remaining time spent walking away from it, on a grid.
import { cosDeg, METERS_PER_DEGREE, WALK_SPEED, type LonLat } from './geo'
import type { SearchLimits } from './router'

/** Most cells along the longer side of the grid. */
const MAX_CELLS = 3072
/** Cells are never smaller than this, meters. */
const MIN_CELL = 40

export interface ReachGrid {
  west: number
  south: number
  east: number
  north: number
  width: number
  height: number
  /** Minutes from home per cell, rows from the north; UNREACHED where it takes too long. */
  out: Uint8Array | null
  /** Minutes back home. */
  back: Uint8Array | null
}

export const UNREACHED = 255

/** Travel seconds per stop in each direction searched (null: not searched). */
export interface Reach {
  out: Float32Array | null
  back: Float32Array | null
}

export function buildReachGrid(home: LonLat, lon: Float64Array, lat: Float64Array, reach: Reach, limits: SearchLimits): ReachGrid {
  const longest = Math.min(limits.walkMinutes, limits.maxMinutes) * 60 * WALK_SPEED
  const searched = [reach.out, reach.back].filter((t): t is Float32Array => !!t)
  // Longitudes relative to home, so an area across the antimeridian stays in one piece.
  const east = (longitude: number) => ((((longitude - home.longitude + 180) % 360) + 360) % 360) - 180
  // Where the directions overlap. Not only at shared stops: the way back often starts across the street.
  let [w, e, s, n] = [-180, 180, -90, 90]
  for (const times of searched) {
    let [tw, te, ts, tn] = [0, 0, home.latitude, home.latitude]
    for (let i = 0; i < lon.length; i++) {
      if (times[i] === Infinity) continue
      const x = east(lon[i])
      tw = Math.min(tw, x)
      te = Math.max(te, x)
      ts = Math.min(ts, lat[i])
      tn = Math.max(tn, lat[i])
    }
    ;[w, e, s, n] = [Math.max(w, tw), Math.min(e, te), Math.max(s, ts), Math.min(n, tn)]
  }
  const cos = cosDeg((s + n) / 2)
  const margin = longest / METERS_PER_DEGREE + 0.001
  s = Math.max(-89, s - margin)
  n = Math.min(89, n + margin)
  w -= margin / cos
  e += margin / cos
  const [widthM, heightM] = [(e - w) * cos * METERS_PER_DEGREE, (n - s) * METERS_PER_DEGREE]
  const cell = Math.max(MIN_CELL, Math.max(widthM, heightM) / MAX_CELLS)
  const width = Math.max(1, Math.round(widthM / cell))
  const height = Math.max(1, Math.round(heightM / cell))
  const [dx, dy] = [widthM / width, heightM / height]

  const spread = (times: Float32Array): Uint8Array => {
    const grid = new Uint8Array(width * height).fill(UNREACHED)
    const splat = (x: number, latitude: number, seconds: number) => {
      const radius = Math.min(longest, (limits.maxMinutes * 60 - seconds) * WALK_SPEED)
      if (radius < 0) return
      const [cx, cy] = [((x - w) * cos * METERS_PER_DEGREE) / dx, ((n - latitude) * METERS_PER_DEGREE) / dy]
      for (let row = Math.max(0, Math.floor(cy - radius / dy)); row <= Math.min(height - 1, cy + radius / dy); row++) {
        for (let column = Math.max(0, Math.floor(cx - radius / dx)); column <= Math.min(width - 1, cx + radius / dx); column++) {
          const d = Math.hypot((column + 0.5 - cx) * dx, (row + 0.5 - cy) * dy)
          if (d > radius) continue
          const minutes = Math.ceil((seconds + d / WALK_SPEED) / 60)
          const at = row * width + column
          if (minutes < grid[at]) grid[at] = minutes
        }
      }
    }
    splat(0, home.latitude, 0)
    for (let i = 0; i < times.length; i++) if (times[i] < Infinity) splat(east(lon[i]), lat[i], times[i])
    return grid
  }
  return {
    west: home.longitude + w,
    east: home.longitude + e,
    south: s,
    north: n,
    width,
    height,
    out: reach.out && spread(reach.out),
    back: reach.back && spread(reach.back)
  }
}

/** Minutes to a place, per direction searched; null when it isn't reachable in every one of them. */
export function reachAt(grid: ReachGrid, { longitude, latitude }: LonLat): { out: number | null; back: number | null } | null {
  const x = (((longitude - grid.west) % 360) + 360) % 360
  const column = Math.floor((x / (grid.east - grid.west)) * grid.width)
  const row = Math.floor(((grid.north - latitude) / (grid.north - grid.south)) * grid.height)
  if (column < 0 || column >= grid.width || row < 0 || row >= grid.height) return null
  const at = row * grid.width + column
  const [out, back] = [grid.out?.[at] ?? null, grid.back?.[at] ?? null]
  return out === UNREACHED || back === UNREACHED ? null : { out, back }
}

/** Near → far. Told apart by lightness as well as hue. */
export const REACH_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [255, 224, 102],
  [58, 190, 160],
  [84, 82, 200]
]

/** The color of a travel time as a share of the limit, 0–1. */
export function reachColor(share: number): [number, number, number] {
  const t = Math.min(1, share) * (REACH_COLORS.length - 1)
  const k = Math.min(REACH_COLORS.length - 2, Math.floor(t))
  const channel = (c: number) => REACH_COLORS[k][c] + (REACH_COLORS[k + 1][c] - REACH_COLORS[k][c]) * (t - k)
  return [channel(0), channel(1), channel(2)]
}

/** The grid as pixels: colored by the slower direction, transparent where out of reach. */
export function paintReach(grid: ReachGrid, maxMinutes: number): Uint8ClampedArray<ArrayBuffer> {
  const pixels = new Uint8ClampedArray(grid.width * grid.height * 4)
  const colors = Array.from({ length: maxMinutes + 1 }, (_, minutes) => reachColor(minutes / maxMinutes))
  for (let i = 0; i < grid.width * grid.height; i++) {
    const minutes = Math.max(grid.out?.[i] ?? 0, grid.back?.[i] ?? 0)
    if (minutes === UNREACHED) continue
    pixels.set(colors[Math.min(minutes, maxMinutes)], i * 4)
    pixels[i * 4 + 3] = 255
  }
  return pixels
}
