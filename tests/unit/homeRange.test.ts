import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { defaultHomeRange, sanitizeHomeRange } from '@shared/settings'
import { readCsv, splitCsv } from '@renderer/lib/homeRange/csv'
import { dateToDay, dayToDate, importGtfs, ImportError, parseGtfsTime, type Timetable } from '@renderer/lib/homeRange/gtfs'
import { coverageProblem, homeByDate, planTrips } from '@renderer/lib/homeRange/plan'
import { buildReachGrid, paintReach, reachAt } from '@renderer/lib/homeRange/raster'
import { buildNetwork, travelTimes, type Trip } from '@renderer/lib/homeRange/router'
import { groupStops, onFootTimes, reachableStops, stopFor } from '@renderer/lib/homeRange/stops'
import { readZipEntries } from '@renderer/lib/homeRange/zip'

/** A zip of text files, deflated or stored. */
function zip(files: Record<string, string>, method: 0 | 8 = 8): Blob {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path)
    const raw = Buffer.from(text)
    const data = method === 8 ? deflateRawSync(raw) : raw
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc32(raw), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    parts.push(local, name, data)
    directory.push(central, name)
    offset += 30 + name.length + data.length
  }
  const dir = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Blob([Buffer.concat([...parts, dir, end])])
}

const home = { longitude: 15.4, latitude: 47 }
const today = dateToDay('2027-01-08')
/** Degrees of latitude for a distance north, km. */
const north = (km: number) => home.latitude + km / 111.195

/**
 * Home by stop A. Train T: A → B (20 km) → C (40 km). Bus U leaves D, 200 m from C, for E.
 * Weekdays and Saturdays; a night trip runs past midnight.
 */
const FEED: Record<string, string> = {
  'agency.txt': '\uFEFFagency_id,agency_name,agency_url,agency_timezone\n1,"Test, Inc.",https://example.com,Europe/Vienna\n',
  'stops.txt': [
    'stop_id,stop_name,stop_lat,stop_lon,location_type',
    `A,"Home, center",${north(0.28)},15.4,`,
    `B,B,${north(20)},15.4,0`,
    `C,"C ""central""",${north(40)},15.4,0`,
    `D,D,${north(40.2)},15.4,0`,
    `E,E,${north(50)},15.4,0`,
    `S,Station,${north(20)},15.4,1`,
    'FAR,Far away,40,-74,0'
  ].join('\r\n'),
  'calendar.txt':
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nW,1,1,1,1,1,1,0,20261213,20271211\nOLD,1,1,1,1,1,1,1,20250101,20251231\n',
  'calendar_dates.txt': 'service_id,date,exception_type\nW,20270111,2\n',
  'trips.txt': 'route_id,service_id,trip_id\nr,W,t1\nr,W,t2\nr,W,u1\nr,W,home\nr,W,night\nr,OLD,gone\n',
  // Out of order, as some feeds are; t1 has no time at B.
  'stop_times.txt': [
    'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type',
    't1,08:40:00,08:40:00,C,3,,',
    't2,09:10:00,09:10:00,A,1,,',
    't1,08:10:00,08:10:00,A,1,,',
    't1,,,B,2,,',
    't2,09:40:00,09:40:00,C,3,,',
    'u1,08:50:00,08:50:00,D,1,,',
    'u1,09:00:00,09:00:00,E,2,,',
    'home,21:00:00,21:00:00,C,1,,',
    'home,21:15:00,21:16:00,B,2,,1',
    'home,21:30:00,21:30:00,A,3,,',
    'night,24:30:00,24:30:00,A,1,,',
    'night,25:00:00,25:00:00,C,2,,'
  ].join('\n')
}

const load = (files = FEED, options: Partial<Parameters<typeof importGtfs>[1]> = {}): Promise<Timetable> =>
  importGtfs(zip(files), { name: 'test', home, today, ...options })

const LIMITS = { maxMinutes: 90, walkMinutes: 15 }

/** Travel minutes per stop, by distance north of home (km). */
function minutes(timetables: Timetable[], trip: Omit<Trip, 'time' | 'flexible'> & { at: string; flexible?: number }, limits = LIMITS) {
  const network = buildNetwork(timetables)
  const times = travelTimes(network, home, { direction: trip.direction, time: Date.parse(trip.at), flexible: trip.flexible ?? 0 }, limits)
  const out: Record<string, number> = {}
  times.forEach((t, i) => (out[((network.lat[i] - home.latitude) * 111.195).toFixed(1)] = t / 60))
  return out
}

