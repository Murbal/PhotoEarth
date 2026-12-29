import type { HomeRangeSettings } from '@shared/types'
import { addDays, zonedToUtc } from '../time'
import { cosDeg, flatDistance, type LonLat } from './geo'
import type { TimetableInfo } from './gtfs'
import type { Trip } from './router'

/** Being home by a time before this, minutes, means the night after the chosen day. */
const NIGHT_END = 5 * 60
/** Timetables hold the stops around the home they were imported for; past this it has moved away. */
const MOVED = 100_000

/** The day a "home by" time falls on. */
export function homeByDate(settings: HomeRangeSettings, date: string): string {
  const next = settings.mode === 'both' ? settings.homeBy <= settings.leave : settings.homeBy < NIGHT_END
  return next ? addDays(date, 1) : date
}

/** The journeys to search for a day; times are the home's local time. */
export function planTrips(settings: HomeRangeSettings, date: string, timeZone: string): Trip[] {
  const trips: Trip[] = []
  const { mode, flexible } = settings
  if (mode !== 'back') trips.push({ direction: 'out', time: zonedToUtc(date, settings.leave, timeZone), flexible })
  if (mode !== 'out') trips.push({ direction: 'back', time: zonedToUtc(homeByDate(settings, date), settings.homeBy, timeZone), flexible })
  return trips
}

export interface CoverageProblem {
  kind: 'moved' | 'date'
  timetables: TimetableInfo[]
}

/** Why results may be missing: timetables for another home, or that don't run on the chosen day. */
export function coverageProblem(timetables: TimetableInfo[], home: LonLat, date: string): CoverageProblem | null {
  const moved = timetables.filter(
    (t) => flatDistance(t.center.longitude, t.center.latitude, home.longitude, home.latitude, cosDeg(home.latitude)) > MOVED
  )
  if (moved.length > 0) return { kind: 'moved', timetables: moved }
  const off = timetables.filter((t) => date < t.from || date > t.to)
  return off.length > 0 ? { kind: 'date', timetables: off } : null
}
