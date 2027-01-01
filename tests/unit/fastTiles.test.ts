import { Cartesian3, Cesium3DTile, Cesium3DTileset, Math as CesiumMath, Matrix4, PerspectiveFrustum, Resource, SceneMode, type CesiumFrameState } from 'cesium'
import { describe, expect, it, vi } from 'vitest'
import { casterVisible, cesiumTileMethods, hiddenTiles, type TileInternals } from '@renderer/engine/FastTiles'

/** A repeatable random number in [0, 1). */
function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

const rnd = random(7)
const between = (a: number, b: number) => a + (b - a) * rnd()
const GROUND = Cartesian3.fromDegrees(7.7, 46, 1800)

const TILESET = {
  _updatedVisibilityFrame: 0,
  modelMatrix: Matrix4.clone(Matrix4.IDENTITY),
  isSkippingLevelOfDetail: false,
  dynamicScreenSpaceError: true,
  dynamicScreenSpaceErrorFactor: 24,
  _dynamicScreenSpaceErrorComputedDensity: 2e-4,
  progressiveResolutionHeightFraction: 0.3,
  memoryAdjustedScreenSpaceError: 18,
  foveatedScreenSpaceError: true,
  foveatedConeSize: 0.1,
  _scaledGeometricError: 1e6
}

function makeTile(parent: TileInternals | undefined, size: number): TileInternals {
  const center = [GROUND.x, GROUND.y, GROUND.z].map((v) => v + between(-6000, 6000))
  // Three perpendicular half axes, in a random orientation.
  const u = Cartesian3.normalize(new Cartesian3(between(-1, 1), between(-1, 1), between(0.1, 1)), new Cartesian3())
  const v = Cartesian3.normalize(Cartesian3.cross(u, Cartesian3.UNIT_X, new Cartesian3()), new Cartesian3())
  const w = Cartesian3.cross(u, v, new Cartesian3())
  const axes = [u, v, w].flatMap((a) => {
    const half = size * between(0.05, 1)
    return [a.x * half, a.y * half, a.z * half]
  })
  const header = { boundingVolume: { box: [...center, ...axes] }, geometricError: between(0, 60), refine: 'REPLACE' }
  const Tile = Cesium3DTile as unknown as new (tileset: unknown, base: Resource, header: unknown, parent?: unknown) => TileInternals
  const tileset = TILESET as unknown as Cesium3DTileset
  return new Tile(tileset, new Resource({ url: 'https://example.com/' }), header, parent)
}

function makeFrame(): CesiumFrameState {
  const position = new Cartesian3(GROUND.x + between(-4000, 4000), GROUND.y + between(-4000, 4000), GROUND.z + between(-4000, 4000))
  const direction = Cartesian3.normalize(new Cartesian3(between(-1, 1), between(-1, 1), between(-1, 1)), new Cartesian3())
  const right = Cartesian3.normalize(Cartesian3.cross(direction, Cartesian3.UNIT_Z, new Cartesian3()), new Cartesian3())
  const up = Cartesian3.cross(right, direction, new Cartesian3())
  const frustum = new PerspectiveFrustum({ fov: CesiumMath.PI_OVER_THREE, aspectRatio: 1.8, near: 0.1, far: 1e6 })
  return {
    mode: SceneMode.SCENE3D,
    pixelRatio: 1,
    verticalExaggeration: 1,
    verticalExaggerationRelativeHeight: 0,
    camera: { positionWC: position, directionWC: direction, frustum },
    cullingVolume: frustum.computeCullingVolume(position, direction, up),
    context: { drawingBufferWidth: 2560, drawingBufferHeight: 1440 }
  } as unknown as CesiumFrameState
}

const NUMBERS = ['_distanceToCamera', '_centerZDepth', '_screenSpaceError', '_screenSpaceErrorProgressiveResolution', '_priorityReverseScreenSpaceError', '_foveatedFactor'] as const
const EXACT = ['_visibilityPlaneMask', '_visible', '_inRequestVolume', '_priorityProgressiveResolution', '_priorityProgressiveResolutionScreenSpaceErrorLeaf', 'priorityDeferred'] as const

