import { Event, type Scene } from 'cesium'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContentGate } from '@renderer/engine/ContentGate'

function fakeScene(): { scene: Scene; frame: (ms?: number) => void; work: (ms: number) => void } {
  const preUpdate = new Event()
  const postRender = new Event()
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  return {
    scene: { preUpdate, postRender } as unknown as Scene,
    frame: (ms = 1) => {
      preUpdate.raiseEvent()
      now += ms
      postRender.raiseEvent()
    },
    work: (ms) => (now += ms)
  }
}

afterEach(() => vi.restoreAllMocks())

const settled = () => new Promise((r) => setTimeout(r, 0))

describe('tile content turns', () => {
  it('lets everything through at once while the camera rests', async () => {
    const { scene } = fakeScene()
    const gate = new ContentGate(scene)
    let done = 0
    for (let i = 0; i < 5; i++) void gate.acquire().then(() => done++)
    await settled()
    expect(done).toBe(5)
  })

  it('creates two per frame while the camera moves, and many more once it rests', async () => {
    const { scene, frame } = fakeScene()
    const gate = new ContentGate(scene, (run) => void setTimeout(run, 0))
    gate.setMoving(true)
    let done = 0
    for (let i = 0; i < 59; i++) void gate.acquire().then(() => done++)
    await settled()
    expect(done).toBe(0)
    for (const expected of [2, 4]) {
      frame()
      for (let i = 0; i < 6; i++) await settled()
      expect(done).toBe(expected)
    }
    gate.setMoving(false)
    // One that arrives now doesn't overtake those that wait.
    void gate.acquire().then(() => done++)
    for (const expected of [44, 60]) {
      frame()
      await settled()
      expect(done).toBe(expected)
    }
  })

  it('leaves the second one for later if the first took up the frame', async () => {
    const { scene, frame, work } = fakeScene()
    const gate = new ContentGate(scene, (run) => void setTimeout(run, 0))
    gate.setMoving(true)
    let done = 0
    for (let i = 0; i < 4; i++) void gate.acquire().then(() => (done++, work(5)))
    for (const expected of [1, 2]) {
      frame()
      for (let i = 0; i < 6; i++) await settled()
      expect(done).toBe(expected)
    }
  })

  it('creates tiles in the order they are wanted in by then', async () => {
    const { scene, frame, work } = fakeScene()
    const gate = new ContentGate(scene)
    gate.setMoving(true)
    const order: string[] = []
    const tiles = { a: { _priority: 1 }, b: { _priority: 2 }, c: { _priority: -3 } }
    for (const [name, tile] of Object.entries(tiles)) void gate.acquire(tile).then(() => (order.push(name), work(9)))
    tiles.b._priority = -1
    for (let i = 0; i < 3; i++) {
      frame()
      await settled()
    }
    expect(order).toEqual(['c', 'b', 'a'])
  })

  it('passes over frames that took long, but never more than three in a row', async () => {
    const { scene, frame } = fakeScene()
    const gate = new ContentGate(scene)
    gate.setMoving(true)
    let done = 0
    for (let i = 0; i < 4; i++) void gate.acquire().then(() => done++)
    const after: number[] = []
    for (let i = 0; i < 8; i++) {
      frame(7)
      await settled()
      after.push(done)
    }
    expect(after).toEqual([0, 0, 0, 1, 1, 1, 1, 2])
  })
})
