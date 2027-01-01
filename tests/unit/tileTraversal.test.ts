import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cesiumOptimizations } from '../../vite/cesium'

/** Runs Cesium's traversal as it is bundled: with our patches, on tiles reduced to what it reads. */
interface Tile {
  name: string
  tileset: Tileset
  parent?: Tile
  children: Tile[]
  isVisible: boolean
  hasRenderableContent: boolean
  contentAvailable: boolean
  peHidden?: boolean
  _refines?: boolean
}
interface Tileset {
  waitForOffScreenTiles?: boolean
  root: Tile
  _requestedTiles: Tile[]
}

class Stack {
  private readonly items: Tile[] = []
  get length(): number {
    return this.items.length
  }
  push = (t: Tile) => void this.items.push(t)
  pop = () => this.items.pop()
  trim = () => {}
}

const drawn: string[] = []
const requested: string[] = []
const traversal = {
  updateTile: () => {},
  sortChildrenByDistanceToCamera: () => 0,
  canTraverse: (t: Tile) => t.children.length > 0,
  loadTile: (t: Tile) => void (t.contentAvailable || requested.push(t.name)),
  touchTile: () => {},
  visitTile: () => {},
  selectTile: (t: Tile) => void drawn.push(t.name)
}

const file = resolve(__dirname, '../../node_modules/@cesium/engine/Source/Scene/Cesium3DTilesetBaseTraversal.js')
const code = cesiumOptimizations().transform(readFileSync(file, 'utf8'), file)!.code
const body = code.replace(/^import .*$/gm, '').replace(/export default (\w+);/, 'return $1;')
const Base = new Function('defined', 'ManagedArray', 'Cesium3DTileRefine', 'Cesium3DTilesetTraversal', body)(
  (v: unknown) => v !== undefined,
  Stack,
  { REPLACE: 1, ADD: 0 },
  traversal
) as { selectTiles(tileset: Tileset, frameState: object): void }

/** One drawable root with a loaded tile in view, one in view behind a tile list, and two outside the view. */
function scene() {
  const tileset = {
    _selectedTiles: [], _selectedTilesToStyle: [], _emptyTiles: [], _requestedTiles: [],
    memoryAdjustedScreenSpaceError: 6,
    isVectorTileset: () => false
  } as unknown as Tileset
  const make = (name: string, parent: Tile | undefined, more: Partial<Tile> = {}): Tile => {
    const t = {
      name, tileset, parent, children: [], isVisible: true, hasRenderableContent: true, contentAvailable: true,
      refine: 1, _inRequestVolume: true, _foveatedFactor: 0, _distanceToCamera: 1, getScreenSpaceError: () => 100, updatePriority: () => {}, ...more
    } as unknown as Tile
    ;(t as unknown as { _priorityHolder: Tile })._priorityHolder = t
    parent?.children.push(t)
    return t
  }
  const root = (tileset.root = make('root', undefined))
  make('near', root)
  const list = make('list', root, { hasRenderableContent: false })
  const inList = make('inList', list)
  const besides = make('besides', list, { isVisible: false, contentAvailable: false })
  const outside = make('outside', root, { isVisible: false, contentAvailable: false })
  const run = (waitForOffScreenTiles?: boolean) => {
    tileset.waitForOffScreenTiles = waitForOffScreenTiles
    drawn.length = requested.length = 0
    Base.selectTiles(tileset, {})
    return { drawn: [...drawn].sort(), requested: [...new Set(requested)].sort() }
  }
  return { run, inList, besides, outside }
}

describe('replacing a tile by its children', () => {
  it('by default waits for all of them, as Cesium does', () => {
    expect(scene().run()).toEqual({ drawn: ['root'], requested: ['besides', 'outside'] })
  })

  it('at rest waits only for those in view, and still loads the others', () => {
    const s = scene()
    expect(s.run(false)).toEqual({ drawn: ['inList', 'near'], requested: ['besides', 'outside'] })
    s.inList.contentAvailable = false
    expect(s.run(false).drawn).toEqual(['root'])
  })

  it('in motion doesn’t go back to the coarse tile, unless a missing one comes into view', () => {
    const s = scene()
    expect(s.run(true).drawn).toEqual(['root'])
    s.run(false)
    expect(s.run(true).drawn).toEqual(['inList', 'near'])
    s.outside.isVisible = true
    expect(s.run(true).drawn).toEqual(['root'])
    s.outside.contentAvailable = true
    s.besides.contentAvailable = true
    expect(s.run(true).drawn).toEqual(['inList', 'near', 'outside'])
  })

  it('doesn’t wait for children behind a ridge either, and still loads them', () => {
    const s = scene()
    for (const t of [s.besides, s.outside]) Object.assign(t, { isVisible: true, peHidden: true })
    expect(s.run(true).drawn).toEqual(['root'])
    const { drawn, requested } = s.run(false)
    expect(drawn).toEqual(expect.arrayContaining(['inList', 'near']))
    expect(drawn).not.toContain('root')
    expect(requested).toEqual(['besides', 'outside'])
    s.outside.peHidden = false
    expect(s.run(false).drawn).toEqual(['root'])
  })
})
