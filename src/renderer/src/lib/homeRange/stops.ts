// Named stops for the map: the platforms of one station or bus stop as a single place.
import { cosDeg, flatDistance, WALK_SPEED, type LonLat } from './geo'
import { reachAt, type Reach, type ReachGrid } from './raster'
import type { Network, SearchLimits } from './router'

/** Platforms with the same name belong together up to this far apart, meters. */
const GROUP_DISTANCE = 500
/** A station counts as much as a bus stop with this many times its departures. */
const RAIL_WEIGHT = 5

/** The stops of a network by name: entry i is what `groupOf` calls i. */
export interface StopGroups {
  groupOf: Uint32Array
  places: Array<{ name: string; longitude: number; latitude: number; rail: boolean; weight: number }>
}

export interface ReachStop extends LonLat {
  name: string
  /** Trains or metro stop here. */
  rail: boolean
  /** Minutes from home; null when not searched. */
  out: number | null
  /** Minutes back home. */
  back: number | null
}

/** Joins platforms into stops, and weighs each by how much service it has. */
export function groupStops({ timetables, offsets, lon, lat }: Network): StopGroups {
  const calls = new Float64Array(lon.length)
  const groupOf = new Uint32Array(lon.length)
  const sums: Array<{ name: string; first: number; x: number; y: number; n: number; rail: boolean; calls: number }> = []
  const byName = new Map<string, number[]>()
  timetables.forEach((t, k) => {
    const perPattern = new Float64Array(t.patternStart.length - 1)
    const running = new Float64Array(t.serviceDays.length / t.days)
    for (let i = 0; i < t.serviceDays.length; i++) running[Math.floor(i / t.days)] += t.serviceDays[i]
    for (let i = 0; i < t.tripPattern.length; i++) perPattern[t.tripPattern[i]] += running[t.tripService[i]]
    for (let p = 0; p < perPattern.length; p++) {
      for (let e = t.patternStart[p]; e < t.patternStart[p + 1]; e++) calls[offsets[k] + t.patternStop[e]] += perPattern[p]
    }
    t.stopName.forEach((name, i) => {
      const s = offsets[k] + i
      const key = name.toLowerCase()
      const same = byName.get(key) ?? []
      let group = same.find((g) => flatDistance(lon[s], lat[s], lon[sums[g].first], lat[sums[g].first], cosDeg(lat[s])) <= GROUP_DISTANCE)
      if (group === undefined) {
        group = sums.length
        sums.push({ name, first: s, x: 0, y: 0, n: 0, rail: false, calls: 0 })
        byName.set(key, [...same, group])
      }
      const g = sums[group]
      groupOf[s] = group
      // Relative to the first platform, for stops on the antimeridian.
      g.x += ((lon[s] - lon[g.first] + 540) % 360) - 180
      g.y += lat[s]
      g.n++
      g.rail ||= t.stopRail[i] === 1
      g.calls += calls[s]
    })
  })
  return {
    groupOf,
    places: sums.map((g) => ({
      name: g.name,
      longitude: lon[g.first] + g.x / g.n,
      latitude: g.y / g.n,
      rail: g.rail,
      weight: g.calls * (g.rail ? RAIL_WEIGHT : 1)
    }))
  }
}

/** The stops reachable in every direction searched, those with the most service first. */
export function reachableStops({ groupOf, places }: StopGroups, reach: Reach): ReachStop[] {
  // Going there and coming back usually use different platforms: the quickest of each counts.
  const best = (times: Float32Array | null): Float32Array | null => {
    if (!times) return null
    const out = new Float32Array(places.length).fill(Infinity)
    for (let s = 0; s < times.length; s++) out[groupOf[s]] = Math.min(out[groupOf[s]], times[s])
    return out
  }
  const [out, back] = [best(reach.out), best(reach.back)]
  const minutes = (times: Float32Array | null, i: number) => (times ? Math.ceil(times[i] / 60) : null)
  return places
    .map((place, i) => ({ ...place, out: minutes(out, i), back: minutes(back, i) }))
    .filter((p) => p.name !== '' && (p.out ?? 0) < Infinity && (p.back ?? 0) < Infinity)
    .sort((a, b) => b.weight - a.weight)
    .map(({ name, longitude, latitude, rail, out, back }) => ({ name, longitude, latitude, rail, out, back }))
}

/** The stops with the map's travel times: walking over from another stop can beat riding there. */
export function onFootTimes(stops: ReachStop[], grid: ReachGrid): ReachStop[] {
  const quicker = (a: number | null, b: number | null | undefined) => (a === null ? null : Math.min(a, b ?? Infinity))
  return stops.map((stop) => {
    const reach = reachAt(grid, stop)
    return { ...stop, out: quicker(stop.out, reach?.out), back: quicker(stop.back, reach?.back) }
  })
}

/** Where to get off for a place (or on, for the way back) and the walk from there; null when walking from home is as quick. */
export function stopFor(stops: ReachStop[], home: LonLat, place: LonLat, limits: SearchLimits): { stop: ReachStop; walk: number } | null {
  const cos = cosDeg(place.latitude)
  const walkTo = (p: LonLat) => flatDistance(p.longitude, p.latitude, place.longitude, place.latitude, cos) / WALK_SPEED / 60
  let best: { stop: ReachStop; walk: number } | null = null
  let shortest = walkTo(home) <= limits.walkMinutes ? walkTo(home) : Infinity
  for (const stop of stops) {
    const walk = walkTo(stop)
    const total = walk + (stop.out ?? stop.back ?? 0)
    // A minute's grace: a stop stands for platforms some way apart.
    if (walk > limits.walkMinutes + 1 || total >= shortest) continue
    shortest = total
    best = { stop, walk: Math.ceil(walk) }
  }
  return best
}
