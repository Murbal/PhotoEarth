import { Cartesian3, Event, type CesiumWidget, type TerrainProvider } from 'cesium'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HeightField } from '@renderer/engine/shadows/HeightField'
import { ViewshedTool } from '@renderer/engine/ViewshedTool'
import { appState } from '@renderer/store/appStore'

const GROUND = 500

describe('ViewshedTool target height', () => {
  let tool: ViewshedTool
  let scene: { verticalExaggeration: number }
  const spot = Cartesian3.fromDegrees(7.9, 46.5, GROUND)
  const height = () => appState().viewshed.target!.groundEllipsoidal
  const settle = () => vi.waitFor(() => expect(appState().viewshed.status).toBe('ready'))

  beforeEach(() => {
    vi.spyOn(HeightField.prototype, 'loadLevel').mockImplementation(async (_frame, cx, cy, half) => ({
      cx, cy, half, n: 4, heights: new Float32Array(16).fill(GROUND), minHeight: GROUND, maxHeight: GROUND
    }))
    const drawn = { requestRender: () => undefined, verticalExaggeration: 1, verticalExaggerationRelativeHeight: 0, primitives: { add: () => undefined }, preRender: new Event() }
    scene = drawn
    const widget = { scene: drawn, entities: { add: (e: object) => e, remove: () => true } }
    tool = new ViewshedTool(widget as unknown as CesiumWidget, () => ({}) as TerrainProvider, () => undefined)
  })

  it('keeps a rooftop when the radius or quality changes, also while it is still measured', async () => {
    let measured!: (h: number) => void
    void tool.open(spot, new Promise((resolve) => (measured = resolve)))
    const { viewshed, units } = appState().settings
    tool.configure({ ...viewshed, radius: viewshed.radius + 5000 }, units)
    measured(GROUND + 80)
    await settle()
    expect(height()).toBe(GROUND + 80)

    tool.setResolution(1024)
    expect(appState().viewshed.status).toBe('loading')
    await settle()
    expect(height()).toBe(GROUND + 80)
  })

  it('does not carry it over to a new target', async () => {
    await tool.open(spot, Promise.resolve(GROUND + 80))
    await tool.open(spot)
    tool.setResolution(1024)
    await settle()
    expect(height()).toBe(GROUND)
  })

  it('checks a point from its real height when the surface is drawn stretched', async () => {
    await tool.open(spot)
    await settle()
    const at = (h: number) => tool.checkPoint(Cartesian3.fromDegrees(7.91, 46.5, h))!
    const real = at(GROUND + 60)
    scene.verticalExaggeration = 2
    expect(at(2 * (GROUND + 60)).pitchToTarget).toBeCloseTo(real.pitchToTarget, 6)
    expect(at(GROUND + 60).pitchToTarget).not.toBeCloseTo(real.pitchToTarget, 2)
  })
})
