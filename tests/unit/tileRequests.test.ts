import { Cesium3DTile, Event, RequestScheduler, type Scene } from 'cesium'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installTileRequests, loadPriority, PARALLEL_REQUESTS, RequestBudget, type RequestedTile } from '@renderer/engine/TileRequests'

const tile = (error: number, parent?: RequestedTile, more: Partial<RequestedTile> = {}): RequestedTile => ({
  parent,
  hasRenderableContent: true,
  _screenSpaceError: error,
  _foveatedFactor: 0,
  ...more
})

describe('load order of 3D tiles', () => {
  it('loads what blocks the coarsest part of the picture first, also toward the edge', () => {
    const coarse = tile(400)
    const fine = tile(20, coarse)
    const edge = loadPriority(tile(200, coarse, { _foveatedFactor: 0.3 }))
    const middle = loadPriority(tile(10, fine))
    expect(edge).toBeLessThan(middle)
  })

  it('prefers the middle of the view among equals', () => {
    const parent = tile(50)
    expect(loadPriority(tile(25, parent))).toBeLessThan(loadPriority(tile(25, parent, { _foveatedFactor: 0.2 })))
  })

  it('looks past tiles that only hold a tile list to the drawn tile that waits', () => {
    const drawn = tile(300)
    const list = tile(5, drawn, { hasRenderableContent: false })
    expect(loadPriority(tile(5, list))).toBe(loadPriority(tile(5, drawn)))
  })

  it('puts tile lists ahead of their siblings', () => {
    const parent = tile(50)
    const content = loadPriority(tile(25, parent, { _contentUri: '/v1/3dtiles/a.glb?session=x' }))
    expect(loadPriority(tile(25, parent, { _contentUri: '/v1/3dtiles/a.json?session=x' }))).toBeLessThan(content)
  })

  it('loads a flight’s destination as seen in motion, then the view on the way, then the rest of it', () => {
    const coarse = loadPriority(tile(8, tile(16), { _foveatedFactor: 0.3 }), 12)
    const view = [tile(1e9, tile(1e9)), tile(1, tile(2), { _foveatedFactor: 0.3 })].map((t) => loadPriority(t))
    const detail = loadPriority(tile(4, tile(8)), 12)
    const outside = { _visible: false }
    expect(coarse).toBeLessThan(Math.min(...view))
    expect(loadPriority(tile(8, tile(16), outside), 12, true)).toBeLessThan(Math.min(...view))
    expect(detail).toBeGreaterThan(Math.max(...view))
    expect(loadPriority(tile(4, tile(8), outside), 12, true)).toBeGreaterThan(detail)
  })

  it('gives tiles without a usable error a finite priority', () => {
    for (const t of [tile(0), tile(0, tile(0)), tile(1, tile(Infinity))]) expect(Number.isFinite(loadPriority(t))).toBe(true)
  })
})

describe('tiles outside the view', () => {
  it('come after everything in view, but only when the picture doesn’t wait for them', () => {
    const outside = tile(200, tile(400), { _visible: false })
    const fine = tile(10, tile(12), { _visible: true, _foveatedFactor: 0.3 })
    expect(loadPriority(outside, undefined, true)).toBeGreaterThan(loadPriority(fine, undefined, true))
    expect(loadPriority(outside)).toBeLessThan(loadPriority(fine))
  })

  it('and so do tiles that a ridge hides', () => {
    const parent = tile(400)
    const hidden = tile(200, parent, { _visible: true, peHidden: true })
    const outside = tile(200, parent, { _visible: false })
    expect(loadPriority(hidden, undefined, true)).toBe(loadPriority(outside, undefined, true))
  })
})

describe('request budget', () => {
  it('gets back what the cache answered, up to a full budget', () => {
    const budget = new RequestBudget(10, 0)
    for (let i = 0; i < 4; i++) budget.spend()
    budget.refund()
    expect(budget.available(0)).toBe(7)
    for (let i = 0; i < 9; i++) budget.refund()
    expect(budget.available(0)).toBe(10)
  })

  it('never lets a minute exceed Google’s 12,000 requests, however greedy the camera is', () => {
    const budget = new RequestBudget()
    const sent: number[] = []
    for (let now = 0; now < 240_000; now += 8) {
      // Idle for a while in between, so that the budget fills up again.
      if (now > 90_000 && now < 130_000) continue
      for (let n = Math.min(4, budget.available(now)); n > 0; n--) {
        budget.spend()
        sent.push(now)
      }
    }
    let most = 0
    for (let from = 0, to = 0; to < sent.length; to++) {
      while (sent[to] - sent[from] >= 60_000) from++
      most = Math.max(most, to - from + 1)
    }
    expect(most).toBeLessThan(12_000)
    expect(most).toBeGreaterThan(11_000)
  })

  it('lets a whole first visit through at once', () => {
    expect(new RequestBudget().available(0)).toBeGreaterThanOrEqual(2600)
  })
})

