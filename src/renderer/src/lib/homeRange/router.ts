// Finds how long it takes from home to every stop, or from every stop home, with the
// connection scan algorithm: every hop between two consecutive stops, sorted by departure and
// scanned once. Going home is the same search with time and direction reversed.
import { cosDeg, flatDistance, METERS_PER_DEGREE, WALK_SPEED, type LonLat } from './geo'
import { NO_DROP_OFF, NO_PICKUP, type Timetable } from './gtfs'
import { zonedToUtc } from '../time'
import { dayToDate } from './gtfs'

/** Changing between stops up to this far apart, meters (straight line). */
const TRANSFER_DISTANCE = 400
/** Every change takes at least this long, seconds. */
export const CHANGE_TIME = 60
/** Departures tried within a flexible window are this far apart, seconds. */
const WINDOW_STEP = 120

export interface Network {
  timetables: Timetable[]
  /** Stops of all timetables; timetable i starts at offsets[i]. */
  offsets: number[]
  lon: Float64Array
  lat: Float64Array
  /** Stops within walking distance of stop s: entries footStart[s] … footStart[s + 1]. */
  footStart: Uint32Array
  footStop: Uint32Array
  footTime: Uint16Array
}

/** Joins timetables: stops near each other connect on foot, whichever timetable they're from. */
export function buildNetwork(timetables: Timetable[]): Network {
  const offsets: number[] = []
  let n = 0
  for (const t of timetables) {
    offsets.push(n)
    n += t.stopLon.length
  }
  const lon = new Float64Array(n)
  const lat = new Float64Array(n)
  timetables.forEach((t, i) => {
    lon.set(t.stopLon, offsets[i])
    lat.set(t.stopLat, offsets[i])
  })
  const rowOf = (s: number) => Math.floor((lat[s] * METERS_PER_DEGREE) / TRANSFER_DISTANCE)
  // Columns get narrower in degrees toward the equator; sized for the row's own latitude.
  const columnWidth = (row: number) => TRANSFER_DISTANCE / (METERS_PER_DEGREE * Math.max(0.05, cosDeg(((Math.abs(row) + 2) * TRANSFER_DISTANCE) / METERS_PER_DEGREE)))
  const key = (row: number, column: number) => row * 1_000_000 + column
  const cells = new Map<number, number[]>()
  for (let s = 0; s < n; s++) {
    const row = rowOf(s)
    const k = key(row, Math.floor(lon[s] / columnWidth(row)))
    const cell = cells.get(k)
    if (cell) cell.push(s)
    else cells.set(k, [s])
  }
  const footStart = new Uint32Array(n + 1)
  const stops: number[] = []
  const times: number[] = []
  for (let s = 0; s < n; s++) {
    const row = rowOf(s)
    const cos = cosDeg(lat[s])
    for (let r = row - 1; r <= row + 1; r++) {
      const c = Math.floor(lon[s] / columnWidth(r))
      for (let x = c - 1; x <= c + 1; x++) {
        for (const other of cells.get(key(r, x)) ?? []) {
          const d = flatDistance(lon[s], lat[s], lon[other], lat[other], cos)
          if (d > TRANSFER_DISTANCE) continue
          stops.push(other)
          times.push(Math.max(CHANGE_TIME, Math.round(d / WALK_SPEED)))
        }
      }
    }
    footStart[s + 1] = stops.length
  }
  return { timetables, offsets, lon, lat, footStart, footStop: Uint32Array.from(stops), footTime: Uint16Array.from(times) }
}

/** Hops between consecutive stops, sorted by departure. Reversed ones run backward in time. */
interface Connections {
  count: number
  from: Uint32Array
  to: Uint32Array
  departure: Int32Array
  arrival: Int32Array
  trip: Uint32Array
  flags: Uint8Array
  trips: number
}

