import { Cartesian3, Cartographic } from 'cesium'
import { describe, expect, it } from 'vitest'
import { answer, createTestTerrain, groundTile, MAX_LEVEL, terrainTile, tileList, WORLD_HEIGHTS, worldHeight } from '@renderer/testWorld'

interface Tile {
  boundingVolume: { region: number[] }
  geometricError: number
  content?: { uri: string }
  children?: Tile[]
}

const rad = (degrees: number): number => (degrees * Math.PI) / 180
const scheme = createTestTerrain().tilingScheme

/** The tile's vertices, read back from the glTF. */
function vertices(glb: ArrayBuffer): Cartographic[] {
  const view = new DataView(glb)
  expect(view.getUint32(0, true)).toBe(0x46546c67)
  expect(view.getUint32(8, true)).toBe(glb.byteLength)
  const jsonLength = view.getUint32(12, true)
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)))
  const [x, y, z] = gltf.nodes[0].translation
  const p = new Float32Array(glb.slice(28 + jsonLength, 28 + jsonLength + gltf.bufferViews[0].byteLength))
  return Array.from({ length: p.length / 3 }, (_, k) => Cartographic.fromCartesian(new Cartesian3(p[3 * k] + x, -(p[3 * k + 2] + z), p[3 * k + 1] + y)))
}

describe('made-up test world', () => {
  it('has ground without seams, within its bounds', () => {
    for (let lat = -90; lat <= 90; lat += 7) {
      expect(worldHeight(rad(180), rad(lat))).toBeCloseTo(worldHeight(rad(-180), rad(lat)), 3)
      for (let lon = -180; lon < 180; lon += 11) {
        const h = worldHeight(rad(lon), rad(lat))
        expect(h).toBeGreaterThan(WORLD_HEIGHTS.min)
        expect(h).toBeLessThan(WORLD_HEIGHTS.max)
      }
    }
  })

  it('draws the same ground as terrain and as 3D tiles', () => {
    const at = Cartographic.fromDegrees(7.8, 46.5)
    const { x, y } = scheme.positionToTileXY(at, 13)
    const rectangle = scheme.tileXYToRectangle(x, y, 13)
    const terrain = terrainTile(x, y, 13)
    for (const v of vertices(groundTile(x, y, 13))) {
      const height = worldHeight(v.longitude, v.latitude)
      expect(Math.abs(v.height - height)).toBeLessThan(0.05)
      expect(Math.abs((terrain.interpolateHeight(rectangle, v.longitude, v.latitude) ?? NaN) - height)).toBeLessThan(0.05)
    }
  })

  it('leads from the first tile list down to the finest tiles of any place', () => {
    const [lon, lat] = [rad(-70.1), rad(-33.9)]
    let list = (answer('https://test-world.invalid/tileset.json') as { root: Tile }).root
    let base = 'https://test-world.invalid/tileset.json'
    let error = Infinity
    let finest = ''
    while (!finest) {
      let tile: Tile | undefined = list
      while (tile) {
        expect(tile.geometricError).toBeLessThan(error)
        error = tile.geometricError
        const url = tile.content && new URL(tile.content.uri, base).href
        if (url) expect(answer(url), url).not.toBeNull()
        if (url?.endsWith('.json')) {
          base = url
          list = (answer(url) as { root: Tile }).root
          // The list's own tile repeats the error of the one that holds it.
          error = Infinity
          break
        }
        if (!tile.children) {
          finest = url!
          break
        }
        tile = tile.children.find(({ boundingVolume: { region: [west, south, east, north] } }) => lon >= west && lon <= east && lat >= south && lat <= north)
        expect(tile).toBeDefined()
      }
    }
    expect(finest).toMatch(new RegExp(`/${MAX_LEVEL}/\\d+/\\d+\\.glb$`))
  })

  it('keeps every tile inside its bounding volume', () => {
    const check = (tile: Tile): void => {
      const [, level, x, y] = /(\d+)\/(\d+)\/(\d+)\.glb$/.exec(tile.content?.uri ?? '') ?? []
      if (level) {
        const [, , , , low, high] = tile.boundingVolume.region
        for (const { height } of vertices(groundTile(+x, +y, +level))) {
          expect(height).toBeGreaterThan(low)
          expect(height).toBeLessThan(high)
        }
      }
      tile.children?.slice(0, 1).forEach(check)
    }
    check((tileList(0, 0, 0) as { root: Tile }).root)
  })

  it('knows nothing else', () => {
    expect(answer('https://test-world.invalid/nope.png')).toBeNull()
  })
})
