import { Cartesian2, Cartesian4, Cesium3DTileset, Event, IonResource, type Scene } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiCheck } from '@shared/types'
import { tileCacheBytes, TilesetManager } from '@renderer/engine/TilesetManager'

const fakeTileset = () => ({ loadProgress: new Event(), tileFailed: new Event() }) as unknown as Cesium3DTileset

function setup() {
  const shown: unknown[] = []
  const camera: { _currentFlight?: object } = {}
  const scene = {
    camera,
    preUpdate: new Event(),
    postRender: new Event(),
    primitives: { add: (p: unknown) => shown.push(p), remove: (p: unknown) => shown.splice(shown.indexOf(p), 1) }
  } as unknown as Scene
  const errors: ApiCheck[] = []
  const onReady = vi.fn()
  const events = { onError: (c: ApiCheck) => void errors.push(c), onReady, onProgress: () => {} }
  // Enough of the four bindings for the shader to be built.
  const vec = () => new Cartesian4()
  const levels = [{ rect: vec() }, { rect: vec() }]
  const binding = { rects: [vec(), vec(), vec()], params: vec(), rect: vec(), style: vec(), exaggeration: new Cartesian2(), levels } as never
  const manager = new TilesetManager(scene, events, binding, binding, binding, binding)
  const fail = (message = 'Request has failed.', tileset = manager.tileset!) => tileset.tileFailed.raiseEvent({ message })
  return { manager, camera, preUpdate: scene.preUpdate, shown, errors, onReady, fail }
}

describe('tile memory', () => {
  it('keeps several views only on computers with plenty of memory', () => {
    expect(tileCacheBytes(32)).toBe(2.5 * 1024 ** 3)
    expect(tileCacheBytes(8)).toBe(1.5 * 1024 ** 3)
    expect(tileCacheBytes(undefined)).toBe(1.5 * 1024 ** 3)
  })
})

describe('TilesetManager', () => {
  it('tells the flight preload the detail at rest, and waits for tiles outside the view only in motion', async () => {
    const { manager, camera, preUpdate } = setup()
    manager.setScreenSpaceError(6)
    await manager.load('token')
    const tileset = manager.tileset as unknown as Record<string, unknown>
    expect(tileset).toMatchObject({ maximumScreenSpaceError: 6, restingScreenSpaceError: 6, waitForOffScreenTiles: false })
    manager.setMoving(true)
    expect(tileset).toMatchObject({ maximumScreenSpaceError: 9, restingScreenSpaceError: 6, waitForOffScreenTiles: true })
    // Flights know where they are going.
    camera._currentFlight = {}
    preUpdate.raiseEvent()
    expect(tileset).toMatchObject({ waitForOffScreenTiles: false })
    camera._currentFlight = undefined
    preUpdate.raiseEvent()
    expect(tileset).toMatchObject({ waitForOffScreenTiles: false })
    manager.setMoving(false)
    expect(tileset).toMatchObject({ maximumScreenSpaceError: 6, waitForOffScreenTiles: false })
    manager.setMoving(true)
    expect(tileset).toMatchObject({ waitForOffScreenTiles: true })
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { onLine: true })
    vi.spyOn(IonResource, 'fromAssetId').mockResolvedValue({} as IonResource)
    vi.spyOn(Cesium3DTileset, 'fromUrl').mockImplementation(async () => fakeTileset())
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('does not add scattered tile failures up to an outage', async () => {
    const { manager, errors, fail } = setup()
    await manager.load('token')
    for (let i = 0; i < 50; i++) {
      fail()
      vi.advanceTimersByTime(10_000)
    }
    expect(errors).toEqual([])
  })

  it('reports an outage once and keeps the scene', async () => {
    const { manager, shown, errors, fail } = setup()
    await manager.load('token')
    for (let i = 0; i < 20; i++) fail()
    expect(errors.map((e) => e.status)).toEqual(['error'])
    fail('Request has failed. Status Code: 403')
    fail('Request has failed. Status Code: 403')
    expect(errors.map((e) => e.status)).toEqual(['error', 'forbidden'])
    expect(shown).toEqual([manager.tileset])
    expect(IonResource.fromAssetId).toHaveBeenCalledTimes(1)
  })

  it('keeps the old scene while loading again, and when that fails', async () => {
    const { manager, shown, errors, onReady, fail } = setup()
    await manager.load('token')
    const old = manager.tileset!
    fail('Status Code: 429')
    vi.mocked(IonResource.fromAssetId).mockRejectedValueOnce(new Error('offline'))
    const failing = manager.load('token')
    fail('Status Code: 401', old)
    await failing
    expect(errors.map((e) => e.status)).toEqual(['quota', 'error'])
    expect(shown).toEqual([old])

    await manager.load('token')
    expect(shown).toEqual([manager.tileset])
    expect(manager.tileset).not.toBe(old)
    expect(onReady).toHaveBeenCalledTimes(2)
    // A new outage in the new scene is reported again.
    fail('Status Code: 429')
    expect(errors).toHaveLength(3)
  })

  it('drops a load under way when the token is removed', async () => {
    const { manager, shown, onReady } = setup()
    const loading = manager.load('token')
    manager.unload()
    await loading
    expect(shown).toEqual([])
    expect(onReady).not.toHaveBeenCalled()
  })
})
