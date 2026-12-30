import { Cartesian2, Cartesian3, type CesiumWidget } from 'cesium'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProfileTool, type ElevationSampler } from '@renderer/engine/ProfileTool'
import { appState } from '@renderer/store/appStore'

const at = (longitude: number) => Cartesian3.fromDegrees(longitude, 46.5, 500)

describe('ProfileTool', () => {
  let tool: ProfileTool
  let finishSampling: () => Promise<void>

  beforeEach(() => {
    const widget = { scene: { requestRender: () => undefined }, entities: { add: (e: object) => e, remove: () => true } }
    const pending: Array<() => void> = []
    const sampler: ElevationSampler = (points) =>
      new Promise((resolve) => pending.push(() => resolve({ heights: points.map(() => 500), source: 'terrain' })))
    finishSampling = async () => {
      pending.splice(0).forEach((done) => done())
      await new Promise((r) => setTimeout(r))
    }
    tool = new ProfileTool(widget as unknown as CesiumWidget, sampler)
    tool.start()
  })

  it('drops the running and the finished profile when undo leaves one point', async () => {
    tool.addPoint(at(7), new Cartesian2(0, 0))
    tool.addPoint(at(7.1), new Cartesian2(100, 0))
    tool.undo()
    const empty = { samples: [], stats: null, loading: false, error: null, source: null, hoverIndex: null }
    expect(appState().profile).toMatchObject(empty)
    await finishSampling()
    expect(appState().profile).toMatchObject(empty)

    tool.addPoint(at(7.1), new Cartesian2(100, 0))
    await finishSampling()
    expect(appState().profile.samples.length).toBeGreaterThan(1)
    tool.setHover(1)
    tool.undo()
    expect(appState().profile).toMatchObject(empty)
  })

  it('adds one point for the two clicks of a double-click', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    tool.addPoint(at(7), new Cartesian2(0, 0))
    now.mockReturnValue(1100)
    tool.addPoint(at(7.1), new Cartesian2(100, 0))
    now.mockReturnValue(1300)
    tool.addPoint(at(7.1), new Cartesian2(102, 1))
    expect(appState().profile.points).toHaveLength(2)
    now.mockReturnValue(2000)
    tool.addPoint(at(7.1), new Cartesian2(102, 1))
    expect(appState().profile.points).toHaveLength(3)
    now.mockRestore()
  })
})
