import { describe, expect, it } from 'vitest'
import { airNow, fixedAir, hazeAt, layerAt, layerOfHour, nextLayer } from '@renderer/lib/airForecast'
import { coverThreshold } from '@renderer/lib/air'
import { defaultAir, sanitizeAir } from '@shared/settings'
import type { WeatherSeries } from '@shared/types'
import { buildForecastUrl, CLOUD_LEVELS, parseForecast } from '@shared/weather'

const HOUR = 3600_000
const START = Date.UTC(2026, 11, 29)
const HEIGHTS = [220, 430, 645, 863, 1087, 1549, 2035, 3087, 4300, 5700]

interface Hour {
  /** Cloud at 950, 925, 900, 850, 800 and 700 hPa. */
  cloud?: number[]
  low?: number
  visibility?: number | null
  code?: number
  spread?: number
  mixed?: number
}

/** Hours at 585 m above sea level. */
function series(...hours: Hour[]): WeatherSeries {
  const col = (f: (h: Hour) => number | null) => hours.map(f)
  const zero = col(() => 0)
  return {
    latitude: 46.67,
    longitude: 7.86,
    elevation: 585,
    time: hours.map((_, i) => START + i * HOUR),
    cloudLow: col((h) => h.low ?? 0),
    cloudMid: zero,
    cloudHigh: zero,
    visibility: col((h) => (h.visibility === undefined ? 30_000 : h.visibility)),
    windSpeed: zero,
    windGusts: zero,
    windDirection: zero,
    precipitationProbability: zero,
    precipitation: zero,
    temperature: col((h) => h.spread ?? 4),
    dewPoint: zero,
    humidity: zero,
    weatherCode: col((h) => h.code ?? 1),
    boundaryLayer: col((h) => h.mixed ?? 400),
    levels: CLOUD_LEVELS.map((pressure, k) => ({
      pressure,
      height: col(() => HEIGHTS[k]),
      // The two levels below the ground repeat what is above; they must not count.
      cloud: col((h) => (k < 2 ? 100 : (h.cloud?.[k - 2] ?? 0)))
    }))
  }
}

describe('fog and low cloud from the forecast', () => {
  it('has none in clear air', () => {
    expect(layerOfHour(series({}), 0)).toBeNull()
  })

  it('keeps shallow fog in the valley at the depth of the mixed air', () => {
    const fog = layerOfHour(series({ visibility: 180, mixed: 20, low: 0 }), 0)!
    expect(fog).toMatchObject({ kind: 'fog', fogBase: null, fogTop: 685, fogCover: 1, fogDensity: 'dense' })
    expect(layerOfHour(series({ visibility: 700, mixed: 250 }), 0)).toMatchObject({ fogTop: 835, fogDensity: 'thin' })
  })

  it('fills up to where the cloud above the fog ends', () => {
    const fog = layerOfHour(series({ visibility: 440, low: 96, cloud: [64, 66, 68, 70, 0, 0] }), 0)!
    expect(fog.fogBase).toBeNull()
    expect(fog.fogTop).toBeGreaterThan(1549)
    expect(fog.fogTop).toBeLessThan(2035)
  })

  it('does not take rain or snow for fog', () => {
    expect(layerOfHour(series({ visibility: 620, code: 75, low: 90, cloud: [20, 60, 90, 90, 80, 0] }), 0)?.kind).toBe('cloud')
    expect(layerOfHour(series({ visibility: 620, code: 75 }), 0)).toBeNull()
  })

  it('finds base and top of a cloud deck between the levels', () => {
    const cloud = layerOfHour(series({ low: 70, cloud: [0, 0, 0, 80, 60, 0] }), 0)!
    expect(cloud).toMatchObject({ kind: 'cloud', fogCover: 0.8 })
    expect(cloud.fogBase).toBeCloseTo((1087 + 1549) / 2, 0)
    expect(cloud.fogTop).toBeGreaterThan(2035)
    expect(cloud.fogTop).toBeLessThan(3087)
  })

  it('takes the base from the dew point where cloud reaches the lowest level', () => {
    expect(layerOfHour(series({ low: 90, spread: 3, cloud: [60, 80, 80, 0, 0, 0] }), 0)!.fogBase).toBeCloseTo(585 + 375, 0)
  })

  it('takes the lower of two decks, and leaves out cloud that isn’t low', () => {
    expect(layerOfHour(series({ cloud: [0, 60, 0, 0, 60, 60] }), 0)!.fogTop).toBeLessThan(1087)
    const high = series({})
    high.levels![8].cloud = [100]
    expect(layerOfHour(high, 0)).toBeNull()
  })

  it('still draws low cloud the levels miss, or without levels at all', () => {
    const s = series({ low: 80, spread: 4 })
    expect(layerOfHour(s, 0)).toMatchObject({ kind: 'cloud', fogBase: 1085, fogTop: 1385, fogCover: 0.8 })
    delete s.levels
    delete s.boundaryLayer
    expect(layerOfHour(s, 0)).toMatchObject({ fogBase: 1085 })
  })

  it('moves smoothly from hour to hour and breaks up into clear air', () => {
    const s = series({ low: 100, spread: 4 }, { low: 60, spread: 8 }, {})
    expect(layerAt(s, START + HOUR / 2)).toMatchObject({ fogBase: 1335, fogTop: 1635, fogCover: 0.8 })
    expect(layerAt(s, START + 1.5 * HOUR)!.fogCover).toBeCloseTo(0.3)
    expect(layerAt(s, START + 1.95 * HOUR)).toBeNull()
  })

  it('switches between fog and cloud halfway', () => {
    const s = series({ visibility: 200, mixed: 100 }, { low: 80 })
    expect(layerAt(s, START + 0.4 * HOUR)!.kind).toBe('fog')
    expect(layerAt(s, START + 0.6 * HOUR)!.kind).toBe('cloud')
  })

  it('says nothing outside the forecast', () => {
    const s = series({ visibility: 200 }, { visibility: 200 })
    expect(layerAt(s, START - HOUR)).toBeNull()
    expect(layerAt(s, START + 3 * HOUR)).toBeNull()
    expect(hazeAt(s, START + 3 * HOUR)).toBeNull()
  })

  it('finds the next hour worth a look', () => {
    const s = series({ visibility: 200 }, {}, { low: 40 }, { low: 70 }, { visibility: 300 })
    expect(nextLayer(s, START)).toMatchObject({ utc: START + 3 * HOUR, layer: { kind: 'cloud' } })
    expect(nextLayer(s, START + 3 * HOUR)).toMatchObject({ utc: START + 4 * HOUR, layer: { kind: 'fog' } })
    expect(nextLayer(s, START + 4 * HOUR)).toBeNull()
  })

  it('reads haze from the visibility, but not from fog', () => {
    expect(hazeAt(series({ visibility: 24_000 }), START)).toBe(24)
    expect(hazeAt(series({ visibility: 500 }), START)).toBeNull()
    expect(hazeAt(series({ visibility: 1500 }), START)).toBe(3)
  })
})

