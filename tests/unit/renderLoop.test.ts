import { Event, RequestScheduler, TaskProcessor, type CesiumWidget } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDLE_COOLDOWN_MS, RenderLoop } from '@renderer/engine/RenderLoop'

interface FakeEnv {
  widget: CesiumWidget
  scene: {
    canvas: object
    _renderRequested: boolean
    tweens: { length: number; add: () => void }
    frameState: { afterRender: Array<() => void> }
    globe: {
      show: boolean
      tilesLoaded: boolean
      imageryLayersUpdatedEvent: Event
      terrainProviderChanged: Event
      tileLoadProgressEvent: Event
    }
    primitives: {
      list: Array<{ show?: boolean; tilesLoaded?: boolean }>
      readonly length: number
      get: (i: number) => { show?: boolean; tilesLoaded?: boolean } | undefined
      primitiveAdded: Event
      primitiveRemoved: Event
    }
    camera: {
      setView: () => void
      flyTo: () => void
      flyToBoundingSphere: () => void
      lookAt: () => void
      lookAtTransform: () => void
      look: () => void
      cancelFlight: () => void
    }
    screenSpaceCameraController: { _aggregator: { anyButtonDown: boolean } }
    _picking: { _mostDetailedRayPicks: unknown[] }
    postRender: Event
    renderError: Event
    requestRender: () => void
    sampleHeightMostDetailed: () => Promise<unknown[]>
    clampToHeightMostDetailed: () => Promise<unknown[]>
  }
  clock: { shouldAnimate: boolean }
  resizes: number
  renders: number
  now: number
  stepFrame: (advanceMs?: number) => boolean
  scheduledCount: () => number
}

function createFakeEnv(): FakeEnv {
  let nextId = 1
  const pending = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++
    pending.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    pending.delete(id)
  })

  const list: Array<{ show?: boolean; tilesLoaded?: boolean }> = []
  const scene = {
    canvas: {},
    _renderRequested: false,
    tweens: { length: 0, add: () => undefined },
    frameState: { afterRender: [] as Array<() => void> },
    globe: {
      show: false,
      tilesLoaded: true,
      imageryLayersUpdatedEvent: new Event(),
      terrainProviderChanged: new Event(),
      tileLoadProgressEvent: new Event()
    },
    primitives: {
      list,
      get length() {
        return list.length
      },
      get: (i: number) => list[i],
      primitiveAdded: new Event(),
      primitiveRemoved: new Event()
    },
    camera: {
      setView: () => undefined,
      flyTo: () => undefined,
      flyToBoundingSphere: () => undefined,
      lookAt: () => undefined,
      lookAtTransform: () => undefined,
      look: () => undefined,
      cancelFlight: () => undefined
    },
    screenSpaceCameraController: { _aggregator: { anyButtonDown: false } },
    _picking: { _mostDetailedRayPicks: [] as unknown[] },
    postRender: new Event(),
    renderError: new Event(),
    requestRender() {
      scene._renderRequested = true
    },
    sampleHeightMostDetailed: () => Promise.resolve([]),
    clampToHeightMostDetailed: () => Promise.resolve([])
  }

  const clock = { shouldAnimate: false }
  const env: FakeEnv = {
    widget: null as unknown as CesiumWidget,
    scene,
    clock,
    resizes: 0,
    renders: 0,
    now: 0,
    stepFrame(advanceMs = 16) {
      env.now += advanceMs
      const first = pending.entries().next()
      if (first.done) return false
      const [id, cb] = first.value
      pending.delete(id)
      cb(env.now)
      return true
    },
    scheduledCount: () => pending.size
  }

  env.widget = {
    scene,
    clock,
    isDestroyed: () => false,
    resize: () => {
      env.resizes++
    },
    render: () => {
      env.renders++
      if (scene._renderRequested) {
        scene._renderRequested = false
        scene.postRender.raiseEvent()
      }
    }
  } as unknown as CesiumWidget

  return env
}