describe('timetable files', () => {
  it('reads stored and deflated zips, also with a folder inside', async () => {
    for (const method of [0, 8] as const) {
      expect((await readZipEntries(zip({ 'feed/stops.txt': 'x' }, method)))?.map((e) => e.name)).toEqual(['stops.txt'])
    }
    expect(await readZipEntries(new Blob(['not a zip']))).toBeNull()
  })

  it('splits quoted fields and records over several lines', async () => {
    expect(splitCsv('a,"b, ""c""",,"d"')).toEqual(['a', 'b, "c"', '', 'd'])
    const rows: string[] = []
    const stream = new Blob(['id,text\r\n1,"two\nlines"\r\n\r\n2,plain']).stream() as ReadableStream<Uint8Array<ArrayBuffer>>
    await readCsv(stream, (column) => {
      const [id, text, missing] = [column('id'), column('text'), column('nope')]
      return (r) => rows.push(`${id(r)}|${text(r)}|${missing(r)}`)
    })
    expect(rows).toEqual(['1|two\nlines|', '2|plain|'])
  })

  it('parses times past midnight', () => {
    expect(parseGtfsTime('25:10:30')).toBe(90630)
    expect(parseGtfsTime('')).toBeNaN()
    expect(dayToDate(today)).toBe('2027-01-08')
  })

  it('keeps nearby stops and current trips only', async () => {
    const t = await load()
    expect(t).toMatchObject({ stops: 5, trips: 5, timeZone: 'Europe/Vienna', from: '2027-01-07', to: '2027-12-11' })
  })

  it('explains files it cannot use', async () => {
    const failure = async (files: Record<string, string>, options = {}) => {
      const error = await load(files, options).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(ImportError)
      return (error as Error).message
    }
    expect(await failure({ 'readme.txt': 'hi' })).toMatch(/doesn’t contain a GTFS/)
    expect(await failure(FEED, { today: dateToDay('2029-01-01') })).toMatch(/expired/)
    expect(await failure(FEED, { home: { longitude: 140, latitude: 36 } })).toMatch(/300 km/)
    await expect(importGtfs(new Blob(['x']), { name: '', home, today })).rejects.toThrow(/zip file/)
  })
})

describe('journeys', () => {
  it('counts waiting, rides and changes on foot, and fills in missing times', async () => {
    // Leaving at 08:00 local time on a Friday.
    const times = minutes([await load()], { direction: 'out', at: '2027-01-08T07:00:00Z' })
    expect(times['20.0']).toBeCloseTo(25)
    expect(times['40.0']).toBeCloseTo(40)
    // On foot from C to D, then the 08:50 bus.
    expect(times['50.0']).toBeCloseTo(60)
  })

  it('takes the shortest journey in the flexible window', async () => {
    const t = await load()
    expect(minutes([t], { direction: 'out', at: '2027-01-08T07:00:00Z', flexible: 30 })['40.0']).toBeCloseTo(36)
  })

  it('respects the travel and walking limits', async () => {
    const t = await load()
    expect(minutes([t], { direction: 'out', at: '2027-01-08T07:00:00Z' }, { maxMinutes: 30, walkMinutes: 15 })['40.0']).toBe(Infinity)
    expect(minutes([t], { direction: 'out', at: '2027-01-08T07:00:00Z' }, { maxMinutes: 90, walkMinutes: 4 })['40.0']).toBe(Infinity)
  })

  it('goes home by a time, not alighting or boarding where the timetable forbids it', async () => {
    const times = minutes([await load()], { direction: 'back', at: '2027-01-08T20:40:00Z' })
    expect(times['40.0']).toBeCloseTo(40)
    // B is boarding only there, which is what going home needs.
    expect(times['20.0']).toBeCloseTo(24)
    expect(minutes([await load()], { direction: 'back', at: '2027-01-08T20:30:00Z' })['40.0']).toBe(Infinity)
  })

  it('runs only on service days, with night trips belonging to the day before', async () => {
    const t = await load()
    // Sunday, then a Monday taken out by an exception.
    expect(minutes([t], { direction: 'out', at: '2027-01-10T07:00:00Z' })['40.0']).toBe(Infinity)
    expect(minutes([t], { direction: 'out', at: '2027-01-11T07:00:00Z' })['40.0']).toBe(Infinity)
    // 00:20 on Sunday: Saturday's 24:30.
    expect(minutes([t], { direction: 'out', at: '2027-01-09T23:20:00Z' })['40.0']).toBeCloseTo(40)
  })

  it('keeps local times across the change to summer time', async () => {
    // 08:00 in Vienna is 06:00 UTC from the end of March.
    expect(minutes([await load()], { direction: 'out', at: '2027-03-29T06:00:00Z' })['40.0']).toBeCloseTo(40)
  })

  it('changes between timetables, as at a border', async () => {
    const only = (trips: string[]) => ({
      ...FEED,
      'trips.txt': ['route_id,service_id,trip_id', ...trips.map((id) => `r,W,${id}`)].join('\n')
    })
    const [train, bus] = [await load(only(['t1'])), await load(only(['u1']))]
    expect(minutes([train], { direction: 'out', at: '2027-01-08T07:00:00Z' })['50.0']).toBeUndefined()
    expect(minutes([train, bus], { direction: 'out', at: '2027-01-08T07:00:00Z' })['50.0']).toBeCloseTo(60)
  })

  it('expands trips listed by frequency', async () => {
    const t = await load({ ...FEED, 'frequencies.txt': 'trip_id,start_time,end_time,headway_secs\nt1,10:00:00,11:00:00,600\n' })
    expect(t.trips).toBe(10)
    expect(minutes([t], { direction: 'out', at: '2027-01-08T09:15:00Z' })['40.0']).toBeCloseTo(35)
  })
})

