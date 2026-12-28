// Reverse date finder for the Milky Way: the nights when the Galactic Core stands above a
// subject seen from a camera spot, in a dark sky without a disturbing moon (pure, no Cesium).
//
// The core is fixed on the celestial sphere, so it repeats the same path across the local sky
// every sidereal day. One cycle therefore tells when it passes the subject, and whether it
// ever does; darkness and the moon then only need checking during those passages.

import { minimize, type AlignmentPin } from './alignment'
import {
  astroDarkSpans,
  galacticCorePosition,
  intersectSpans,
  isCoreAboveThreshold,
  moonlessSpans,
  scanSpans,
  spanDurationMs,
  type TimeSpan
} from './milkyWay'
import { moonState, type MoonState } from './moon'
import { azDelta, wrap360, type Horizon } from './panorama'
import { haversine } from './profile'
import { addDays, utcToZoned, zonedToUtc } from './time'

const MIN_MS = 60_000
const SIDEREAL_DAY_MS = 86_164_090.5
/** The path is traced anew this often: precession and nutation shift it by about a second in between. */
const RETRACE_CYCLES = 90
/** Passages this close together are one, cut by the end of a traced cycle. */
const JOIN_MS = 5_000
/** The moon's position is the slow part of the search. Moonrise and moonset are refined to 15 s either way. */
const MOON_STEP_MS = 15 * MIN_MS
/** Nights with less usable time than this are left out. */
const MIN_USABLE_MS = MIN_MS

export interface CoreAlignmentOptions {
  latitude: number
  longitude: number
  /** Observer IANA time zone (defines the nights and result dates). */
  timeZone: string
  /** Direction of the subject: true azimuth and apparent altitude, degrees. */
  targetAzimuth: number
  targetAltitude: number
  /** First and last night (inclusive), by the local date of the evening (YYYY-MM-DD). */
  startDate: string
  endDate: string
  /** Maximum |core.azimuth − targetAzimuth|, degrees. */
  azimuthTolerance: number
  /** How high above the subject the core may be, degrees. */
  minAbove: number
  maxAbove: number
  /** As for `astroNight`: 0 is strictly moonless; 1 accepts any moon. */
  maxMoonIllumination: number
  /** Skyline traced at the camera; without it only the sea-level horizon hides the core. */
  horizon?: Horizon | null
  /** Cap on returned nights. Default `250`. */
  maxResults?: number
}

export interface CoreAlignmentNight {
  id: string
  /** Local date of the evening (the night runs from 12:00 to 12:00, as in `astroNight`). */
  date: string
  /** When the core stands above the subject under the chosen sky, in order. */
  windows: TimeSpan[]
  /** Best moment: the core is most directly above the subject. UTC ms. */
  utc: number
  /** Local date and minutes of `utc` (often the day after `date`). */
  bestDate: string
  bestMinutes: number
  azimuth: number
  altitude: number
  /** Core minus subject at `utc`, degrees. */
  deltaAz: number
  above: number
  /** The moon at `utc`, and whether it is over the horizon. */
  moon: MoonState
  moonUp: boolean
}

export interface CoreAlignmentResult {
  nights: CoreAlignmentNight[]
  truncated: boolean
  /**
   * Why the core can never stand there, whatever the date: its path misses the direction or
   * height range ('path'), or terrain hides all of the matching part ('terrain').
   */
  unreachable: 'path' | 'terrain' | null
  /**
   * How high above the subject (negative: below) the core gets in the subject's direction
   * while over the sea-level horizon, degrees; null when it never passes that direction.
   */
  aboveInDirection: { min: number; max: number } | null
  /** Nights when it stands there in astronomical darkness, whatever the moon. */
  darkNights: number
}

/** The core's passages over the subject during one sidereal day from `start`. */
function tracePassages(
  start: number,
  opts: CoreAlignmentOptions
): { passages: TimeSpan[]; crosses: boolean; above: CoreAlignmentResult['aboveInDirection'] } {
  const { latitude, longitude, targetAzimuth, targetAltitude, azimuthTolerance, horizon } = opts
  const lowest = Math.max(0, targetAltitude + opts.minAbove)
  const highest = targetAltitude + opts.maxAbove
  let crosses = false
  let above: CoreAlignmentResult['aboveInDirection'] = null
  const passes = (utc: number): boolean => {
    const pos = galacticCorePosition(utc, latitude, longitude)
    if (pos.altitude < 0 || Math.abs(azDelta(pos.azimuth, targetAzimuth)) > azimuthTolerance) return false
    const height = pos.altitude - targetAltitude
    above = { min: Math.min(above?.min ?? height, height), max: Math.max(above?.max ?? height, height) }
    if (pos.altitude > highest || !isCoreAboveThreshold(pos, lowest)) return false
    crosses = true
    return isCoreAboveThreshold(pos, lowest, horizon)
  }
  // Minute steps: every passage worth listing lasts longer. Edges are refined to about a second.
  const passages = scanSpans(start, start + SIDEREAL_DAY_MS, MIN_MS, passes, 1000)
  return { passages, crosses, above }
}

/** Window edges are refined to 15 s, so a best moment on one can fall this far past moonrise or moonset, degrees. */
const MOON_EDGE_DEG = 0.1
const BEST_STEP_MS = 5 * MIN_MS

