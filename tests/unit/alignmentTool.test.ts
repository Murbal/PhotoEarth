import type { CesiumWidget, Entity } from 'cesium'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlignmentTool, missingPin } from '@renderer/engine/AlignmentTool'
import { appState, useAppStore } from '@renderer/store/appStore'

const initialState = useAppStore.getState()

function createTool() {
  const drawn = new Set<object>()
  const widget = {
    entities: {
      add: (e: object) => {
        drawn.add(e)
        return e as Entity
      },
      remove: (e: object) => drawn.delete(e)
    },
    scene: { requestRender: vi.fn() }
  } as unknown as CesiumWidget
  const onPickStart = vi.fn()
  const tool = new AlignmentTool(widget, {
    sampleGround: () => Promise.resolve(1000),
    samplePath: (points) => Promise.resolve({ heights: points.map(() => 0), source: 'terrain' }),
    onPickStart
  })
  return { tool, drawn, onPickStart }
}

describe('closing Shot alignment', () => {
  beforeEach(() => useAppStore.setState(initialState, true))
  afterEach(() => useAppStore.setState(initialState, true))

  it('hides the drawings but keeps pins, selection and filters for reopening', async () => {
    const { tool, drawn } = createTool()
    tool.open()
    await tool.setCameraFromCoords(7.6, 46, 900)
    await tool.setSubjectFromCoords(7.7, 46, 900)
    appState().patchAlignment({ selectedMatchId: 'm1' })
    appState().patchAlignmentFilters({ bodies: 'moon' })
    const shown = drawn.size
    expect(shown).toBeGreaterThan(0)

    tool.setPickMode('subject')
    tool.close()
    expect(drawn.size).toBe(0)
    const closed = appState().alignment
    expect(closed).toMatchObject({ open: false, pickMode: null, selectedMatchId: 'm1', filters: { bodies: 'moon' } })
    expect(closed.camera?.longitude).toBe(7.6)
    expect(closed.subject?.longitude).toBe(7.7)

    tool.open()
    expect(drawn.size).toBe(shown)
    expect(appState().alignment.pickMode).toBeNull()
  })

  it('stays hidden when a height arrives after closing', async () => {
    const { tool, drawn } = createTool()
    const placed = tool.setCameraFromCoords(7.6, 46, 900)
    tool.close()
    await placed
    expect(drawn.size).toBe(0)
    expect(appState().alignment).toMatchObject({ open: false, pickMode: null, camera: { groundHeight: 1000 } })
  })

  it('clears the pins without starting to pick while closed', async () => {
    const { tool, onPickStart } = createTool()
    await tool.setCameraFromCoords(7.6, 46, 900)
    tool.close()
    onPickStart.mockClear()
    tool.clearPins()
    expect(appState().alignment).toMatchObject({ open: false, pickMode: null, camera: null })
    expect(onPickStart).not.toHaveBeenCalled()
  })

  it('asks on opening only for a pin that is still needed', () => {
    const empty = appState().alignment
    const pin = { longitude: 7, latitude: 46, groundHeight: 0, msl: 0 }
    expect(missingPin(empty)).toBe('camera')
    expect(missingPin({ ...empty, camera: pin })).toBe('subject')
    expect(missingPin({ ...empty, camera: pin, manualDirection: { azimuth: 90, altitude: 5 } })).toBeNull()
    expect(missingPin({ ...empty, subject: pin, stand: { ...empty.stand, on: true } })).toBeNull()
  })
})