describe('reachable area', () => {
  const lon = Float64Array.of(15.4, 15.4)
  const lat = Float64Array.of(north(20), north(40))
  const out = Float32Array.of(25 * 60, 85 * 60)

  it('walks on from each stop for the time that is left', () => {
    const grid = buildReachGrid(home, lon, lat, { out, back: null }, LIMITS)
    const at = (km: number) => reachAt(grid, { longitude: 15.4, latitude: north(km) })?.out ?? null
    expect(at(0)).toBeLessThanOrEqual(1)
    expect(at(20)).toBeGreaterThanOrEqual(25)
    expect(at(20.5)).toBeGreaterThanOrEqual(33)
    // 15 min of walking is about 870 m; at 85 min only 5 are left.
    expect(at(21)).toBeNull()
    expect(at(40.2)).not.toBeNull()
    expect(at(40.4)).toBeNull()
    expect(at(500)).toBeNull()
  })

  it('needs both directions for there and back, and colors by the longer one', () => {
    const grid = buildReachGrid(home, lon, lat, { out, back: Float32Array.of(60 * 60, Infinity) }, LIMITS)
    const reach = reachAt(grid, { longitude: 15.4, latitude: north(20) })
    expect(reach?.out).toBeLessThan(30)
    expect(reach?.back).toBeGreaterThanOrEqual(60)
    expect(reachAt(grid, { longitude: 15.4, latitude: north(40) })).toBeNull()
    // The way back starts on the other side of the street.
    const street = buildReachGrid(home, Float64Array.of(15.4, 15.4), Float64Array.of(north(20), north(20.05)), { out: Float32Array.of(1500, Infinity), back: Float32Array.of(Infinity, 1500) }, LIMITS)
    expect(reachAt(street, { longitude: 15.4, latitude: north(20.03) })).not.toBeNull()
    const pixels = paintReach(grid, 90)
    expect(pixels).toHaveLength(grid.width * grid.height * 4)
    expect(pixels.includes(255)).toBe(true)
  })

  it('works across the antimeridian', () => {
    const fiji = { longitude: 179.99, latitude: -17 }
    const grid = buildReachGrid(fiji, Float64Array.of(-179.95), Float64Array.of(-17), { out: Float32Array.of(600), back: null }, LIMITS)
    expect(grid.width / grid.height).toBeLessThan(10)
    expect(reachAt(grid, { longitude: -179.95, latitude: -17 })).not.toBeNull()
  })
})

