import { ModelReader, type BoundingSphere, type Cesium3DTileset, type Matrix4 } from 'cesium'

/** What is used of Cesium's Cesium3DTile. */
export interface MeshTile {
  readonly boundingSphere: BoundingSphere
  /** How far its surface is off the real one at most (meters). */
  readonly geometricError: number
  readonly content?: { _model?: { _ready: boolean; isDestroyed(): boolean } }
}

/** The tiles drawn in the last frame. */
export const selectedTiles = (tileset: Cesium3DTileset): readonly MeshTile[] => (tileset as unknown as { _selectedTiles: MeshTile[] })._selectedTiles

/**
 * The triangles of a loaded tile, with the matrix from their positions to earth-fixed ones.
 * Returns whether the tile could be read: it isn't before its model is ready. The CPU copies of
 * the geometry are there thanks to the tileset's `enablePick`.
 */
export function forEachMesh(tile: MeshTile, visit: (positions: ArrayLike<number>, indices: ArrayLike<number>, toFixed: Matrix4) => void): boolean {
  const model = tile.content?._model
  if (!model || model.isDestroyed() || !model._ready) return false
  ModelReader.forEachPrimitive(model, {}, (_, primitive, instances) => {
    const position = primitive.attributes.find((a) => a.semantic === 'POSITION')
    if (!position || !primitive.indices) return
    const positions = ModelReader.readAttributeAsTypedArray(position)
    const indices = ModelReader.readIndicesAsTypedArray(primitive.indices)
    for (const { transform } of instances) visit(positions, indices, transform)
  })
  return true
}
