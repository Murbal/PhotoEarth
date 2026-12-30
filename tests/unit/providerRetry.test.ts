import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiCheck } from '@shared/types'
import { Engine } from '@renderer/engine/Engine'
import { appState } from '@renderer/store/appStore'

type Provider = 'tiles' | 'terrain' | 'imagery' | 'labels'
const KEYS = { googleApiKey: 'g', cesiumIonToken: 'i' }
const DOWN: ApiCheck = { status: 'error', message: 'down' }

/** The engine's provider handling on its own: no scene, and managers that only count their loads. */
function setup() {
  const load = { tiles: vi.fn(async () => {}), terrain: vi.fn(async () => {}), imagery: vi.fn(async () => {}), labels: vi.fn() }
  const tiles = { tileset: null as object | null, load: load.tiles, unload: vi.fn() }
  const engine = Object.assign(Object.create(Engine.prototype) as object, {
    keys: { googleApiKey: null, cesiumIonToken: null },
    failed: { tiles: false, terrain: false, imagery: false, labels: false },
    tiles,
    terrain: { load: load.terrain },
    imagery: { configure: load.imagery },
    labels: { configure: load.labels },
    placeTiles: { configure: vi.fn() },
    applyMode: vi.fn()
  }) as unknown as Pick<Engine, 'setKeys' | 'retryProviders'> & { reportFailure(key: Provider, title: string, check: ApiCheck): void }
  const loads = () => Object.fromEntries(Object.entries(load).map(([k, fn]) => [k, fn.mock.calls.length]))
  const banner = () => appState().banners.find((b) => b.id === 'tiles')
  return { engine, tiles, loads, banner }
}

describe('loading providers again', () => {
  beforeEach(() => appState().set({ banners: [], tilesetReady: false, disable3dTiles: false }))

  it('loads only what failed, and only on retry', async () => {
    const { engine, loads, banner } = setup()
    await engine.setKeys(KEYS)
    expect(loads()).toEqual({ tiles: 1, terrain: 1, imagery: 1, labels: 0 })
    engine.reportFailure('tiles', '3D Tiles unavailable', DOWN)
    expect(banner()?.title).toBe('3D Tiles unavailable')
    expect(loads().tiles).toBe(1)
    await engine.retryProviders()
    expect(loads()).toEqual({ tiles: 2, terrain: 1, imagery: 1, labels: 0 })
    expect(banner()).toBeUndefined()
    await engine.retryProviders()
    expect(loads().tiles).toBe(2)
  })

  it('leaves the tiles alone when only the Google key changes', async () => {
    const { engine, loads } = setup()
    await engine.setKeys(KEYS)
    engine.reportFailure('tiles', '3D Tiles unavailable', DOWN)
    await engine.setKeys({ ...KEYS, googleApiKey: 'other' })
    expect(loads()).toEqual({ tiles: 1, terrain: 1, imagery: 2, labels: 0 })
  })

  it('retries the place names, which need no key', async () => {
    const { engine, loads } = setup()
    engine.reportFailure('labels', 'Place names unavailable', DOWN)
    await engine.retryProviders()
    expect(loads()).toMatchObject({ labels: 1 })
    await engine.retryProviders()
    expect(loads()).toMatchObject({ labels: 1 })
  })

  it('says the scene is still up when tiles fail later on, and retries it', async () => {
    const { engine, tiles, loads, banner } = setup()
    await engine.setKeys(KEYS)
    tiles.tileset = {}
    appState().set({ tilesetReady: true })
    engine.reportFailure('tiles', '3D Tiles unavailable', DOWN)
    expect(appState().tilesetReady).toBe(true)
    expect(banner()?.title).toBe('Some 3D Tiles couldn’t load')
    expect(tiles.unload).toHaveBeenCalledTimes(1) // for the new key, before the first load
    await engine.retryProviders()
    expect(loads().tiles).toBe(2)
  })
})
