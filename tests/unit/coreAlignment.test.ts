import { describe, expect, it } from 'vitest'
import type { AlignmentPin } from '@renderer/lib/alignment'
import { findCoreAlignments, horizonAtCamera, pitchWithCore, type CoreAlignmentOptions } from '@renderer/lib/coreAlignment'
import { astroNight, galacticCorePosition, intersectSpans, LOW_MOON_ILLUMINATION, spanDurationMs, type TimeSpan } from '@renderer/lib/milkyWay'
import { moonPosition } from '@renderer/lib/moon'
import { azDelta, createHorizon } from '@renderer/lib/panorama'
import { geometricAltitude } from '@renderer/lib/sun'
import { addDays, utcToZoned, zonedToUtc } from '@renderer/lib/time'

const MIN = 60_000

/** Yosemite Valley: the core culminates 23° up in the south. */
const YOSEMITE: CoreAlignmentOptions = {
  latitude: 37.7456,
  longitude: -119.5936,
  timeZone: 'America/Los_Angeles',
  targetAzimuth: 180,
  targetAltitude: 10,
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  azimuthTolerance: 5,
  minAbove: 2,
  maxAbove: 20,
  maxMoonIllumination: 0
}

/** A skyline at `altitude` degrees all around. */
function flatHorizon(altitude: number, eye = 1000) {
  const h = createHorizon(eye)
  h.altitude.fill(altitude)
  return h
}

/** The same search the slow way: every night's `astroNight` windows against a minute-by-minute scan. */
function bruteForce(o: CoreAlignmentOptions): Map<string, TimeSpan[]> {
  const out = new Map<string, TimeSpan[]>()
  for (let date = o.startDate; date <= o.endDate; date = addDays(date, 1)) {
    const night = astroNight(date, o.timeZone, o.latitude, o.longitude, { maxMoonIllumination: o.maxMoonIllumination, minCoreAltitude: 0 })
    const inPlace: TimeSpan[] = []
    for (let t = night.nightStart; t < night.nightEnd; t += MIN) {
      const pos = galacticCorePosition(t + MIN / 2, o.latitude, o.longitude)
      const above = pos.altitude - o.targetAltitude
      if (pos.altitude < 0 || Math.abs(azDelta(pos.azimuth, o.targetAzimuth)) > o.azimuthTolerance || above < o.minAbove || above > o.maxAbove) continue
      const last = inPlace[inPlace.length - 1]
      if (last?.end === t) last.end = t + MIN
      else inPlace.push({ start: t, end: t + MIN })
    }
    const windows = intersectSpans(night.moonlessDark, inPlace)
    if (windows.length > 0) out.set(date, windows)
  }
  return out
}

function expectMatchesBruteForce(o: CoreAlignmentOptions): void {
  const slow = bruteForce(o)
  const fast = new Map(findCoreAlignments({ ...o, maxResults: 10_000 }).nights.map((n) => [n.date, n.windows]))
  for (const date of new Set([...slow.keys(), ...fast.keys()])) {
    const a = spanDurationMs(slow.get(date) ?? [])
    const b = spanDurationMs(fast.get(date) ?? [])
    expect(Math.abs(a - b), `${date}: ${a / MIN} and ${b / MIN} min`).toBeLessThan(2.5 * MIN)
  }
}

