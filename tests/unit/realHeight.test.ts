import { Cartesian3, type CesiumWidget } from 'cesium'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PointInspector } from '@renderer/engine/PointInspector'
import { realHeight } from '@renderer/engine/util'
import { toMsl } from '@renderer/lib/geoid'
import { appState } from '@renderer/store/appStore'

const scene = { verticalExaggeration: 2, verticalExaggerationRelativeHeight: 100, requestRender: () => undefined }

describe('heights under vertical exaggeration', () => {
  beforeEach(() => appState().set({ inspect: null }))

  it('undoes the stretching around the relative height', () => {
    expect(realHeight(scene, 1900)).toBe(1000)
    expect(realHeight({ verticalExaggeration: 1, verticalExaggerationRelativeHeight: 0 }, 1234)).toBe(1234)
  })

  it('shows an inspected point at its real height, and takes the ground sample as it is', async () => {
    const widget = { scene, entities: { add: (e: object) => e, remove: () => true } } as unknown as CesiumWidget
    const sample = vi.fn<() => Promise<number | undefined>>().mockResolvedValue(undefined)
    const inspector = new PointInspector(widget, sample)
    vi.spyOn(inspector, 'updateScreen').mockReturnValue(undefined)
    const clicked = Cartesian3.fromDegrees(7.9, 46.5, 1900)
    const msl = (h: number) => toMsl(46.5, 7.9, h)

    await inspector.inspect(clicked)
    expect(appState().inspect!.elevation).toBeCloseTo(msl(1000), 3)
    // The marker stays on the drawn surface.
    expect(inspector.point).toBe(clicked)

    sample.mockResolvedValue(1010)
    await inspector.inspect(clicked)
    expect(appState().inspect!.elevation).toBeCloseTo(msl(1010), 3)
  })
})