describe('stops', () => {
  const PLATFORMS = {
    ...FEED,
    'routes.txt': 'route_id,route_type\nr,2\nbus,3\n',
    'trips.txt': 'route_id,service_id,trip_id\nr,W,t1\nr,W,t2\nbus,W,u1\nr,W,home\n',
    'stops.txt': [
      'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station',
      `A,Center,${north(0.28)},15.4,,`,
      `B,1,${north(20)},15.4,0,S`,
      `C,Village,${north(40)},15.4,0,`,
      `D,village,${north(40.2)},15.4,0,`,
      `E,E,${north(50)},15.4,0,`,
      `S,Main Station,${north(20)},15.4,1,`
    ].join('\n')
  }
  const search = async () => {
    const network = buildNetwork([await load(PLATFORMS)])
    const out = travelTimes(network, home, { direction: 'out', time: Date.parse('2027-01-08T07:00:00Z'), flexible: 0 }, LIMITS)
    return reachableStops(groupStops(network), { out, back: null })
  }

  it('names platforms after their station and joins those of one stop', async () => {
    const stops = await search()
    expect(stops.map((s) => s.name).sort()).toEqual(['Center', 'E', 'Main Station', 'Village'])
    expect(stops.find((s) => s.name === 'Main Station')).toMatchObject({ rail: true, out: 25, back: null })
    expect(stops.find((s) => s.name === 'Village')).toMatchObject({ rail: true, out: 40 })
    // The least service comes last.
    expect(stops.at(-1)).toMatchObject({ name: 'E', rail: false })
  })

  it('needs both directions, on whichever platform', async () => {
    const groups = groupStops(buildNetwork([await load(PLATFORMS)]))
    const village = [...groups.groupOf.keys()].filter((s) => groups.places[groups.groupOf[s]].name === 'Village')
    const times = (s: number) => new Float32Array(groups.groupOf.length).fill(Infinity).fill(600, s, s + 1)
    expect(village).toHaveLength(2)
    expect(reachableStops(groups, { out: times(village[0]), back: times(village[1]) })).toMatchObject([{ name: 'Village', out: 10, back: 10 }])
  })

  it('counts walking over from another stop', () => {
    const stop = { name: 'Slow', longitude: 15.4, latitude: north(20.2), rail: false, out: 50, back: null }
    const grid = buildReachGrid(home, Float64Array.of(15.4), Float64Array.of(north(20)), { out: Float32Array.of(25 * 60), back: null }, LIMITS)
    const [quicker] = onFootTimes([stop], grid)
    expect(quicker.out).toBeGreaterThan(27)
    expect(quicker.out).toBeLessThan(32)
    expect(quicker.back).toBeNull()
  })

  it('finds the stop for a place, unless walking from home is as quick', async () => {
    const stops = await search()
    const at = (km: number) => stopFor(stops, home, { longitude: 15.4, latitude: north(km) }, LIMITS)
    expect(at(20.3)).toMatchObject({ stop: { name: 'Main Station' }, walk: 6 })
    expect(at(0.4)).toBeNull()
    expect(at(30)).toBeNull()
  })
})

describe('plans', () => {
  const settings = { ...defaultHomeRange(), home, leave: 960, homeBy: 60 }

  it('puts a time after midnight on the next day', () => {
    expect(homeByDate({ ...settings, mode: 'both' }, '2027-01-09')).toBe('2027-01-10')
    expect(homeByDate({ ...settings, mode: 'back' }, '2027-01-09')).toBe('2027-01-10')
    // Home from a sunrise shoot.
    expect(homeByDate({ ...settings, mode: 'back', homeBy: 600 }, '2027-01-09')).toBe('2027-01-09')
    const [out, back] = planTrips({ ...settings, mode: 'both' }, '2027-01-09', 'Europe/Vienna')
    expect([out.time, back.time]).toEqual([Date.parse('2027-01-09T15:00Z'), Date.parse('2027-01-10T00:00Z')])
  })

  it('notices days without a timetable and a home that moved', async () => {
    const t = await load()
    expect(coverageProblem([t], home, '2027-05-01')).toBeNull()
    expect(coverageProblem([t], home, '2028-05-01')?.kind).toBe('date')
    expect(coverageProblem([t], { longitude: 9.7, latitude: 47.5 }, '2027-05-01')?.kind).toBe('moved')
  })

  it('sanitizes stored settings', () => {
    expect(sanitizeHomeRange({ home: { longitude: 'x' }, mode: 'sideways', maxMinutes: 91, leave: 9999 })).toEqual({ ...defaultHomeRange(), leave: 1439 })
    expect(sanitizeHomeRange({ home, mode: 'both', maxMinutes: 120 })).toMatchObject({ home, mode: 'both', maxMinutes: 120 })
  })
})
