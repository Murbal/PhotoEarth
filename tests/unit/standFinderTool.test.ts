import type { CesiumWidget } from 'cesium'
import { afterEach, expect, it, vi } from 'vitest'
import { StandFinder } from '@renderer/engine/StandFinder'
import { appState } from '@renderer/store/appStore'

afterEach(() => vi.unstubAllGlobals())

it('drops the spots of the previous date as soon as a new search is due', () => {
  vi.stubGlobal('window', globalThis)
  const finder = new StandFinder({ scene: {}, entities: {} } as unknown as CesiumWidget, () => null)
  appState().patchAlignment({ open: true, subject: { longitude: 7.9, latitude: 46.5, groundHeight: 500 } as never })
  appState().patchStand({ on: true })
  appState().patchStand({ status: 'ready', spots: [{ longitude: 7.8, latitude: 46.5 }] as never })
  appState().patchSim({ date: '2027-03-01' })
  expect(appState().alignment.stand).toMatchObject({ status: 'loading', spots: [] })
  finder.destroy()
})
