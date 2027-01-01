import type { CreditDisplay, Scene } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WEATHER_MODELS, type WeatherGridRequest, type WeatherGridResult } from '@shared/weatherGrid'
import type { WeatherSource } from '@renderer/engine/WeatherLayer'
import { appState } from '@renderer/store/appStore'

vi.mock('cesium', async (original) => ({
  ...(await original<typeof import('cesium')>()),
  Texture: class {
    width: number
    height: number
    constructor({ source }: { source: { width: number; height: number } }) {
      this.width = source.width
      this.height = source.height
    }
    copyFrom(): void {}
    destroy(): void {}
  }
}))
const { WeatherLayer } = await import('@renderer/engine/WeatherLayer')

const HOUR = 3600_000
const [arome, arpege] = WEATHER_MODELS

function setup(answer: (request: WeatherGridRequest) => WeatherGridResult['status'] = () => 'ok') {
  appState().set({ weatherLayer: { status: 'off', model: null, run: null } })
  const view = { longitude: 8, latitude: 46.5, heightAgl: 5000 }
  const requests: WeatherGridRequest[] = []
  const source: WeatherSource = {
    run: async (model) => ({ status: 'ok', run: { model, run: 0, times: Array.from({ length: 30 }, (_, i) => i * HOUR) } }),
    grid: async (request) => {
      requests.push(request)
      const status = answer(request)
      return status === 'ok' ? { status, data: new Uint8Array(4 * request.window.rows * request.window.columns) } : { status }
    }
  }
  const layer = new WeatherLayer(
    { requestRender: () => undefined, context: {} } as unknown as Scene,
    { addStaticCredit: () => undefined, removeStaticCredit: () => undefined } as unknown as CreditDisplay,
    source,
    () => view,
    () => undefined
  )
  layer.setTime(10.5 * HOUR)
  layer.setHeight(view.heightAgl)
  return { layer, source, view, requests, status: () => appState().weatherLayer }
}

describe('WeatherLayer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('window', globalThis)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('asks for nothing while off or close to the ground', async () => {
    const { layer, requests, status } = setup()
    layer.setTime(11 * HOUR)
    layer.setHeight(500)
    layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(status().status).toBe('low'))
    expect(requests).toEqual([])
    layer.setHeight(5000)
    await vi.waitFor(() => expect(status().status).toBe('ready'))
    expect(layer.shown).toBe(true)
    layer.destroy()
  })

  it('loads the hours around the time, and reuses them as the time and view move a little', async () => {
    const { layer, view, requests, status } = setup()
    layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(requests.map((r) => r.time / HOUR).sort((a, b) => a - b)).toEqual([8, 9, 10, 11, 12, 13]))
    expect(status()).toMatchObject({ status: 'ready', model: arome.id })
    layer.setTime(11.2 * HOUR)
    view.longitude += 0.05
    layer.refresh()
    await vi.waitFor(() => expect(requests.length).toBe(7))
    expect(new Set(requests.map((r) => JSON.stringify(r.window))).size).toBe(1)
    layer.destroy()
  })

  it('shows the first forecast hour from the start, and loads the rest of the day past it', async () => {
    // The file of the starting instant has no clouds.
    const { layer, requests, status } = setup((r) => (r.time === 0 ? 'error' : 'ok'))
    const hours = () => requests.map((r) => r.time / HOUR).sort((a, b) => a - b)
    layer.setTime(0)
    layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(status()).toMatchObject({ status: 'ready', model: arome.id }))
    expect(layer.shown).toBe(true)
    await vi.waitFor(() => expect(hours()).toEqual([1, 2, 3]))
    layer.setTime(2.5 * HOUR)
    await vi.waitFor(() => expect(hours()).toEqual([1, 2, 3, 4, 5]))
    layer.destroy()
  })

  it('goes without the margin at a model’s edge, then to the next model', async () => {
    const edge = setup((r) => (r.model === arome.id && r.window.rows > 300 ? 'outside' : 'ok'))
    edge.layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(edge.status().status).toBe('ready'))
    expect(edge.status().model).toBe(arome.id)
    edge.layer.destroy()
    const beyond = setup((r) => (r.model === arome.id ? 'outside' : 'ok'))
    beyond.layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(beyond.status()).toMatchObject({ status: 'ready', model: arpege.id }))
    beyond.layer.destroy()
  })

  it('shows the nearer hour while the other still loads, and says that it loads from the start', async () => {
    const { layer, source, status } = setup()
    const waiting = new Map<number, () => void>()
    const { run, grid } = source
    let started = (): void => undefined
    source.run = (model) => new Promise((done) => (started = () => void run(model).then(done)))
    source.grid = (request) => new Promise((done) => waiting.set(request.time / HOUR, () => void grid(request).then(done)))
    layer.setTime(10.2 * HOUR)
    layer.configure('clouds', 0.8)
    expect(status().status).toBe('loading')
    started()
    await vi.waitFor(() => expect([...waiting.keys()]).toEqual([11, 10]))
    waiting.get(10)!()
    await vi.waitFor(() => expect(layer.shown).toBe(true))
    expect(status().status).toBe('loading')
    waiting.get(11)!()
    await vi.waitFor(() => expect(status().status).toBe('ready'))
    layer.destroy()
  })

  it('asks for the latest forecast before it is switched on', () => {
    const { layer, source, requests, status } = setup()
    const run = vi.spyOn(source, 'run')
    layer.prepare()
    expect(run).toHaveBeenCalledWith(arome.id)
    expect([requests.length, status().status]).toEqual([0, 'off'])
    layer.destroy()
  })

  it('hides for times the forecast doesn’t reach, and says so', async () => {
    const { layer, status } = setup()
    layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(layer.shown).toBe(true))
    layer.setTime(400 * HOUR)
    await vi.waitFor(() => expect(status().status).toBe('no-forecast'))
    expect(layer.shown).toBe(false)
    layer.destroy()
  })

  it('tries again after a failure', async () => {
    let broken = true
    const { layer, status } = setup(() => (broken ? 'error' : 'ok'))
    layer.configure('clouds', 0.8)
    await vi.waitFor(() => expect(status().status).toBe('unavailable'))
    broken = false
    vi.advanceTimersByTime(30_000)
    await vi.waitFor(() => expect(status().status).toBe('ready'))
    layer.configure(null, 0.8)
    expect([layer.shown, status().status]).toEqual([false, 'off'])
    layer.destroy()
  })
})
