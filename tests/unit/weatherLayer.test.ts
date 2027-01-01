import { describe, expect, it } from 'vitest'
import { defaultSettings, sanitizeSettings } from '@shared/settings'
import { MAX_WINDOW_CELLS, WEATHER_MODELS, type WeatherRun } from '@shared/weatherGrid'
import { blendSteps, stepHours, stepsAt, stepsNearby, weatherFade, weatherPlans, windowEdges, windowHolds } from '@renderer/lib/weatherLayer'

const HOUR = 3600_000
const [arome, arpege, gfs] = WEATHER_MODELS
const models = (longitude: number, latitude: number, heightAgl: number) => weatherPlans({ longitude, latitude, heightAgl }).map((p) => p.model.id)

describe('weather layer plans', () => {
  it('takes the finest model that covers the view', () => {
    expect(models(8, 46.5, 3000)).toEqual([arome.id, arpege.id, gfs.id])
    expect(models(8, 46.5, 60_000)).toEqual([arpege.id, gfs.id])
    expect(models(20, 60, 3000)).toEqual([arpege.id, gfs.id])
    expect(models(-95, 30, 3000)).toEqual([gfs.id])
  })

  it('keeps every window readable, at the poles and from space too', () => {
    for (const latitude of [-90, -60, 0, 46.5, 89.9]) {
      for (const heightAgl of [1500, 25_000, 200_000, 2_000_000, 20_000_000]) {
        const plans = weatherPlans({ longitude: 179.9, latitude, heightAgl })
        expect(plans.length).toBeGreaterThan(0)
        for (const { model, load } of plans) {
          expect(load.rows * load.columns).toBeLessThanOrEqual(MAX_WINDOW_CELLS)
          expect(load.row >= 0 && load.row + load.rows <= model.rows && load.columns <= model.columns).toBe(true)
        }
      }
    }
  })

  it('loads a little more than the view needs, so a small move needs nothing new', () => {
    const [first] = weatherPlans({ longitude: 8, latitude: 46.5, heightAgl: 3000 })
    const [near] = weatherPlans({ longitude: 8.1, latitude: 46.6, heightAgl: 3000 })
    const [far] = weatherPlans({ longitude: 9.5, latitude: 46.5, heightAgl: 3000 })
    expect(windowHolds(arome, first.load, near.needs)).toBe(true)
    expect(windowHolds(arome, first.load, far.needs)).toBe(false)
  })

  it('compares windows across the antimeridian', () => {
    const outer = { row: 0, column: -10, rows: 10, columns: 30 }
    expect(windowHolds(gfs, outer, { row: 2, column: gfs.columns - 5, rows: 5, columns: 10 })).toBe(true)
    expect(windowHolds(gfs, outer, { row: 2, column: 15, rows: 5, columns: 10 })).toBe(false)
  })

  it('knows where a window lies', () => {
    const e = windowEdges(arome, { row: 850, column: 2000, rows: 101, columns: 201 })
    expect([e.west, e.north, e.width, e.height].map((v) => Number(v.toFixed(6)))).toEqual([8, 47, 2, 1])
  })

  it('fades out toward the ground', () => {
    expect([null, 500, 1000, 2500, 90_000].map(weatherFade)).toEqual([0, 0, 0, 1, 1])
    expect(weatherFade(1750)).toBeCloseTo(0.5)
  })
})

describe('weather layer times', () => {
  const run: WeatherRun = { model: gfs.id, run: 0, times: [0, 1, 2, 3, 6, 9].map((h) => h * HOUR) }

  it('finds the steps around an instant', () => {
    expect(stepsAt(run, 0)).toEqual({ index: 0, fraction: 0 })
    expect(stepsAt(run, 1.5 * HOUR)).toEqual({ index: 1, fraction: 0.5 })
    expect(stepsAt(run, 9 * HOUR)).toEqual({ index: 4, fraction: 1 })
    expect(stepsAt(run, -1)).toBeNull()
    expect(stepsAt(run, 9 * HOUR + 1)).toBeNull()
    expect([stepHours(run, 1), stepHours(run, 4)]).toEqual([1, 3])
  })

  it('loads the nearest hours first', () => {
    expect(stepsNearby(run, 2.25 * HOUR, 4)).toEqual([1, 4])
    expect(stepsNearby(run, 20 * HOUR, 3)).toEqual([])
  })

  it('never loads the instant the forecast starts at, whose file has no clouds or rain', () => {
    expect(stepsNearby(run, 1.25 * HOUR, 3)).toEqual([3])
    expect(stepsNearby(run, 0, 2)).toEqual([2])
  })

  it('blends clouds between steps, and takes the rain of the later one', () => {
    const out = new Uint8Array(4)
    blendSteps(new Uint8Array([0, 100, 255, 10]), new Uint8Array([200, 100, 255, 90]), 0.25, out)
    expect([...out]).toEqual([50, 100, 255, 90])
  })
})

describe('weather layer settings', () => {
  it('is off at first and repairs stored values', () => {
    expect(defaultSettings().weatherLayer).toEqual({ enabled: false, show: 'clouds', opacity: 0.8 })
    expect(sanitizeSettings({ weatherLayer: { enabled: true, show: 'hail', opacity: 7 } }).weatherLayer).toEqual({ enabled: true, show: 'clouds', opacity: 1 })
  })
})