// The minute-by-minute comparisons take about 2 s alone and several times that while other checks
// keep the computer busy.
describe('Milky Way alignment search', { timeout: 30_000 }, () => {
  it('finds a year of nights with the core above the subject in a dark, moonless sky', () => {
    const res = findCoreAlignments(YOSEMITE)
    expect(res.unreachable).toBeNull()
    expect(res.nights.length).toBeGreaterThan(30)
    expect(res.nights.length).toBeLessThan(res.darkNights)
    for (const n of res.nights) {
      // The core season: in the south at night from spring to early autumn.
      expect(['03', '04', '05', '06', '07', '08', '09']).toContain(n.date.slice(5, 7))
      expect(n.above).toBeGreaterThanOrEqual(2)
      expect(n.above).toBeLessThanOrEqual(20)
      expect(Math.abs(n.deltaAz)).toBeLessThanOrEqual(5)
      // Also when the best moment is moonrise or moonset itself.
      expect(n.moonUp).toBe(false)
      expect(n.windows.some((w) => n.utc >= w.start && n.utc <= w.end)).toBe(true)
      for (const w of n.windows) {
        for (const t of [w.start + MIN / 2, (w.start + w.end) / 2, w.end - MIN / 2]) {
          expect(geometricAltitude(t, YOSEMITE.latitude, YOSEMITE.longitude)).toBeLessThan(-18)
          expect(moonPosition(t, YOSEMITE.latitude, YOSEMITE.longitude).altitude).toBeLessThanOrEqual(0)
        }
      }
    }
    // Uncut passages have their best moment with the core straight above the subject.
    expect(res.nights.filter((n) => Math.abs(n.deltaAz) < 0.01).length).toBeGreaterThan(res.nights.length / 2)
  })

  it('comes about 4 minutes earlier each night', () => {
    const { nights } = findCoreAlignments({ ...YOSEMITE, startDate: '2027-06-20', endDate: '2027-06-24', maxMoonIllumination: 1 })
    expect(nights).toHaveLength(5)
    for (let i = 1; i < nights.length; i++) {
      expect((nights[i].utc - nights[i - 1].utc) / MIN).toBeCloseTo(24 * 60 - 3.93, 1)
    }
  })

  it('agrees with the nights of the Milky Way tab', () => {
    expectMatchesBruteForce(YOSEMITE)
    expectMatchesBruteForce({ ...YOSEMITE, maxMoonIllumination: LOW_MOON_ILLUMINATION })
  })

  it('works in the southern hemisphere, where the core passes overhead and sets in the southwest', () => {
    // Near Uluru.
    const uluru = { ...YOSEMITE, latitude: -25.3444, longitude: 131.0369, timeZone: 'Australia/Darwin', targetAzimuth: 240, targetAltitude: 5, maxAbove: 25 }
    const res = findCoreAlignments(uluru)
    expect(res.nights.length).toBeGreaterThan(40)
    expect(res.nights.some((n) => n.date.startsWith('2027-08'))).toBe(true)
    expectMatchesBruteForce(uluru)
    // High up, both sides of the zenith.
    expectMatchesBruteForce({ ...uluru, targetAzimuth: 130, targetAltitude: 55, azimuthTolerance: 10, endDate: '2027-04-30' })
  })

  it('covers the polar night, when the core can pass at local noon', () => {
    // McMurdo Station: the core never sets.
    const mcmurdo = { ...YOSEMITE, latitude: -77.8419, longitude: 166.6863, timeZone: 'Antarctica/McMurdo', targetAzimuth: 0, targetAltitude: 25, startDate: '2027-05-01', endDate: '2027-08-15' }
    expect(findCoreAlignments(mcmurdo).nights.length).toBeGreaterThan(20)
    expectMatchesBruteForce(mcmurdo)
  })

  it('says when the core never passes the direction, or only at another height', () => {
    const north = findCoreAlignments({ ...YOSEMITE, targetAzimuth: 0 })
    expect(north).toMatchObject({ unreachable: 'path', aboveInDirection: null, nights: [], darkNights: 0 })

    // The core is 23° up in the south: 7° too low for a subject 30° up, far above one 1° up.
    const tooHigh = findCoreAlignments({ ...YOSEMITE, targetAltitude: 30 })
    expect(tooHigh.unreachable).toBe('path')
    expect(tooHigh.aboveInDirection!.max).toBeCloseTo(-6.7, 0)
    const tooLow = findCoreAlignments({ ...YOSEMITE, targetAltitude: 1, maxAbove: 10 })
    expect(tooLow.unreachable).toBe('path')
    expect(tooLow.aboveInDirection!.min).toBeGreaterThan(20)

    // 65° north: the core never rises.
    expect(findCoreAlignments({ ...YOSEMITE, latitude: 65, targetAltitude: 0, minAbove: 0 }).unreachable).toBe('path')
  })

  it('never counts the core below the horizon for a subject below the camera', () => {
    const down = findCoreAlignments({ ...YOSEMITE, targetAzimuth: 215, targetAltitude: -8, minAbove: 0, maxAbove: 20, azimuthTolerance: 20 })
    expect(down.nights.length).toBeGreaterThan(0)
    for (const n of down.nights) {
      for (const w of n.windows) expect(galacticCorePosition(w.end, YOSEMITE.latitude, YOSEMITE.longitude).altitude).toBeGreaterThan(-0.01)
    }
  })

  it('finds nothing at a high latitude while summer nights stay light, and says it is the sky', () => {
    // London: the core passes low in the southeast, before dawn in spring and late in the evening in June.
    const london = { ...YOSEMITE, latitude: 51.5, longitude: -0.1, timeZone: 'Europe/London', targetAzimuth: 160, targetAltitude: 0, minAbove: 1, maxMoonIllumination: 1 }
    const summer = findCoreAlignments({ ...london, startDate: '2027-06-01', endDate: '2027-06-30' })
    expect(summer).toMatchObject({ unreachable: null, darkNights: 0, nights: [] })
    expect(findCoreAlignments(london).nights.length).toBeGreaterThan(0)
    // Whenever it is due south there, it isn't fully dark, all year round.
    const south = { ...london, targetAzimuth: 180 }
    expect(findCoreAlignments(south)).toMatchObject({ unreachable: null, darkNights: 0, nights: [] })
    expectMatchesBruteForce(london)
    expectMatchesBruteForce(south)
  })

  it('filters moonlit nights as the Milky Way tab does, and counts them', () => {
    // Full moon on 2027-06-19: up all night around then.
    const full = { ...YOSEMITE, startDate: '2027-06-17', endDate: '2027-06-20' }
    expect(findCoreAlignments(full)).toMatchObject({ unreachable: null, darkNights: 4, nights: [] })
    const any = findCoreAlignments({ ...full, maxMoonIllumination: 1 }).nights
    expect(any).toHaveLength(4)
    expect(any[2].moon.illumination).toBeGreaterThan(0.95)
    expect(any[2].moonUp).toBe(true)

    // A thin moon is near the sun: it is up in the dark only low over the horizon, as when the core rises before dawn.
    const dawn = { ...YOSEMITE, targetAzimuth: 145, targetAltitude: 0, minAbove: 0, azimuthTolerance: 25 }
    const usable = (maxMoonIllumination: number) => findCoreAlignments({ ...dawn, maxMoonIllumination }).nights
    const strict = usable(0)
    const thin = usable(LOW_MOON_ILLUMINATION)
    const total = (nights: typeof strict) => nights.reduce((ms, n) => ms + spanDurationMs(n.windows), 0)
    expect(total(thin)).toBeGreaterThan(total(strict) + 5 * MIN)
    expect(strict.every((n) => thin.some((t) => t.date === n.date))).toBe(true)
    for (const n of thin) if (n.moonUp) expect(n.moon.illumination).toBeLessThan(LOW_MOON_ILLUMINATION + 0.03)
  })

  it('files times after midnight under the evening before, at both ends of the range', () => {
    const base = { ...YOSEMITE, maxMoonIllumination: 1 }
    // Early May: the core is in the south around 03:00.
    const may = findCoreAlignments({ ...base, startDate: '2027-05-05', endDate: '2027-05-06' }).nights
    expect(may.map((n) => [n.date, n.bestDate])).toEqual([
      ['2027-05-05', '2027-05-06'],
      ['2027-05-06', '2027-05-07']
    ])
    expect(may[0].bestMinutes).toBeGreaterThan(120)
    expect(may[0].bestMinutes).toBeLessThan(240)

    // In June the best moment moves across midnight: no night is skipped or doubled.
    const june = findCoreAlignments({ ...base, startDate: '2027-06-10', endDate: '2027-07-10' }).nights
    expect(june.map((n) => n.date)).toEqual(Array.from({ length: 31 }, (_, i) => addDays('2027-06-10', i)))
    expect(june[0].bestDate).toBe('2027-06-11')
    expect(june[30].bestDate).toBe('2027-07-10')
  })

  it('keeps nights and wall-clock times right across DST changes', () => {
    // Spring forward on 2027-03-14 at 02:00; toward the southeast the core is up before dawn.
    const spring = findCoreAlignments({ ...YOSEMITE, targetAzimuth: 145, targetAltitude: 5, startDate: '2027-03-11', endDate: '2027-03-16', maxMoonIllumination: 1 }).nights
    expect(spring.map((n) => n.date)).toEqual(['2027-03-11', '2027-03-12', '2027-03-13', '2027-03-14', '2027-03-15', '2027-03-16'])
    const jump = spring[2].bestMinutes - spring[1].bestMinutes
    expect(spring[2].bestDate).toBe('2027-03-14')
    expect(jump).toBeCloseTo(60 - 3.93, 0)
    for (const n of spring) {
      expect(zonedToUtc(n.bestDate, n.bestMinutes, YOSEMITE.timeZone)).toBeCloseTo(n.utc, -1)
      expect(utcToZoned(n.utc, YOSEMITE.timeZone)).toEqual({ date: n.bestDate, minutes: n.bestMinutes })
    }

    // Southern hemisphere: clocks fall back in Sydney on 2027-04-04, during the night of April 3.
    const sydney = { ...YOSEMITE, latitude: -33.8688, longitude: 151.2093, timeZone: 'Australia/Sydney', targetAzimuth: 110, targetAltitude: 30 }
    const autumn = findCoreAlignments({ ...sydney, startDate: '2027-04-01', endDate: '2027-04-06', maxMoonIllumination: 1 }).nights
    expect(autumn.map((n) => n.date)).toEqual(['2027-04-01', '2027-04-02', '2027-04-03', '2027-04-04', '2027-04-05', '2027-04-06'])
    for (let i = 1; i < autumn.length; i++) expect((autumn[i].utc - autumn[i - 1].utc) / MIN).toBeCloseTo(24 * 60 - 3.93, 1)
  })

  it('leaves out times behind a traced skyline, and tells when terrain hides all of them', () => {
    const open = findCoreAlignments(YOSEMITE)
    const low = findCoreAlignments({ ...YOSEMITE, horizon: flatHorizon(5) })
    expect(low.nights.map((n) => n.windows)).toEqual(open.nights.map((n) => n.windows))
    expect(findCoreAlignments({ ...YOSEMITE, horizon: flatHorizon(40) })).toMatchObject({ unreachable: 'terrain', nights: [] })

    // Terrain right of the subject cuts the end of each passage.
    const ridge = flatHorizon(5)
    for (let i = 0; i < ridge.altitude.length; i++) if (i * ridge.step > 181) ridge.altitude[i] = 40
    const cut = findCoreAlignments({ ...YOSEMITE, horizon: ridge })
    expect(cut.nights.length).toBeGreaterThan(0)
    for (const n of cut.nights) for (const w of n.windows) expect(galacticCorePosition(w.end, YOSEMITE.latitude, YOSEMITE.longitude).azimuth).toBeLessThan(181.3)
  })

  it('caps the results and searches 2 years quickly', () => {
    const twoYears = { ...YOSEMITE, latitude: -25.3444, longitude: 131.0369, timeZone: 'Australia/Darwin', targetAzimuth: 240, endDate: '2028-12-31', maxMoonIllumination: 1, azimuthTolerance: 30 }
    findCoreAlignments(YOSEMITE)
    const t0 = performance.now()
    const all = findCoreAlignments({ ...twoYears, maxResults: 10_000 })
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(all.truncated).toBe(false)
    const capped = findCoreAlignments({ ...twoYears, maxResults: 50 })
    expect(capped.truncated).toBe(true)
    expect(capped.nights).toEqual(all.nights.slice(0, 50))
  })
})

describe('Milky Way shot helpers', () => {
  it('frames the subject with the core, and keeps the subject in the frame of a long lens', () => {
    expect(pitchWithCore(10, 24, 50)).toBeCloseTo(17)
    // 200 mm: 7° high. The core can't fit, the subject stays in the lower part of the frame.
    const pitch = pitchWithCore(10, 24, 7)
    expect(pitch).toBeGreaterThan(10)
    expect(pitch - 3.5).toBeLessThan(10)
    expect(pitchWithCore(10, -20, 50)).toBe(10)
  })

  it('uses a horizon only from the camera spot and height', () => {
    const camera: AlignmentPin = { latitude: 46.5, longitude: 8, groundHeight: 1000, msl: 950 }
    const horizon = flatHorizon(3, 1001.7)
    expect(horizonAtCamera(camera, horizon, camera, 1.7)).toEqual({ sameSpot: true, sameEye: true })
    expect(horizonAtCamera(camera, horizon, camera, 100)).toEqual({ sameSpot: true, sameEye: false })
    expect(horizonAtCamera({ latitude: 46.51, longitude: 8 }, horizon, camera, 1.7).sameSpot).toBe(false)
  })
})
