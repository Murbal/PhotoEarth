import { type Billboard, BillboardCollection, Cartesian2, Cartesian3, Ellipsoid, Event, SceneTransforms, type Ray, type Scene } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlaceTile, Result } from '@shared/types'
import { PlaceLabels } from '@renderer/engine/PlaceLabels'
import { appState } from '@renderer/store/appStore'

/** Ellipsoidal height of the loaded ground; null: nothing loaded. */
let ground: number | null = null

vi.mock('@renderer/engine/util', async (original) => ({
  ...(await original<typeof import('@renderer/engine/util')>()),
  // Straight down for anchors; sight lines are never blocked.
  raycastSurface: (_scene: Scene, ray: Ray) => {
    const c = Ellipsoid.WGS84.cartesianToCartographic(ray.origin)
    const down = Cartesian3.dot(Cartesian3.normalize(ray.origin, new Cartesian3()), ray.direction) < -0.99
    return ground !== null && down && Math.abs(c.height - 10000) < 1 ? Cartesian3.fromRadians(c.longitude, c.latitude, ground) : undefined
  }
}))

const TOWN = { id: '1', name: 'Aybastı', kind: 'town', location: { latitude: 40.687, longitude: 37.4 }, rank: 12, elevation: null }

function setup() {
  const eye = Cartesian3.fromDegrees(37.4, 40.65, 5000)
  const scene = {
    postRender: new Event(),
    primitives: { add: () => {}, remove: () => {} },
    requestRender: () => {},
    ellipsoid: Ellipsoid.WGS84,
    canvas: { clientWidth: 1000, clientHeight: 800 },
    camera: {
      positionWC: eye,
      positionCartographic: Ellipsoid.WGS84.cartesianToCartographic(eye),
      directionWC: Cartesian3.normalize(Cartesian3.subtract(Cartesian3.fromDegrees(37.4, 40.687, 700), eye, new Cartesian3()), new Cartesian3())
    }
  } as unknown as Scene
  const load = async (): Promise<Result<PlaceTile>> => ({ ok: true, data: { places: [TOWN], attribution: '' } as unknown as PlaceTile })
  const labels = new PlaceLabels(scene, { onError: () => {}, onReady: () => {} }, load)
  labels.configure('https://a.example/planet', true)
  const entry = () => (labels as unknown as { sorted: Array<{ label: { show: boolean } | null; anchor: Cartesian3 | null }> }).sorted[0]
  return {
    labels,
    shown: () => entry().label?.show === true,
    anchorHeight: () => {
      const { anchor } = entry()
      return anchor && Math.round(Ellipsoid.WGS84.cartesianToCartographic(anchor).height)
    }
  }
}

describe('place name anchors', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    // Images need a canvas.
    vi.spyOn(BillboardCollection.prototype, 'add').mockImplementation((options) => ({ ...options, setImage: () => {} }) as unknown as Billboard)
    // Only ground near its real height is in the picture.
    vi.spyOn(SceneTransforms, 'worldToWindowCoordinates').mockImplementation((_scene, position, result = new Cartesian2()) => {
      const { height } = Ellipsoid.WGS84.cartesianToCartographic(position)
      return Cartesian2.fromElements(500, 400 + (700 - height) / 2, result)
    })
    appState().set({
      target: { latitude: 40.687, longitude: 37.4, height: 0 },
      camera: { latitude: 40.65, longitude: 37.4, height: 5000, heightAgl: 4300, heightMsl: 5000, heading: 0, pitch: -45, roll: 0 }
    } as never)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('ignores the coarsest tiles, which cut kilometres below the ground', async () => {
    ground = -15900
    const t = setup()
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.anchorHeight()).toBeNull()
    expect(t.shown()).toBe(false)
    ground = 700
    t.labels.refresh()
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.anchorHeight()).toBe(700)
    expect(t.shown()).toBe(true)
  })

  it('corrects an anchor that put the name off screen', async () => {
    ground = -900
    const t = setup()
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.anchorHeight()).toBe(-900)
    expect(t.shown()).toBe(false)
    ground = 700
    t.labels.refresh()
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.anchorHeight()).toBe(700)
    expect(t.shown()).toBe(true)
  })
})
