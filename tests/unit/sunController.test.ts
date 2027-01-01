import type { CesiumWidget } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SunController } from '@renderer/engine/SunController'
import type { TilesetManager } from '@renderer/engine/TilesetManager'
import { appState } from '@renderer/store/appStore'

const ZURICH = { longitude: 8.54, latitude: 47.37, height: 450 }
const NEW_YORK = { longitude: -74, latitude: 40.71, height: 10 }

describe('the simulated time at launch', () => {
  let sun: SunController

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 6, 1, 22, 30), toFake: ['Date'] })
    appState().set({ target: null })
    appState().patchSim({ date: '2026-07-01', minutes: 22 * 60 + 30, timeZone: 'UTC' })
    const scene = { shadowMap: {}, globe: {}, atmosphere: {}, requestRender: () => undefined }
    const tiles = { setDaylight: () => undefined, setLightPreview: () => undefined, setShadows: () => undefined }
    sun = new SunController({ scene, clock: {} } as unknown as CesiumWidget, tiles as unknown as TilesetManager)
  })

  afterEach(() => {
    sun.destroy()
    vi.useRealTimers()
  })

  it('is now in the zone of the first target, and keeps the local time in later zones', () => {
    appState().set({ target: ZURICH })
    expect(appState().sim).toMatchObject({ date: '2026-07-02', minutes: 30, timeZone: 'Europe/Zurich' })
    expect(sun.utc).toBe(Date.now())

    appState().set({ target: NEW_YORK })
    expect(appState().sim).toMatchObject({ date: '2026-07-02', minutes: 30, timeZone: 'America/New_York' })
  })

  it('stays as set before the first target', () => {
    sun.setInstant(Date.UTC(2026, 0, 5, 7, 0), 'Europe/Zurich')
    appState().set({ target: ZURICH })
    expect(appState().sim).toMatchObject({ date: '2026-01-05', minutes: 8 * 60, timeZone: 'Europe/Zurich' })
  })
})
