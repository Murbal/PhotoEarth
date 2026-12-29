// "Where do I stand?": the camera spots from which the sun or moon is right behind a subject at a
// given time (pure, no Cesium). The date finder (lib/alignment.ts) turned around.
//
// From a spot P the subject S is in line with the body when the bearing P → S is the body's
// azimuth and the subject's apparent elevation angle is the body's altitude. So the spots lie on
// the line from S away from the body, where the terrain (plus eye height) meets the light ray
// through S. Walking that line through the height grids gives every crossing. The body's position
// and true north are then taken at the spot itself, which matters a few km from the subject.

import { apparentDiscSize, apparentElevationAngle, MOON_MEAN_DIAMETER_DEG } from './alignment'
import { horizonAngle } from './horizon'
import { haversine } from './profile'
import { heightAt, type ShadowLevel } from './terrainShadow'
import { checkPointVisibility } from './viewshed'

/** Farthest camera spots, meters. */
export const STAND_MAX_DISTANCE = 15000
/** Nearest: closer than this, terrain cells are too coarse to say anything. */
export const STAND_MIN_DISTANCE = 100
/** Half-widths of the height grids around the subject; the last one sees ridges behind it. */
export const STAND_LEVEL_HALF = [2700, 7200, 16800, 80000] as const
export const STAND_LEVEL_CELLS = [512, 512, 512, 384] as const

/** Heights of the body worth looking at, degrees. */
const MIN_ALTITUDE = -1
const MAX_ALTITUDE = 60
/** The body counts as visible while the skyline covers less than this above its center, degrees. */
const SKYLINE_TOLERANCE = 0.2
/** How far off center the body may be and still count as behind the subject: its radius, degrees. */
const DISC_RADIUS = MOON_MEAN_DIAMETER_DEG / 2
/** How far sideways the terrain model may be off, meters. On a slope that is a wrong ground height,
 * and close to the subject a wrong height is a wrong angle. */
const GROUND_SHIFT = 15
/** Spots where that could move the subject off the body by more than this are left out, degrees. */
const MAX_GROUND_MISS = 0.3
const RAD = Math.PI / 180

export interface StandSpot {
  utc: number
  longitude: number
  latitude: number
  /** Ellipsoidal ground height at the spot, meters. */
  ground: number
  /** Horizontal distance to the subject, meters. */
  distance: number
  /** Where the body is, seen from the spot (true azimuth and apparent altitude, degrees). */
  azimuth: number
  altitude: number
  /** Width of the body's disc at the subject's distance, meters. */
  discM: number
  /** Moving this far toward or away from the subject still keeps the subject on the disc, meters. */
  alongM: number
}

export interface StandOptions {
  /** Height grids centered on the subject, fine → coarse. */
  levels: readonly (ShadowLevel | null)[]
  /** Earth radius at the subject. */
  radius: number
  subject: { longitude: number; latitude: number; height: number }
  eyeHeight: number
  minDistance?: number
  maxDistance?: number
  /** Longitude and latitude (degrees) of a point in the grids' frame. */
  toGeo: (x: number, y: number) => { longitude: number; latitude: number }
  position: (utc: number, latitude: number, longitude: number) => { azimuth: number; altitude: number }
}