/** The moment within `windows` when the core is most directly above `azimuth`. */
function mostDirectlyAbove(windows: readonly TimeSpan[], azimuth: number, latitude: number, longitude: number): number {
  const miss = (utc: number) => Math.abs(azDelta(galacticCorePosition(utc, latitude, longitude).azimuth, azimuth))
  let best = windows[0].start
  let bestMiss = Infinity
  let within = windows[0]
  const consider = (utc: number, span: TimeSpan) => {
    const m = miss(utc)
    if (m >= bestMiss) return
    best = utc
    bestMiss = m
    within = span
  }
  for (const w of windows) {
    for (let t = w.start; t < w.end; t += BEST_STEP_MS) consider(t, w)
    consider(w.end, w)
  }
  consider(minimize(miss, Math.max(within.start, best - BEST_STEP_MS), Math.min(within.end, best + BEST_STEP_MS)), within)
  return best
}

/**
 * Nights in `[startDate, endDate]` when the Galactic Core stands `minAbove`–`maxAbove` degrees
 * above the target direction, in astronomical darkness and without a disturbing moon (both as
 * `astroNight` defines them).
 */
export function findCoreAlignments(options: CoreAlignmentOptions): CoreAlignmentResult {
  const latitude = Math.max(-89.99, Math.min(89.99, options.latitude))
  const timeZone = options.timeZone || 'UTC'
  const opts = { ...options, latitude, timeZone, targetAzimuth: wrap360(options.targetAzimuth) }
  const { longitude, startDate, endDate, targetAzimuth, targetAltitude, maxMoonIllumination } = opts
  const maxResults = opts.maxResults ?? 250

  const rangeStart = zonedToUtc(startDate, 720, timeZone)
  const rangeEnd = zonedToUtc(addDays(endDate, 1), 720, timeZone)
  const first = tracePassages(rangeStart, opts)
  const result: CoreAlignmentResult = {
    nights: [],
    truncated: false,
    unreachable: first.passages.length > 0 ? null : first.crosses ? 'terrain' : 'path',
    aboveInDirection: first.above,
    darkNights: 0
  }
  if (result.unreachable || !(rangeEnd > rangeStart)) return result

  const passages: TimeSpan[] = []
  for (let cycle = 0, base = rangeStart, traced = first.passages; ; cycle++) {
    if (cycle === RETRACE_CYCLES) {
      base += cycle * SIDEREAL_DAY_MS
      cycle = 0
      traced = tracePassages(base, opts).passages
    }
    const shift = cycle * SIDEREAL_DAY_MS
    if (base + shift >= rangeEnd) break
    for (const p of traced) {
      const last = passages[passages.length - 1]
      if (last && p.start + shift - last.end < JOIN_MS) last.end = p.end + shift
      else passages.push({ start: p.start + shift, end: p.end + shift })
    }
  }

  let next = 0
  let nightStart = rangeStart
  for (let date = startDate; date <= endDate; date = addDays(date, 1)) {
    const night = { start: nightStart, end: zonedToUtc(addDays(date, 1), 720, timeZone) }
    nightStart = night.end
    while (next < passages.length && passages[next].end <= night.start) next++
    const tonight: TimeSpan[] = []
    for (let i = next; i < passages.length && passages[i].start < night.end; i++) tonight.push(passages[i])

    const dark = intersectSpans(tonight, [night]).flatMap((p) => astroDarkSpans(p.start, p.end, latitude, longitude))
    if (spanDurationMs(dark) < MIN_USABLE_MS) continue
    result.darkNights++
    const windows = moonlessSpans(dark, (night.start + night.end) / 2, latitude, longitude, maxMoonIllumination, MOON_STEP_MS)
    if (spanDurationMs(windows) < MIN_USABLE_MS) continue
    if (result.nights.length === maxResults) {
      result.truncated = true
      break
    }

    const utc = mostDirectlyAbove(windows, targetAzimuth, latitude, longitude)
    const pos = galacticCorePosition(utc, latitude, longitude)
    const local = utcToZoned(utc, timeZone)
    const moon = moonState(utc, latitude, longitude)
    result.nights.push({
      id: `core-${date}`,
      date,
      windows,
      utc,
      bestDate: local.date,
      bestMinutes: local.minutes,
      azimuth: pos.azimuth,
      altitude: pos.altitude,
      deltaAz: azDelta(pos.azimuth, targetAzimuth),
      above: pos.altitude - targetAltitude,
      moon,
      moonUp: moon.altitude > MOON_EDGE_DEG
    })
  }
  return result
}

/** A traced skyline counts as the camera's when its observer is this close, meters. */
const SAME_SPOT_M = 30
const SAME_EYE_M = 10

/** Whether a horizon panorama's observer stands at the camera, and its eye at the camera's height. */
export function horizonAtCamera(
  observer: { latitude: number; longitude: number },
  horizon: Horizon | null,
  camera: AlignmentPin,
  eyeHeight: number
): { sameSpot: boolean; sameEye: boolean } {
  return {
    sameSpot: haversine(observer, camera) <= SAME_SPOT_M,
    sameEye: horizon !== null && Math.abs(horizon.eye - (camera.groundHeight + eyeHeight)) <= SAME_EYE_M
  }
}

/**
 * Camera pitch (degrees) that frames the subject with the core above it: halfway between
 * them, or lower when the lens can't hold both, so the subject always stays in the frame.
 */
export function pitchWithCore(subjectAltitude: number, coreAltitude: number, verticalFov: number): number {
  const gap = Math.max(0, coreAltitude - subjectAltitude)
  return subjectAltitude + Math.min(gap / 2, verticalFov * 0.4)
}
