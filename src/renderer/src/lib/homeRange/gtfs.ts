// Turns a GTFS timetable (a zip of CSV files) into a compact form that searches fast: only the
// stops around home, and only services that still run. Trips that stop at the same places in
// the same rhythm share one pattern, which shrinks a feed by a factor of about a hundred.
import { readCsv } from './csv'
import { cosDeg, flatDistance, type LonLat } from './geo'
import { openZipEntry, readZipEntries, type ZipEntry } from './zip'

/** Stops farther from home than this are left out, meters: beyond any supported travel time. */
export const IMPORT_RADIUS = 300_000
/** Days of service kept, from yesterday. */
const MAX_DAYS = 420
const DAY_MS = 86_400_000

export const NO_PICKUP = 1
export const NO_DROP_OFF = 2

export interface TimetableInfo {
  id: string
  name: string
  importedAt: string
  /** Home when it was imported: the stops kept are those around it. */
  center: LonLat
  stops: number
  trips: number
  /** First and last day with regular service (YYYY-MM-DD). */
  from: string
  to: string
}

export interface Timetable extends TimetableInfo {
  timeZone: string
  /** Day 0 of the service calendars, in days since 1970. */
  firstDay: number
  days: number
  stopLon: Float64Array
  stopLat: Float64Array
  /** The station's name for platforms, which are often just called "1" or "A". */
  stopName: string[]
  /** 1 where trains or metro stop. */
  stopRail: Uint8Array
  /** Pattern p covers entries patternStart[p] … patternStart[p + 1] of the arrays below. */
  patternStart: Uint32Array
  patternStop: Uint32Array
  /** Seconds after the trip's first departure. */
  patternArrival: Int32Array
  patternDeparture: Int32Array
  patternFlags: Uint8Array
  tripPattern: Uint32Array
  /** First departure, seconds after the service day's start (may exceed 24 h). */
  tripStart: Int32Array
  tripService: Uint32Array
  /** One byte per service and day: 1 when it runs. */
  serviceDays: Uint8Array
}

/** An import that failed for a reason to show the user. */
export class ImportError extends Error {}

/** "25:10:00" → seconds; NaN when empty or malformed. */
export function parseGtfsTime(text: string): number {
  const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(text)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : NaN
}

/** "20261213" → days since 1970; NaN when malformed. */
export function parseGtfsDay(text: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(text)
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS : NaN
}

export const dayToDate = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10)
export const dateToDay = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS

/** Rows of numbers that grow in blocks, so millions of them never need one huge copy. */
class Rows {
  private static readonly BLOCK = 1 << 18
  private readonly blocks: Int32Array[] = []
  length = 0

  constructor(private readonly width: number) {}

  push(...values: number[]): void {
    const at = this.length % Rows.BLOCK
    if (at === 0) this.blocks.push(new Int32Array(Rows.BLOCK * this.width))
    this.blocks[this.blocks.length - 1].set(values, at * this.width)
    this.length++
  }

  get(row: number, column: number): number {
    return this.blocks[Math.floor(row / Rows.BLOCK)][(row % Rows.BLOCK) * this.width + column]
  }
}

interface StopTime {
  stop: number
  sequence: number
  arrival: number
  departure: number
  flags: number
}

/** Fills in the times a feed leaves out between two timed stops, evenly. */
function fillTimes(stops: StopTime[]): StopTime[] {
  const timed = stops.map((s, i) => (Number.isNaN(s.arrival) ? -1 : i)).filter((i) => i >= 0)
  if (timed.length < 2) return []
  for (let k = 1; k < timed.length; k++) {
    const [a, b] = [timed[k - 1], timed[k]]
    for (let i = a + 1; i < b; i++) {
      const t = Math.round(stops[a].departure + ((stops[b].arrival - stops[a].departure) * (i - a)) / (b - a))
      stops[i].arrival = stops[i].departure = t
    }
  }
  return stops.slice(timed[0], timed[timed.length - 1] + 1)
}

/** Trains, metro and monorail (GTFS route types, basic and extended). */
const isRail = (type: number): boolean =>
  type === 1 || type === 2 || type === 12 || (type >= 100 && type < 200) || (type >= 400 && type < 500)