/** Every spot with a clear view of the body right behind the subject at `utc`, nearest first. */
export function standSpotsAt(utc: number, opts: StandOptions): StandSpot[] {
  const { levels, radius, subject, eyeHeight } = opts
  const near = Math.max(STAND_MIN_DISTANCE, opts.minDistance ?? 0)
  const far = opts.maxDistance ?? STAND_MAX_DISTANCE
  const body = opts.position(utc, subject.latitude, subject.longitude)
  if (body.altitude < MIN_ALTITUDE || body.altitude > MAX_ALTITUDE) return []
  const present = levels.filter((l): l is ShadowLevel => l !== null)
  if (present.length === 0) return []
  const lowest = Math.min(...present.map((l) => l.minHeight))
  const maxHeight = Math.max(...present.map((l) => l.maxHeight))
  const farHeight = present[present.length - 1].minHeight

  /** Subject's elevation angle above the body, from `d` meters out along a frame bearing. */
  const offset = (azimuth: number, altitude: number, d: number): number => {
    const h = heightAt(present, -Math.sin(azimuth * RAD) * d, -Math.cos(azimuth * RAD) * d)?.height
    return h === undefined ? Number.NaN : apparentElevationAngle(h + eyeHeight, subject.height, d, radius) - altitude
  }
  const crossings = (azimuth: number, altitude: number, from: number, to: number): number[] => {
    const out: number[] = []
    let a = from
    let fa = offset(azimuth, altitude, a)
    while (a < to) {
      // Even the lowest ground is above the ray from here on.
      if (apparentElevationAngle(lowest + eyeHeight, subject.height, a, radius) < altitude) break
      const cell = heightAt(present, -Math.sin(azimuth * RAD) * a, -Math.cos(azimuth * RAD) * a)?.cell ?? 0
      const b = Math.min(to, a + Math.max(cell * 0.75, a * 0.01, 1))
      const fb = offset(azimuth, altitude, b)
      if (Number.isNaN(fb)) break
      if (fa > 0 !== fb > 0) {
        let lo = a
        let hi = b
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2
          if (offset(azimuth, altitude, mid) > 0 === fa > 0) lo = mid
          else hi = mid
        }
        out.push((lo + hi) / 2)
      }
      a = b
      fa = fb
    }
    return out
  }

  const spots: StandSpot[] = []
  for (const first of crossings(body.azimuth, body.altitude, near, far)) {
    let d: number | null = first
    let bearing = body.azimuth
    let at = body
    // Again with the body and true north as they are at the spot; twice is enough for meters.
    for (let i = 0; i < 2 && d !== null; i++) {
      const geo = opts.toGeo(-Math.sin(bearing * RAD) * d, -Math.cos(bearing * RAD) * d)
      at = opts.position(utc, geo.latitude, geo.longitude)
      bearing = at.azimuth - lonDelta(geo.longitude, subject.longitude) * Math.sin(subject.latitude * RAD)
      const guess: number = d
      const found = crossings(bearing, at.altitude, Math.max(near, guess * 0.7), Math.min(far, guess * 1.4))
      d = found.length ? found.reduce((best, x) => (Math.abs(x - guess) < Math.abs(best - guess) ? x : best)) : null
    }
    if (d === null) continue
    const x = -Math.sin(bearing * RAD) * d
    const y = -Math.cos(bearing * RAD) * d
    const ground = heightAt(present, x, y)!.height
    if (Math.atan((steepness(present, x, y) * GROUND_SHIFT) / d) / RAD > MAX_GROUND_MISS) continue
    if (spots.some((s) => Math.abs(s.distance - d) < 1)) continue
    if (!checkPointVisibility(present, x, y, ground, subject.height, eyeHeight, far, { radius }).visible) continue
    // A higher ridge behind (or in front of) the subject hides the body even when the subject shows.
    if (horizonAngle(present, x, y, ground + eyeHeight, bearing, { radius, farHeight, maxHeight }) > at.altitude + SKYLINE_TOLERANCE) continue
    const geo = opts.toGeo(x, y)
    const h = Math.max(5, d * 0.01)
    const slope = Math.abs(offset(bearing, at.altitude, d + h) - offset(bearing, at.altitude, d - h)) / (2 * h)
    spots.push({
      utc,
      longitude: geo.longitude,
      latitude: geo.latitude,
      ground,
      distance: d,
      azimuth: at.azimuth,
      altitude: at.altitude,
      discM: apparentDiscSize(d, MOON_MEAN_DIAMETER_DEG),
      alongM: Math.min(d / 2, DISC_RADIUS / Math.max(slope, 1e-6))
    })
  }
  return spots
}

/** Rise over run of the ground at a point, over a few cells. */
function steepness(levels: readonly ShadowLevel[], x: number, y: number): number {
  const r = 2 * GROUND_SHIFT
  const h = (dx: number, dy: number) => heightAt(levels, x + dx, y + dy)?.height ?? Number.NaN
  const slope = Math.hypot(h(r, 0) - h(-r, 0), h(0, r) - h(0, -r)) / (2 * r)
  return Number.isNaN(slope) ? Infinity : slope
}

const lonDelta = (a: number, b: number): number => ((((a - b + 180) % 360) + 360) % 360) - 180

/** Spots in neighboring time steps this close in distance (as a ratio) are one walkable line. */
const RUN_RATIO = 1.2

/** Joins spots from successive time steps (`stepMs` apart, in order) into continuous lines on the map. */
export function standRuns(steps: readonly (readonly StandSpot[])[], stepMs: number): StandSpot[][] {
  const runs: StandSpot[][] = []
  for (const step of steps) {
    const taken = new Set<StandSpot[]>()
    for (const spot of step) {
      let best: StandSpot[] | null = null
      let bestRatio = RUN_RATIO
      for (const run of runs) {
        const last = run[run.length - 1]
        if (taken.has(run) || last === spot || spot.utc - last.utc > stepMs * 1.5 || spot.utc <= last.utc) continue
        const ratio = Math.max(last.distance / spot.distance, spot.distance / last.distance)
        if (ratio < bestRatio) {
          best = run
          bestRatio = ratio
        }
      }
      if (best) {
        best.push(spot)
        taken.add(best)
      } else {
        const run = [spot]
        runs.push(run)
        taken.add(run)
      }
    }
  }
  return runs
}

/** Offered spots on one line are at least this far apart, as a share of the distance to the subject:
 * nearer than that, the picture is the same. */
const PICK_SPACING = 0.25

/**
 * Spots to offer from the lines: at most one every `everyMs`, skipping those next to the one before,
 * and the middle of a line too short for that.
 */
export function standPicks(runs: readonly (readonly StandSpot[])[], everyMs: number): StandSpot[] {
  return runs
    .flatMap((run) => {
      const even = run.filter((s) => s.utc % everyMs === 0)
      if (even.length === 0) return [run[Math.floor(run.length / 2)]]
      const kept: StandSpot[] = []
      for (const spot of even) {
        const last = kept[kept.length - 1]
        if (!last || haversine(last, spot) >= PICK_SPACING * Math.min(last.distance, spot.distance)) kept.push(spot)
      }
      return kept
    })
    .sort((a, b) => a.utc - b.utc || a.distance - b.distance)
}