/** The hops running between two instants (UTC ms), in seconds from `origin`. */
function connections(network: Network, startMs: number, endMs: number, origin: number, reverse: boolean): Connections {
  const [windowStart, windowEnd] = [(startMs - origin) / 1000, (endMs - origin) / 1000]
  // The trips on the road in the window: timetable, trip index, time of its first departure.
  const running: Array<{ t: number; trip: number; start: number }> = []
  let hops = 0
  network.timetables.forEach((table, t) => {
    const { patternStart, patternArrival, tripPattern, tripStart, tripService, serviceDays, firstDay, days, timeZone } = table
    const today = Math.floor(startMs / 86_400_000) - firstDay
    // Trips started up to two service days earlier can still be running.
    for (let d = today - 2; d <= Math.floor(endMs / 86_400_000) - firstDay + 1; d++) {
      if (d < 0 || d >= days) continue
      // GTFS counts from noon minus 12 h, which differs from midnight when the clocks change.
      const dayStart = (zonedToUtc(dayToDate(firstDay + d), 720, timeZone) - 43_200_000 - origin) / 1000
      for (let i = 0; i < tripPattern.length; i++) {
        const start = dayStart + tripStart[i]
        if (start > windowEnd || !serviceDays[tripService[i] * days + d]) continue
        const p = tripPattern[i]
        const last = patternStart[p + 1] - 1
        if (start + patternArrival[last] < windowStart) continue
        running.push({ t, trip: i, start })
        hops += last - patternStart[p]
      }
    }
  })
  const from = new Uint32Array(hops)
  const to = new Uint32Array(hops)
  const departure = new Int32Array(hops)
  const arrival = new Int32Array(hops)
  const trip = new Uint32Array(hops)
  const flags = new Uint8Array(hops)
  const keys = new Float64Array(hops)
  let n = 0
  running.forEach(({ t, trip: i, start }, index) => {
    const { patternStart, patternStop, patternArrival, patternDeparture, patternFlags, tripPattern } = network.timetables[t]
    const offset = network.offsets[t]
    const [first, last] = [patternStart[tripPattern[i]], patternStart[tripPattern[i] + 1] - 1]
    for (let k = 0; k < last - first; k++) {
      // Reversed: the trip's hops from its last to its first, so that hops without a duration
      // stay in travel order after sorting.
      const a = reverse ? last - 1 - k : first + k
      const [leaves, arrives] = [start + patternDeparture[a], start + patternArrival[a + 1]]
      const [board, alight] = [patternFlags[a] & NO_PICKUP ? 1 : 0, patternFlags[a + 1] & NO_DROP_OFF ? 1 : 0]
      from[n] = offset + patternStop[reverse ? a + 1 : a]
      to[n] = offset + patternStop[reverse ? a : a + 1]
      departure[n] = reverse ? -arrives : leaves
      arrival[n] = reverse ? -leaves : arrives
      trip[n] = index
      flags[n] = reverse ? alight | (board << 1) : board | (alight << 1)
      keys[n] = departure[n] * hops + n
      n++
    }
  })
  keys.sort()
  const order = new Uint32Array(hops)
  for (let i = 0; i < hops; i++) order[i] = ((keys[i] % hops) + hops) % hops
  const sorted = <T extends Uint32Array | Int32Array | Uint8Array>(source: T): T => {
    const out = source.slice() as T
    for (let i = 0; i < hops; i++) out[i] = source[order[i]]
    return out
  }
  return {
    count: hops,
    from: sorted(from),
    to: sorted(to),
    departure: sorted(departure),
    arrival: sorted(arrival),
    trip: sorted(trip),
    flags: sorted(flags),
    trips: running.length
  }
}

/** Scans once for one departure; lowers `best` (seconds of travel per stop). */
function scan(network: Network, c: Connections, access: Float64Array, start: number, max: number, best: Float32Array): void {
  const { footStart, footStop, footTime } = network
  const n = best.length
  const ready = new Float64Array(n)
  const reached = new Float64Array(n)
  for (let s = 0; s < n; s++) reached[s] = ready[s] = start + access[s]
  const aboard = new Uint8Array(c.trips)
  let lo = 0
  for (let hi = c.count; lo < hi; ) {
    const mid = (lo + hi) >> 1
    if (c.departure[mid] < start) lo = mid + 1
    else hi = mid
  }
  const end = start + max
  for (let i = lo; i < c.count && c.departure[i] <= end; i++) {
    if (!aboard[c.trip[i]]) {
      if (c.flags[i] & 1 || ready[c.from[i]] > c.departure[i]) continue
      aboard[c.trip[i]] = 1
    }
    const stop = c.to[i]
    const at = c.arrival[i]
    if (c.flags[i] & 2 || at >= reached[stop] || at > end) continue
    reached[stop] = at
    for (let f = footStart[stop]; f < footStart[stop + 1]; f++) {
      const other = footStop[f]
      if (at + footTime[f] < ready[other]) ready[other] = at + footTime[f]
    }
  }
  for (let s = 0; s < n; s++) best[s] = Math.min(best[s], reached[s] - start)
}

export interface Trip {
  /** UTC ms: leaving home at or after it, or being home by it. */
  time: number
  /** Leaving up to this much later (or being home this much earlier) is fine too, minutes. */
  flexible: number
  direction: 'out' | 'back'
}

export interface SearchLimits {
  /** Longest whole journey, minutes. */
  maxMinutes: number
  /** Longest walk at either end, minutes. */
  walkMinutes: number
}

/**
 * Travel time between home and every stop, seconds, waiting included: the shortest over the
 * departures in the flexible window. Infinity where it takes longer than the limit.
 */
export function travelTimes(network: Network, home: LonLat, trip: Trip, limits: SearchLimits): Float32Array {
  const n = network.lon.length
  const best = new Float32Array(n).fill(Infinity)
  const access = new Float64Array(n).fill(Infinity)
  const cos = cosDeg(home.latitude)
  for (let s = 0; s < n; s++) {
    const walk = flatDistance(home.longitude, home.latitude, network.lon[s], network.lat[s], cos) / WALK_SPEED
    if (walk <= Math.min(limits.walkMinutes, limits.maxMinutes) * 60) access[s] = walk
  }
  const back = trip.direction === 'back'
  const max = limits.maxMinutes * 60
  const span = (trip.flexible + limits.maxMinutes) * 60_000
  const hops = connections(network, back ? trip.time - span : trip.time, back ? trip.time : trip.time + span, trip.time, back)
  for (let wait = 0; wait <= trip.flexible * 60; wait += WINDOW_STEP) scan(network, hops, access, wait, max, best)
  for (let s = 0; s < n; s++) if (best[s] > max) best[s] = Infinity
  return best
}
