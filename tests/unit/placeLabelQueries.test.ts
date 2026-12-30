import { Event, type Scene } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NearbyPlace, NearbyRequest, Result } from '@shared/types'
import { PlaceLabels } from '@renderer/engine/PlaceLabels'
import { appState } from '@renderer/store/appStore'

/** Looks at a spot from close up. */
function look(latitude: number, longitude: number): void {
  appState().set({
    target: { latitude, longitude, height: 0 },
    camera: { latitude, longitude, height: 800, heightAgl: 800, heightMsl: 800, heading: 0, pitch: -60, roll: 0 }
  } as never)
}

function setup() {
  const scene = {
    postRender: new Event(),
    primitives: { add: () => {}, remove: () => {} },
    requestRender: () => {}
  } as unknown as Scene
  const sent: NearbyRequest[] = []
  const answers: Array<(r: Result<NearbyPlace[]>) => void> = []
  const request = (req: unknown) => {
    sent.push(req as NearbyRequest)
    return new Promise<Result<NearbyPlace[]>>((resolve) => answers.push(resolve))
  }
  const labels = new PlaceLabels(scene, { onError: () => {}, onReady: () => {} }, { nearby: request, cities: request })
  const answer = async () => {
    answers.splice(0).forEach((resolve) => resolve({ ok: true, data: [] }))
    await vi.advanceTimersByTimeAsync(0)
  }
  return { labels, sent, answer }
}

describe('place name requests', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    look(46.5, 7.9)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('stops when turned off', async () => {
    const { labels, sent, answer } = setup()
    labels.configure('key', true)
    expect(sent).toHaveLength(2)
    labels.configure('key', false)
    await answer()
    expect(sent).toHaveLength(2)
    labels.configure('key', true)
    expect(sent).toHaveLength(4)
  })

  it('stops waiting for the per-minute limit when turned off', async () => {
    const { labels, sent, answer } = setup()
    labels.configure('key', true)
    // Keep moving to new places until the limit holds requests back.
    for (let i = 0, before = -1; sent.length !== before && i < 100; i++) {
      before = sent.length
      look(40 + i * 0.5, 7.9)
      labels.configure('key', true)
      await answer()
    }
    const held = sent.length
    labels.configure('key', false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sent).toHaveLength(held)
  })

  it('drops the cells of a view already left', async () => {
    const { labels, sent, answer } = setup()
    labels.configure('key', true)
    look(-33.9, 18.4)
    labels.onMoveEnd()
    await vi.advanceTimersByTimeAsync(1000)
    const before = sent.length
    for (let i = 0; i < 30; i++) await answer()
    expect(sent.length).toBeGreaterThan(before)
    const latitudes = sent.slice(before).map((r) => r.center?.latitude ?? (r as unknown as { south: number }).south)
    expect(latitudes.every((lat) => lat < 0)).toBe(true)
  })
})