const REQUIRED = ['stops.txt', 'trips.txt', 'stop_times.txt'] as const

export interface ImportOptions {
  name: string
  home: LonLat
  /** Today, in days since 1970. */
  today: number
  onProgress?: (fraction: number) => void
}

export async function importGtfs(file: Blob, { name, home, today, onProgress }: ImportOptions): Promise<Timetable> {
  const entries = await readZipEntries(file)
  if (!entries) throw new ImportError('This isn’t a zip file. Timetables come as a GTFS .zip.')
  const byName = new Map(entries.map((e) => [e.name, e]))
  if (REQUIRED.some((f) => !byName.has(f)) || !(byName.has('calendar.txt') || byName.has('calendar_dates.txt'))) {
    throw new ImportError('This zip doesn’t contain a GTFS timetable (stops.txt, trips.txt, stop_times.txt and a calendar).')
  }
  const used = ['agency.txt', 'stops.txt', 'calendar.txt', 'calendar_dates.txt', 'routes.txt', 'trips.txt', 'frequencies.txt', 'stop_times.txt']
    .map((f) => byName.get(f))
    .filter((e): e is ZipEntry => !!e)
  const total = used.reduce((sum, e) => sum + e.compressedSize, 0) || 1
  let before = 0
  const read = async (fileName: string, header: Parameters<typeof readCsv>[1]): Promise<void> => {
    const entry = byName.get(fileName)
    if (!entry) return
    await readCsv(await openZipEntry(file, entry, (bytes) => onProgress?.((before + bytes) / total)), header)
    before += entry.compressedSize
  }

  let timeZone = ''
  await read('agency.txt', (column) => {
    const zone = column('agency_timezone')
    return (r) => void (timeZone ||= zone(r))
  })
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone || undefined })
  } catch {
    timeZone = ''
  }
  if (!timeZone) throw new ImportError('This timetable doesn’t say which time zone it’s in (agency.txt).')

  // Stops around home. Boarding happens at stops and platforms (location_type 0), not stations.
  const stopIndex = new Map<string, number>()
  const lon: number[] = []
  const lat: number[] = []
  const names: string[] = []
  const parents: string[] = []
  const stationNames = new Map<string, string>()
  const cos = cosDeg(home.latitude)
  await read('stops.txt', (column) => {
    const [id, type, x, y] = [column('stop_id'), column('location_type'), column('stop_lon'), column('stop_lat')]
    const [name, parent] = [column('stop_name'), column('parent_station')]
    return (r) => {
      const kind = type(r)
      if (kind === '1') stationNames.set(id(r), name(r).trim())
      if ((kind !== '' && kind !== '0') || x(r) === '' || y(r) === '') return
      const [longitude, latitude] = [Number(x(r)), Number(y(r))]
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return
      if (flatDistance(longitude, latitude, home.longitude, home.latitude, cos) > IMPORT_RADIUS) return
      stopIndex.set(id(r), lon.length)
      lon.push(longitude)
      lat.push(latitude)
      names.push(name(r).trim())
      parents.push(parent(r))
    }
  })
  if (lon.length === 0) throw new ImportError('None of this timetable’s stops are within 300 km of your home.')

  // Service calendars, from yesterday (night services belong to the day before).
  const firstDay = today - 1
  const calendars = new Map<string, Uint8Array>()
  const calendar = (id: string): Uint8Array => {
    let days = calendars.get(id)
    if (!days) calendars.set(id, (days = new Uint8Array(MAX_DAYS)))
    return days
  }
  await read('calendar.txt', (column) => {
    const [id, start, end] = [column('service_id'), column('start_date'), column('end_date')]
    const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(column)
    return (r) => {
      const [from, to] = [parseGtfsDay(start(r)), parseGtfsDay(end(r))]
      if (Number.isNaN(from) || Number.isNaN(to)) return
      const days = calendar(id(r))
      for (let d = Math.max(0, from - firstDay); d <= Math.min(MAX_DAYS - 1, to - firstDay); d++) {
        // 1970-01-01 was a Thursday.
        if (weekdays[(firstDay + d + 4) % 7](r) === '1') days[d] = 1
      }
    }
  })
  await read('calendar_dates.txt', (column) => {
    const [id, date, type] = [column('service_id'), column('date'), column('exception_type')]
    return (r) => {
      const d = parseGtfsDay(date(r)) - firstDay
      if (d >= 0 && d < MAX_DAYS) calendar(id(r))[d] = type(r) === '1' ? 1 : 0
    }
  })
  // Services with the same days share one calendar; those that no longer run have none.
  const services: Uint8Array[] = []
  const serviceIndex = new Map<string, number>()
  const byDays = new Map<string, number>()
  for (const [id, days] of calendars) {
    if (!days.includes(1)) continue
    const key = days.join('')
    let index = byDays.get(key)
    if (index === undefined) {
      byDays.set(key, (index = services.length))
      services.push(days)
    }
    serviceIndex.set(id, index)
  }

  const railRoutes = new Set<string>()
  await read('routes.txt', (column) => {
    const [id, type] = [column('route_id'), column('route_type')]
    return (r) => void (isRail(Number(type(r))) && railRoutes.add(id(r)))
  })

  const feedTrips = new Map<string, number>()
  const feedTripRail: boolean[] = []
  const feedTripService: number[] = []
  await read('trips.txt', (column) => {
    const [id, service, route] = [column('trip_id'), column('service_id'), column('route_id')]
    return (r) => {
      const index = serviceIndex.get(service(r))
      if (index === undefined) return
      feedTrips.set(id(r), feedTripService.length)
      feedTripService.push(index)
      feedTripRail.push(railRoutes.has(route(r)))
    }
  })
  if (feedTrips.size === 0) throw new ImportError('This timetable has expired. Download a newer one.')

  // Trips that repeat every few minutes instead of being listed one by one.
  const repeats = new Map<number, Array<{ start: number; end: number; headway: number }>>()
  await read('frequencies.txt', (column) => {
    const [id, start, end, headway] = ['trip_id', 'start_time', 'end_time', 'headway_secs'].map(column)
    return (r) => {
      const trip = feedTrips.get(id(r))
      const every = { start: parseGtfsTime(start(r)), end: parseGtfsTime(end(r)), headway: Number(headway(r)) }
      if (trip === undefined || !(every.headway >= 30) || !(every.end > every.start)) return
      repeats.set(trip, [...(repeats.get(trip) ?? []), every])
    }
  })

  // Stop times are read in file order (any order is allowed), then grouped by trip.
  const rows = new Rows(6)
  const MISSING = -1
  await read('stop_times.txt', (column) => {
    const [tripId, stopId, sequence] = [column('trip_id'), column('stop_id'), column('stop_sequence')]
    const [arrival, departure] = [column('arrival_time'), column('departure_time')]
    const [pickup, dropOff] = [column('pickup_type'), column('drop_off_type')]
    return (r) => {
      const trip = feedTrips.get(tripId(r))
      if (trip === undefined) return
      const stop = stopIndex.get(stopId(r))
      if (stop === undefined) return
      const [a, d] = [parseGtfsTime(arrival(r)), parseGtfsTime(departure(r))]
      const arrives = Number.isNaN(a) ? d : a
      const departs = Number.isNaN(d) ? a : d
      const flags = (pickup(r) === '1' ? NO_PICKUP : 0) | (dropOff(r) === '1' ? NO_DROP_OFF : 0)
      rows.push(trip, Number(sequence(r)) || 0, stop, Number.isNaN(arrives) ? MISSING : arrives, Number.isNaN(departs) ? MISSING : departs, flags)
    }
  })
  const starts = new Uint32Array(feedTripService.length + 1)
  for (let i = 0; i < rows.length; i++) starts[rows.get(i, 0) + 1]++
  for (let t = 0; t < feedTripService.length; t++) starts[t + 1] += starts[t]
  const order = new Uint32Array(rows.length)
  const next = starts.slice()
  for (let i = 0; i < rows.length; i++) order[next[rows.get(i, 0)]++] = i

  const patterns = new Map<string, number>()
  const patternStart: number[] = [0]
  const patternData = new Rows(4)
  const trips = new Rows(3)
  /** Stops are renumbered to those some trip uses. */
  const usedStops = new Map<number, number>()
  const railStops = new Set<number>()
  for (let trip = 0; trip < feedTripService.length; trip++) {
    let stops: StopTime[] = []
    for (let k = starts[trip]; k < starts[trip + 1]; k++) {
      const i = order[k]
      const time = (column: number) => (rows.get(i, column) === MISSING ? NaN : rows.get(i, column))
      stops.push({ sequence: rows.get(i, 1), stop: rows.get(i, 2), arrival: time(3), departure: time(4), flags: rows.get(i, 5) })
    }
    stops = fillTimes(stops.sort((a, b) => a.sequence - b.sequence))
    if (stops.length < 2) continue
    const start = stops[0].departure
    if (feedTripRail[trip]) for (const s of stops) railStops.add(s.stop)
    const values = stops.flatMap((s) => {
      let stop = usedStops.get(s.stop)
      if (stop === undefined) usedStops.set(s.stop, (stop = usedStops.size))
      return [stop, s.arrival - start, s.departure - start, s.flags]
    })
    const key = values.join()
    let pattern = patterns.get(key)
    if (pattern === undefined) {
      patterns.set(key, (pattern = patterns.size))
      for (let v = 0; v < values.length; v += 4) patternData.push(values[v], values[v + 1], values[v + 2], values[v + 3])
      patternStart.push(patternData.length)
    }
    const service = feedTripService[trip]
    const every = repeats.get(trip)
    if (!every) trips.push(pattern, start, service)
    else for (const e of every) for (let t = e.start; t < e.end; t += e.headway) trips.push(pattern, t, service)
  }
  if (trips.length === 0) throw new ImportError('No current service in this timetable runs within 300 km of your home.')

  const perDay = new Float64Array(MAX_DAYS)
  const perService = new Float64Array(services.length)
  for (let i = 0; i < trips.length; i++) perService[trips.get(i, 2)]++
  services.forEach((days, s) => days.forEach((on, d) => void (perDay[d] += on * perService[s])))
  // A few special services often run on past the end of the timetable: they don't extend it.
  const regular = Math.max(...perDay) * 0.1
  const firstRegular = perDay.findIndex((n) => n >= regular)
  const lastRegular = perDay.findLastIndex((n) => n >= regular)

  const stopLon = new Float64Array(usedStops.size)
  const stopLat = new Float64Array(usedStops.size)
  const stopName = new Array<string>(usedStops.size)
  const stopRail = new Uint8Array(usedStops.size)
  for (const [from, to] of usedStops) {
    stopName[to] = stationNames.get(parents[from]) || names[from]
    stopRail[to] = railStops.has(from) ? 1 : 0
    stopLon[to] = lon[from]
    stopLat[to] = lat[from]
  }
  const column = <T extends Uint32Array | Int32Array | Uint8Array>(out: T, source: Rows, c: number): T => {
    for (let i = 0; i < source.length; i++) out[i] = source.get(i, c)
    return out
  }
  const serviceDays = new Uint8Array(services.length * MAX_DAYS)
  services.forEach((days, s) => serviceDays.set(days, s * MAX_DAYS))
  onProgress?.(1)
  return {
    id: crypto.randomUUID(),
    name,
    importedAt: new Date().toISOString(),
    center: { longitude: home.longitude, latitude: home.latitude },
    stops: usedStops.size,
    trips: trips.length,
    from: dayToDate(firstDay + firstRegular),
    to: dayToDate(firstDay + lastRegular),
    timeZone,
    firstDay,
    days: MAX_DAYS,
    stopLon,
    stopLat,
    stopName,
    stopRail,
    patternStart: Uint32Array.from(patternStart),
    patternStop: column(new Uint32Array(patternData.length), patternData, 0),
    patternArrival: column(new Int32Array(patternData.length), patternData, 1),
    patternDeparture: column(new Int32Array(patternData.length), patternData, 2),
    patternFlags: column(new Uint8Array(patternData.length), patternData, 3),
    tripPattern: column(new Uint32Array(trips.length), trips, 0),
    tripStart: column(new Int32Array(trips.length), trips, 1),
    tripService: column(new Uint32Array(trips.length), trips, 2),
    serviceDays
  }
}

export function timetableInfo(t: Timetable): TimetableInfo {
  const { id, name, importedAt, center, stops, trips, from, to } = t
  return { id, name, importedAt, center, stops, trips, from, to }
}
