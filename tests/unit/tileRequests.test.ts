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
    const edge = loadPriority(tile(200, coarse, { _foveatedFactor: 0.3 }), false)
    const middle = loadPriority(tile(10, fine), false)
    expect(edge).toBeLessThan(middle)
  })

  it('prefers the middle of the view among equals', () => {
    const parent = tile(50)
    expect(loadPriority(tile(25, parent), false)).toBeLessThan(loadPriority(tile(25, parent, { _foveatedFactor: 0.2 }), false))
  })

  it('looks past tiles that only hold a tile list to the drawn tile that waits', () => {
    const drawn = tile(300)
    const list = tile(5, drawn, { hasRenderableContent: false })
    expect(loadPriority(tile(5, list), false)).toBe(loadPriority(tile(5, drawn), false))
  })

  it('puts tile lists ahead of their siblings, and a flight’s destination ahead of everything', () => {
    const parent = tile(50)
    const content = loadPriority(tile(25, parent, { _contentUri: '/v1/3dtiles/a.glb?session=x' }), false)
    expect(loadPriority(tile(25, parent, { _contentUri: '/v1/3dtiles/a.json?session=x' }), false)).toBeLessThan(content)
    expect(loadPriority(tile(1, tile(1e-3, parent)), true)).toBeLessThan(loadPriority(tile(1e9, tile(1e9)), false))
  })

  it('gives tiles without a usable error a finite priority', () => {
    for (const t of [tile(0), tile(0, tile(0)), tile(1, tile(Infinity))]) expect(Number.isFinite(loadPriority(t, false))).toBe(true)
  })
})

describe('request budget', () => {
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
  const original = vi.fn(() => Promise.resolve())
  let left = 1000
  const budget = { available: () => left, spend: vi.fn() } as unknown as RequestBudget
  const proto = Cesium3DTile.prototype as unknown as { requestContent: () => unknown; updatePriority: () => void }
  const active = vi.spyOn(RequestScheduler, 'numberOfActiveRequestsByServer')
  const statistics = { numberOfAttemptedRequests: 0 }
  const wanted = (more = {}) => Object.assign(Object.create(proto) as { requestContent(): unknown }, { _tileset: { _pass: 0, statistics }, ...more })

  // The tile's own getters read its URL.
  Object.defineProperty(proto, '_serverKey', { value: 'tiles.test:443', configurable: true })
  proto.requestContent = original
  installTileRequests({ preUpdate, camera: {} } as unknown as Scene, budget)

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
