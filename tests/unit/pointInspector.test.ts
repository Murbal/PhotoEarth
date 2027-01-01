import { Cartesian3, type CesiumWidget } from 'cesium'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PointInspector } from '@renderer/engine/PointInspector'
import { toMsl } from '@renderer/lib/geoid'
import { appState } from '@renderer/store/appStore'

describe('PointInspector', () => {
  beforeEach(() => appState().set({ inspect: null }))

  it('shows the clicked height until the ground sample is there', async () => {
    const scene = { requestRender: () => undefined }
    const widget = { scene, entities: { add: (e: object) => e, remove: () => true } } as unknown as CesiumWidget
    const sample = vi.fn<() => Promise<number | undefined>>().mockResolvedValue(undefined)
    const inspector = new PointInspector(widget, sample)
    vi.spyOn(inspector, 'updateScreen').mockReturnValue(undefined)
    const clicked = Cartesian3.fromDegrees(7.9, 46.5, 1000)
    const msl = (h: number) => toMsl(46.5, 7.9, h)

    await inspector.inspect(clicked)
    expect(appState().inspect!.elevation).toBeCloseTo(msl(1000), 3)
    expect(inspector.point).toBe(clicked)

    sample.mockResolvedValue(1010)
    await inspector.inspect(clicked)
    expect(appState().inspect!.elevation).toBeCloseTo(msl(1010), 3)
  })
})
