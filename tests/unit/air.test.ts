import { describe, expect, it } from 'vitest'
import { airLight, extinction, fogSliderRange, fogTopFits, hazeAtCamera, heightRange, suggestFogTop } from '../../src/renderer/src/lib/air'
import { defaultSettings, sanitizeAir, sanitizeSettings } from '../../src/shared/settings'
import { defaultShotScene, sanitizeShotScene } from '../../src/shared/shots'

const ALPS = { min: 560, max: 3550 }
const FLAT = { min: 30, max: 45 }

describe('air', () => {
  it('leaves 2 % contrast at the visibility', () => {
    expect(Math.exp(-extinction(20_000) * 20_000)).toBeCloseTo(0.02, 3)
  })

  it('keeps the chosen visibility at standing heights and clears for a climbing camera', () => {
    expect(hazeAtCamera(20_000, 300)).toBe(extinction(20_000))
    expect(hazeAtCamera(20_000, 1500)).toBe(extinction(20_000))
    expect(hazeAtCamera(20_000, 3500)).toBeCloseTo(extinction(20_000) / Math.E, 9)
  })

  it('brightens with the sun, without jumps, and is warm only from a low sun', () => {
    let last = airLight(-30)
    expect(last.sun).toEqual([0, 0, 0])
    for (let a = -29.5; a <= 90; a += 0.5) {
      const now = airLight(a)
      now.sky.forEach((v, i) => {
        expect(v).toBeGreaterThanOrEqual(last.sky[i])
        expect(v - last.sky[i]).toBeLessThan(0.05)
      })
      last = now
    }
    const low = airLight(2).sun
    expect(low[0]).toBeGreaterThan(low[2] * 1.5)
    const high = airLight(50).sun
    expect(high[0]).toBeCloseTo(high[2], 5)
  })

  it('suggests a fog top that fills the valleys and leaves the ridges out', () => {
    const top = suggestFogTop(ALPS)
    expect(top).toBeGreaterThan(1200)
    expect(top).toBeLessThan(2000)
    expect(fogTopFits(top, ALPS)).toBe(true)
    expect(fogTopFits(suggestFogTop(FLAT), FLAT)).toBe(true)
  })

  it('rejects heights that would show nothing or bury everything', () => {
    expect(fogTopFits(600, ALPS)).toBe(false)
    expect(fogTopFits(3600, ALPS)).toBe(false)
    expect(fogTopFits(1500, FLAT)).toBe(false)
  })

  it('ranges the slider over the terrain, always including the current height', () => {
    expect(fogSliderRange(ALPS, 1500)).toEqual({ min: 550, max: 3550 })
    expect(fogSliderRange(ALPS, 200).min).toBe(200)
    expect(fogSliderRange(FLAT, 90)).toEqual({ min: 0, max: 350 })
    expect(fogSliderRange(null, 800)).toEqual({ min: 0, max: 3000 })
  })

  it('reads the height range around gaps in the samples', () => {
    expect(heightRange([null, 500, 1200, null])).toEqual({ min: 500, max: 1200 })
    expect(heightRange([null])).toBeNull()
  })
})

describe('air settings', () => {
  it('are off by default and for settings and compositions saved before they existed', () => {
    expect(defaultSettings().air).toMatchObject({ fog: false, haze: false })
    expect(sanitizeSettings({ version: 1 }).air).toEqual(defaultSettings().air)
    const { air: _air, ...old } = defaultShotScene()
    expect(sanitizeShotScene(old).air).toMatchObject({ fog: false, haze: false })
  })

  it('clamp what is out of range', () => {
    expect(sanitizeAir({ source: 'guess', fog: true, fogBase: 9500, fogTop: 1e6, fogCover: 3, fogDensity: 'soup', haze: 'yes', visibility: 0 })).toEqual({
      source: 'forecast',
      fog: true,
      fogBase: 8900,
      fogTop: 9000,
      fogCover: 1,
      fogDensity: 'medium',
      haze: false,
      visibility: 3
    })
  })
})