describe('what is drawn', () => {
  const on = { ...defaultAir(), fog: true, haze: true }

  it('follows the forecast, and nothing without one', () => {
    const now = airNow(on, series({ low: 80, spread: 4 }), START)
    expect(now.layer).toMatchObject({ fogBase: 1085 })
    expect(now.haze).toBe(30)
    expect(airNow(on, null, START)).toEqual({ layer: null, haze: null })
  })

  it('uses the values set by hand', () => {
    const now = airNow({ ...on, source: 'manual', fogTop: 1200, haze: false }, series({ low: 80 }), START)
    expect(now).toEqual({ layer: { fogBase: null, fogTop: 1200, fogCover: 1, fogDensity: 'medium' }, haze: null })
  })

  it('is kept in compositions as it was, whatever the forecast says later', () => {
    const now = airNow(on, series({ low: 80, spread: 4 }), START)
    const fixed = fixedAir(on, now)
    expect(airNow(sanitizeAir(fixed), null, 0)).toEqual({ layer: expect.objectContaining({ fogBase: 1085, fogTop: 1385, fogCover: 0.8 }), haze: 30 })
    expect(fixedAir(on, { layer: null, haze: null })).toMatchObject({ source: 'manual', fog: false, haze: false })
  })

  it('maps cover to the noise that shapes the gaps', () => {
    expect(coverThreshold(0)).toBeGreaterThan(coverThreshold(0.5))
    expect(coverThreshold(0.55)).toBeCloseTo((0.499 + 0.468) / 2, 5)
    expect(coverThreshold(1)).toBeLessThan(0.1)
  })
})

describe('the request', () => {
  it('asks for pressure levels only when wanted, and reads them', () => {
    const at = [{ latitude: 46.7, longitude: 7.9 }]
    expect(buildForecastUrl(at)).not.toContain('hPa')
    const hourly = new URL(buildForecastUrl(at, true)).searchParams.get('hourly')!.split(',')
    expect(hourly).toEqual(expect.arrayContaining(['visibility', 'boundary_layer_height', 'cloud_cover_850hPa', 'geopotential_height_850hPa']))
    const raw = { latitude: 1, longitude: 2, elevation: 3, hourly: { time: [0], cloud_cover_850hPa: [40], geopotential_height_850hPa: [1500], boundary_layer_height: ['x'] } }
    const [s] = parseForecast(raw, 1)!
    expect(s.levels).toEqual([{ pressure: 850, height: [1500], cloud: [40] }])
    expect(s.boundaryLayer).toEqual([null])
  })
})