describe('requests per frame', () => {
  const preUpdate = new Event()
  const postRender = new Event()
  const original = vi.fn(function (this: { name: string }) {
    return Promise.resolve()
  })
  let left = 1000
  const budget = { available: () => left, spend: vi.fn() } as unknown as RequestBudget
  const proto = Cesium3DTile.prototype as unknown as { requestContent: () => unknown; updatePriority: () => void }
  const active = vi.spyOn(RequestScheduler, 'numberOfActiveRequestsByServer')
  const statistics = { numberOfAttemptedRequests: 0 }
  const update = vi.spyOn(RequestScheduler, 'update').mockImplementation(() => {})
  const tileset = { _pass: 0, statistics, requestTile: (t: { requestContent(): unknown }) => void t.requestContent() }
  const wanted = (more = {}) => {
    const tile = Object.assign(Object.create(proto) as { requestContent(): unknown }, { _tileset: tileset, isDestroyed: () => false, ...more })
    return Object.defineProperty(tile, 'contentUnloaded', { value: true })
  }

  // The tile's own getters read its URL.
  Object.defineProperty(proto, '_serverKey', { value: 'tiles.test:443', configurable: true })
  proto.requestContent = original
  const camera: { _currentFlight?: object } = {}
  installTileRequests({ preUpdate, postRender, camera } as unknown as Scene, budget)

  const ask = (n: number) => {
    for (let i = 0; i < n; i++) wanted({ hasEmptyContent: false }).requestContent()
  }

  beforeEach(() => {
    original.mockClear()
    statistics.numberOfAttemptedRequests = 0
    left = 1000
    active.mockReturnValue(0)
    preUpdate.raiseEvent()
  })

  it('prepares only as many as there are free slots, and counts the rest as still wanted', () => {
    active.mockReturnValue(PARALLEL_REQUESTS - 5)
    ask(300)
    expect(original).toHaveBeenCalledTimes(5)
    expect(statistics.numberOfAttemptedRequests).toBe(295)
    preUpdate.raiseEvent()
    ask(300)
    expect(original).toHaveBeenCalledTimes(10)
  })

  it('sends the next tile as soon as an answer arrives, without waiting for a frame', async () => {
    active.mockReturnValue(PARALLEL_REQUESTS - 1)
    ask(3)
    expect(original).toHaveBeenCalledTimes(1)
    postRender.raiseEvent()
    update.mockClear()
    // Two answers in one go: both slots are filled once, in one pass.
    active.mockReturnValue(PARALLEL_REQUESTS - 2)
    RequestScheduler.requestCompletedEvent.raiseEvent()
    RequestScheduler.requestCompletedEvent.raiseEvent()
    await Promise.resolve()
    expect(original).toHaveBeenCalledTimes(3)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('forgets waiting tiles once a frame doesn’t ask for any', async () => {
    active.mockReturnValue(PARALLEL_REQUESTS)
    ask(3)
    postRender.raiseEvent()
    preUpdate.raiseEvent()
    postRender.raiseEvent()
    active.mockReturnValue(0)
    RequestScheduler.requestCompletedEvent.raiseEvent()
    await Promise.resolve()
    expect(original).not.toHaveBeenCalled()
  })

  it('keeps a flight’s destination first between two looks at it', async () => {
    camera._currentFlight = {}
    active.mockReturnValue(PARALLEL_REQUESTS)
    tileset._pass = 4
    const sent: string[] = []
    original.mockImplementation(function (this: { name: string }) {
      sent.push(this.name)
      return Promise.resolve()
    })
    for (const name of ['d1', 'd2', 'd3']) wanted({ name, _priority: -45 }).requestContent()
    wanted({ name: 'detail', _priority: 16 }).requestContent()
    tileset._pass = 0
    wanted({ name: 'v0' }).requestContent()
    postRender.raiseEvent()
    // Frames without the preload pass: only the view asks.
    for (const name of ['v1', 'v2']) {
      preUpdate.raiseEvent()
      active.mockReturnValue(PARALLEL_REQUESTS - 1)
      wanted({ name }).requestContent()
      postRender.raiseEvent()
    }
    expect(sent).toEqual(['d1', 'd2'])
    active.mockReturnValue(PARALLEL_REQUESTS - 5)
    RequestScheduler.requestCompletedEvent.raiseEvent()
    await Promise.resolve()
    expect(sent).toEqual(['d1', 'd2', 'd3', 'v2'])
    // The destination's full detail leaves slots free for what the view may need next.
    active.mockReturnValue(10)
    RequestScheduler.requestCompletedEvent.raiseEvent()
    await Promise.resolve()
    expect(sent).toEqual(['d1', 'd2', 'd3', 'v2', 'detail'])

    // Landed: what the destination still needed is now the view's to ask for.
    preUpdate.raiseEvent()
    active.mockReturnValue(PARALLEL_REQUESTS)
    tileset._pass = 4
    wanted({ name: 'd4' }).requestContent()
    tileset._pass = 0
    camera._currentFlight = undefined
    active.mockReturnValue(0)
    postRender.raiseEvent()
    expect(sent).not.toContain('d4')
  })

  it('holds back when the budget is used up', () => {
    left = 2
    ask(10)
    expect(original).toHaveBeenCalledTimes(2)
  })

  it('doesn’t count tiles without content', () => {
    wanted({ hasEmptyContent: true }).requestContent()
    expect(original).not.toHaveBeenCalled()
    expect(statistics.numberOfAttemptedRequests).toBe(0)
  })

  it('raises Cesium’s limits for the tile server', () => {
    ask(1)
    expect(RequestScheduler.requestsByServer['tiles.test:443']).toBe(PARALLEL_REQUESTS)
    expect(RequestScheduler.priorityHeapLength).toBe(PARALLEL_REQUESTS)
  })
})
