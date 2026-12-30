import type { CesiumWidget } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeRangeTool } from '@renderer/engine/HomeRangeTool'
import { appState } from '@renderer/store/appStore'

const { search } = vi.hoisted(() => ({ search: vi.fn() }))
vi.mock('@renderer/lib/homeRange/client', () => ({
  HomeRangeClient: class {
    search = search
    remove = async () => []
    destroy = () => undefined
  }
}))
vi.mock('@renderer/engine/StopLabels', () => ({
  StopLabels: class {
    set = () => undefined
    destroy = () => undefined
  }
}))

describe('HomeRangeTool', () => {
  let tool: HomeRangeTool
  let replies: Array<{ resolve: (r: unknown) => void; reject: (e: Error) => void }>
  const result = (name: string) => ({ grid: { name }, stops: [] })
  const setMinutes = (maxMinutes: number) => appState().patchSettings((d) => void (d.homeRange.maxMinutes = maxMinutes))
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    replies = []
    search.mockReset().mockImplementation(() => new Promise((resolve, reject) => replies.push({ resolve, reject })))
    appState().resetHomeRange()
    appState().patchHomeRange({ timetables: [{ id: 'a' }] as never })
    appState().patchSettings((d) => void (d.homeRange.home = { longitude: 11.4, latitude: 47.27 }))
    setMinutes(60)
    const widget = { scene: { requestRender: () => undefined }, entities: { add: (e: object) => e, remove: () => true } }
    tool = new HomeRangeTool(widget as unknown as CesiumWidget, async () => undefined, () => undefined, () => undefined)
    vi.spyOn(tool as unknown as { showGrid: () => void }, 'showGrid').mockReturnValue(undefined)
    await tool.open()
    await wait(200)
    expect(replies).toHaveLength(1)
  })

  afterEach(() => {
    tool.destroy()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('drops a result that arrives while a changed setting waits to be searched', async () => {
    setMinutes(90)
    replies[0].resolve(result('old'))
    await wait(50)
    expect(appState().homeRange).toMatchObject({ status: 'searching', grid: null })
    await wait(200)
    expect(replies).toHaveLength(2)
    replies[1].resolve(result('new'))
    await wait(0)
    expect(appState().homeRange).toMatchObject({ status: 'ready', grid: { name: 'new' } })
  })

  it('searches again after a search that outlasts the wait', async () => {
    setMinutes(90)
    await wait(200)
    expect(replies).toHaveLength(1)
    replies[0].reject(new Error('old'))
    await wait(0)
    expect(replies).toHaveLength(2)
    replies[1].resolve(result('new'))
    await wait(0)
    expect(appState().homeRange).toMatchObject({ status: 'ready', grid: { name: 'new' }, error: null })
  })

  it.each([
    ['the panel closed', () => tool.close()],
    ['home removed', () => appState().patchSettings((d) => void (d.homeRange.home = null))],
    ['the timetables removed', () => tool.remove('a')]
  ])('shows nothing and searches no more with %s', async (_, change) => {
    setMinutes(90)
    await wait(200)
    await change()
    replies[0].resolve(result('old'))
    await wait(500)
    expect(appState().homeRange).toMatchObject({ status: 'idle', grid: null })
    expect(replies).toHaveLength(1)
  })
})