describe('RenderLoop', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('runs during the cooldown window and parks rAF once idle', () => {
    const env = createFakeEnv()
    const loop = new RenderLoop(env.widget, { cooldownMs: 100, now: () => env.now })

    expect(loop.running).toBe(true)
    expect(env.stepFrame(50)).toBe(true)
    expect(env.renders).toBe(1)
    expect(loop.running).toBe(true)

    // Reaching cooldownMs with nothing busy stops scheduling further rAFs.
    expect(env.stepFrame(50)).toBe(true)
    expect(env.renders).toBe(2)
    expect(loop.running).toBe(false)
    expect(env.scheduledCount()).toBe(0)
    expect(env.stepFrame(16)).toBe(false)

    loop.destroy()
  })

  it('extends cooldown whenever a frame actually renders (postRender)', () => {
    const env = createFakeEnv()
    const loop = new RenderLoop(env.widget, { cooldownMs: 100, now: () => env.now })

    env.scene._renderRequested = true
    env.stepFrame(80) // renders at t=80 -> postRender extends activeUntil to 180
    expect(loop.running).toBe(true)

    env.stepFrame(80) // t=160 < 180 -> still awake
    expect(loop.running).toBe(true)

    env.stepFrame(30) // t=190 >= 180 -> parks
    expect(loop.running).toBe(false)

    loop.destroy()
  })

  it('wakes immediately on requestRender, camera/tween mutations, and Cesium async events', () => {
    const env = createFakeEnv()
    const loop = new RenderLoop(env.widget, { cooldownMs: 50, now: () => env.now })

    const park = () => {
      while (loop.running) env.stepFrame(60)
      expect(loop.running).toBe(false)
    }

    park()
    env.scene.requestRender()
    expect(loop.running).toBe(true)

    park()
    env.scene.camera.setView()
    expect(loop.running).toBe(true)

    park()
    env.scene.camera.flyTo()
    expect(loop.running).toBe(true)

    park()
    env.scene.tweens.add()
    expect(loop.running).toBe(true)

    park()
    void env.scene.sampleHeightMostDetailed()
    expect(loop.running).toBe(true)

    park()
    RequestScheduler.requestCompletedEvent.raiseEvent()
    expect(loop.running).toBe(true)

    park()
    TaskProcessor.taskCompletedEvent.raiseEvent()
    expect(loop.running).toBe(true)

    park()
    env.scene.globe.imageryLayersUpdatedEvent.raiseEvent()
    expect(loop.running).toBe(true)

    park()
    env.scene.globe.terrainProviderChanged.raiseEvent()
    expect(loop.running).toBe(true)

    park()
    env.scene.globe.tileLoadProgressEvent.raiseEvent(3)
    expect(loop.running).toBe(true)

    park()
    env.scene.primitives.primitiveAdded.raiseEvent()
    expect(loop.running).toBe(true)

    loop.destroy()
  })

  it('stays awake while tweens, tile loads, afterRender callbacks, picks, or buttons are active', () => {
    const env = createFakeEnv()
    const loop = new RenderLoop(env.widget, { cooldownMs: 50, now: () => env.now })

    const assertStaysAwakeThenParks = (activate: () => void, deactivate: () => void) => {
      loop.wake()
      activate()
      env.stepFrame(100) // past cooldown
      expect(loop.running).toBe(true)
      deactivate()
      env.stepFrame(100)
      expect(loop.running).toBe(false)
    }

    assertStaysAwakeThenParks(
      () => (env.scene.tweens.length = 1),
      () => (env.scene.tweens.length = 0)
    )
    assertStaysAwakeThenParks(
      () => (env.clock.shouldAnimate = true),
      () => (env.clock.shouldAnimate = false)
    )
    assertStaysAwakeThenParks(
      () => env.scene.frameState.afterRender.push(() => undefined),
      () => (env.scene.frameState.afterRender.length = 0)
    )
    assertStaysAwakeThenParks(
      () => {
        env.scene.globe.show = true
        env.scene.globe.tilesLoaded = false
      },
      () => (env.scene.globe.tilesLoaded = true)
    )
    assertStaysAwakeThenParks(
      () => env.scene.primitives.list.push({ show: true, tilesLoaded: false }),
      () => (env.scene.primitives.list[0].tilesLoaded = true)
    )
    assertStaysAwakeThenParks(
      () => (env.scene.screenSpaceCameraController._aggregator.anyButtonDown = true),
      () => (env.scene.screenSpaceCameraController._aggregator.anyButtonDown = false)
    )
    assertStaysAwakeThenParks(
      () => env.scene._picking._mostDetailedRayPicks.push({}),
      () => (env.scene._picking._mostDetailedRayPicks.length = 0)
    )

    loop.destroy()
  })

  it('reports once that it has stopped, for a render error or a lost graphics context', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = createFakeEnv()
    const onHalt = vi.fn()
    const failed = new RenderLoop(env.widget, { now: () => env.now, onHalt })
    const error = new Error('shader')
    env.scene.renderError.raiseEvent(env.scene, error)
    env.scene.renderError.raiseEvent(env.scene, new Error('again'))
    expect(onHalt.mock.calls).toEqual([[error]])
    failed.destroy()

    const lost = createFakeEnv()
    const canvas = new EventTarget()
    lost.scene.canvas = canvas
    const onLost = vi.fn()
    const loop = new RenderLoop(lost.widget, { now: () => lost.now, onHalt: onLost })
    canvas.dispatchEvent(new globalThis.Event('webglcontextlost'))
    expect(onLost).toHaveBeenCalledOnce()
    expect(loop.running).toBe(false)
    loop.destroy()
  })

  it('halts on scene.renderError and restores wrapped methods on destroy', () => {
    const env = createFakeEnv()
    const origRequestRender = env.scene.requestRender
    const origSetView = env.scene.camera.setView
    const loop = new RenderLoop(env.widget, { cooldownMs: IDLE_COOLDOWN_MS, now: () => env.now })

    expect(env.scene.requestRender).not.toBe(origRequestRender)
    env.scene.renderError.raiseEvent()
    expect(loop.running).toBe(false)
    env.scene.requestRender()
    expect(loop.running).toBe(false)

    loop.destroy()
    expect(env.scene.requestRender).toBe(origRequestRender)
    expect(env.scene.camera.setView).toBe(origSetView)
  })
})
