import { Event, type Scene } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlaceTile, Result } from '@shared/types'
import { PlaceLabels } from '@renderer/engine/PlaceLabels'
import type { TileCoord } from '@renderer/lib/placeLabels'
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
  const sent: TileCoord[] = []
  const answers: Array<(r: Result<PlaceTile>) => void> = []
  const load = (tile: TileCoord) => {
    sent.push(tile)
    return new Promise<Result<PlaceTile>>((resolve) => answers.push(resolve))
  }
  const labels = new PlaceLabels(scene, { onError: () => {}, onReady: () => {} }, load)
  const answer = async (result: Result<PlaceTile> = { ok: true, data: { places: [], attribution: '' } }) => {
    answers.splice(0).forEach((resolve) => resolve(result))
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
    labels.configure('https://a.example/planet', true)
    expect(sent).toHaveLength(4)
    labels.configure('https://a.example/planet', false)
    await answer()
    expect(sent).toHaveLength(4)
    labels.configure('https://a.example/planet', true)
    expect(sent).toHaveLength(8)
  })

  it('stops waiting for the per-minute limit when turned off', async () => {
    const { labels, sent, answer } = setup()
    labels.configure('https://a.example/planet', true)
    // Keep moving to new places until the limit holds requests back.
    for (let i = 0, before = -1; sent.length !== before && i < 100; i++) {
      before = sent.length
      look(40 + i * 0.5, 7.9)
      labels.configure('https://a.example/planet', true)
      await answer()
    }
    const held = sent.length
    labels.configure('https://a.example/planet', false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sent).toHaveLength(held)
  })

  it('drops the tiles of a view already left', async () => {
    const { labels, sent, answer } = setup()
    labels.configure('https://a.example/planet', true)
    look(-33.9, 18.4)
    labels.onMoveEnd()
    await vi.advanceTimersByTimeAsync(1000)
    const before = sent.length
    for (let i = 0; i < 30; i++) await answer()
    expect(sent.length).toBeGreaterThan(before)
    // Southern hemisphere: the lower half of the tile grid.
    expect(sent.slice(before).every((t) => t.y >= 2 ** (t.z - 1))).toBe(true)
  })

  it('looks again for what the view needs once the ground has loaded', async () => {
    const { labels, sent, answer } = setup()
    // The view's center on a coarse tile, far from the real one.
    look(46.9, 7.9)
    labels.configure('https://a.example/planet', true)
    for (let i = 0; i < 5; i++) await answer()
    const before = sent.length
    look(46.5, 7.9)
    labels.refresh()
    for (let i = 0; i < 5; i++) await answer()
    const after = sent.length
    expect(after).toBeGreaterThan(before)
    labels.refresh()
    expect(sent).toHaveLength(after)
  })

  it('stops at an error only the user can fix, until they retry', async () => {
    const { labels, sent, answer } = setup()
    labels.configure('https://a.example/planet', true)
    await answer({ ok: false, error: { status: 'forbidden', message: '' } })
    labels.configure('https://a.example/planet', true)
    expect(sent).toHaveLength(4)
    labels.configure('https://a.example/planet', true, true)
    expect(sent).toHaveLength(8)
  })
})
