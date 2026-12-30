import { Event, type Scene } from 'cesium'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContentGate } from '@renderer/engine/ContentGate'

function fakeScene(): { scene: Scene; frame: (ms?: number) => void } {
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
    }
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

  it('hands out one turn per rendered frame while the camera moves, then the rest on stopping', async () => {
    const { scene, frame } = fakeScene()
    const gate = new ContentGate(scene)
    gate.setMoving(true)
    let done = 0
    for (let i = 0; i < 4; i++) void gate.acquire().then(() => done++)
    await settled()
    expect(done).toBe(0)
    frame()
    await settled()
    expect(done).toBe(1)
    frame()
    await settled()
    expect(done).toBe(2)
    gate.setMoving(false)
    await settled()
    expect(done).toBe(4)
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