describe('FastTiles', () => {
  const cesium = cesiumTileMethods()
  const root = makeTile(undefined, 8000)
  Object.assign(TILESET, { _root: root, root })
  const middle = Array.from({ length: 10 }, () => makeTile(root, 2500))
  const tiles = [root, ...middle, ...middle.flatMap((m) => Array.from({ length: 20 }, () => makeTile(m, 600)))]

  it("computes the same visibility, error and priorities as Cesium's own code", () => {
    const seen = { visible: 0, culled: 0, crossing: 0 }
    for (let i = 0; i < 120; i++) {
      const frame = makeFrame()
      TILESET._updatedVisibilityFrame++
      for (const tile of tiles) cesium.updateVisibility.call(tile, frame)
      const expected = tiles.map((t) => ({ ...t }))
      TILESET._updatedVisibilityFrame++
      for (const tile of tiles) tile.updateVisibility(frame)
      tiles.forEach((tile, k) => {
        for (const name of EXACT) expect(tile[name], name).toBe(expected[k][name])
        for (const name of NUMBERS) expect(Math.abs(tile[name] - expected[k][name]), name).toBeLessThan(1e-4 + 1e-7 * Math.abs(expected[k][name]))
        if (!tile._visible) seen.culled++
        else if (tile._visibilityPlaneMask === 0) seen.visible++
        else seen.crossing++
      })
    }
    // The random views cover all three outcomes.
    expect(Math.min(seen.visible, seen.culled, seen.crossing)).toBeGreaterThan(100)
  })

  it('takes tiles behind a ridge for fine enough, but not for invisible', () => {
    const frame = makeFrame()
    const look = (coarseWhereHidden: boolean) => {
      Object.assign(TILESET, { _pass: 0, coarseWhereHidden })
      TILESET._updatedVisibilityFrame++
      for (const tile of tiles) tile.updateVisibility(frame)
      return tiles.map((t) => ({ hidden: t.peHidden, visible: t._visible, error: t._screenSpaceError }))
    }
    const without = look(false)
    const begin = vi.spyOn(hiddenTiles, 'beginPass').mockImplementation(() => {})
    const id = vi.spyOn(hiddenTiles, 'look', 'get').mockReturnValue(1)
    const hides = vi.spyOn(hiddenTiles, 'hides').mockReturnValue(true)
    const behind = look(true)
    expect(behind.map((t) => t.visible)).toEqual(without.map((t) => t.visible))
    expect(behind.map((t) => t.hidden)).toEqual(without.map((t) => t.visible))
    expect(Math.max(...behind.filter((t) => t.visible).map((t) => t.error))).toBeLessThanOrEqual(TILESET.memoryAdjustedScreenSpaceError)
    // One look is asked about each tile only once.
    hides.mockClear()
    look(true)
    expect(hides).not.toHaveBeenCalled()
    id.mockReturnValue(0)
    expect(look(true)).toEqual(without)
    for (const spy of [begin, id, hides]) spy.mockRestore()
    Object.assign(TILESET, { _pass: undefined, coarseWhereHidden: undefined })
  })

  it('leaves tiles of a feature layer to Cesium, which hides them with their layer', () => {
    const tile = makeTile(undefined, 2500)
    const visible = (frame: CesiumFrameState, layer?: { show: boolean }) => {
      tile._featureLayer = layer
      TILESET._updatedVisibilityFrame++
      tile.updateVisibility(frame)
      return tile._visible
    }
    const frame = Array.from({ length: 200 }, makeFrame).find((f) => visible(f))!
    expect(visible(frame, { show: true })).toBe(true)
    expect(visible(frame, { show: false })).toBe(false)
  })

  it('never rules out a shadow caster whose box reaches into the cascade', () => {
    let ruledOut = 0
    for (let i = 0; i < 20; i++) {
      const frame = makeFrame() as unknown as { cullingVolume: Parameters<typeof casterVisible>[0] }
      for (const tile of tiles) {
        const visible = casterVisible(frame.cullingVolume, { owner: { _content: { _tile: tile } } })
        const box = tile._boundingVolume as unknown as Parameters<typeof frame.cullingVolume.computeVisibility>[0]
        // -1: Intersect.OUTSIDE
        if (frame.cullingVolume.computeVisibility(box) !== -1) expect(visible).toBe(true)
        if (!visible) ruledOut++
      }
    }
    expect(ruledOut).toBeGreaterThan(100)
    expect(casterVisible((makeFrame() as unknown as { cullingVolume: Parameters<typeof casterVisible>[0] }).cullingVolume, {})).toBe(true)
  })
})

describe('cached draw commands', () => {
  it('are not replayed for a tile that was unloaded and loaded again', () => {
    cesiumTileMethods()
    const tile = makeTile(undefined, 500)
    const tileset = { ...TILESET, _heatmap: {} } as unknown as Parameters<TileInternals['update']>[0]
    const load = (command: object) => {
      const _model = { _ready: true, _show: true, _drawCommandsBuilt: true, _texturesLoaded: true, _loader: { incrementallyLoadTextures: false }, _activeAnimations: [], _credits: [] }
      const update = (_: unknown, frame: CesiumFrameState) => void frame.commandList.push(command)
      tile._content = { _model, update, applyDebugSettings: () => undefined } as unknown as TileInternals['_content']
    }
    const before = { name: 'old' }
    const after = { name: 'new' }
    let frameNumber = 0
    const drawn = (isRender = true) => {
      const commandList: unknown[] = []
      const frame = { ...makeFrame(), frameNumber: ++frameNumber, commandList, passes: { render: isRender, pick: false }, fog: { enabled: false, renderable: false } }
      tile.update(tileset, frame as unknown as CesiumFrameState, { isRender })
      return commandList
    }
    load(before)
    expect(drawn()).toStrictEqual([before])
    expect(drawn()).toStrictEqual([before])
    // A height query's pass, not a render, is the first to see the new model.
    load(after)
    expect(drawn(false)).toStrictEqual([after])
    expect(drawn()).toStrictEqual([after])
  })
})
