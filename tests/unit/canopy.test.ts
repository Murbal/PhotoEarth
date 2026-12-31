import { describe, expect, it } from 'vitest'
import {
  CANOPY_BLOCK,
  CANOPY_ZOOM,
  canopyBlocksPerTile,
  canopyPixelSize,
  parseCogHeader,
  quadkey,
  WEB_MERCATOR_HALF,
  type CanopyBlockRequest,
  type CanopyBlockResult
} from '@shared/canopy'
import {
  canopyOverviewFor,
  holeFor,
  latticeNodes,
  mercatorX,
  mercatorY,
  MIN_TREE,
  rasterizeCanopy,
  treeTriangles
} from '@renderer/lib/canopy'
import { CanopyField } from '@renderer/engine/trees/CanopyField'
import { LocalFrame } from '@renderer/engine/shadows/HeightField'

const DEG = Math.PI / 180

/** A classic little-endian TIFF with the given IFDs (tag → SHORT/LONG values), tables after the IFDs. */
function tiff(ifds: Array<Record<number, number[]>>): Uint8Array {
  const buf = new Uint8Array(1 << 16)
  const v = new DataView(buf.buffer)
  v.setUint16(0, 0x4949, true)
  v.setUint16(2, 42, true)
  let at = 8
  v.setUint32(4, at, true)
  let data = 8 + ifds.reduce((sum, t) => sum + 2 + Object.keys(t).length * 12 + 4, 0)
  ifds.forEach((tags, index) => {
    const keys = Object.keys(tags).map(Number).sort((a, b) => a - b)
    v.setUint16(at, keys.length, true)
    keys.forEach((tag, k) => {
      const e = at + 2 + k * 12
      const values = tags[tag]
      v.setUint16(e, tag, true)
      v.setUint16(e + 2, 4, true)
      v.setUint32(e + 4, values.length, true)
      if (values.length === 1) v.setUint32(e + 8, values[0], true)
      else {
        v.setUint32(e + 8, data, true)
        values.forEach((x, i) => v.setUint32(data + 4 * i, x, true))
        data += 4 * values.length
      }
    })
    const next = at + 2 + keys.length * 12
    at = next + 4
    v.setUint32(next, index === ifds.length - 1 ? 0 : at, true)
  })
  return buf.subarray(0, data)
}

const image = (width: number, mask = false): Record<number, number[]> => {
  const blocks = (width / 512) ** 2
  return {
    256: [width],
    257: [width],
    258: [mask ? 1 : 8],
    259: [8],
    262: [mask ? 4 : 1],
    277: [1],
    322: [512],
    323: [512],
    324: Array.from({ length: blocks }, (_, i) => 100000 + i * 10),
    325: Array.from({ length: blocks }, () => 10)
  }
}

describe('canopy tiles', () => {
  it('names and sizes the CHMv2 quadkey tiles', () => {
    // The tile whose GeoTIFF origin is (1487158.82, 6966165.01), checked against the bucket.
    expect(quadkey(550, 334, CANOPY_ZOOM)).toBe('1202102330')
    expect(canopyPixelSize(0)).toBeCloseTo(1.1943285669558747, 9)
    expect(canopyPixelSize(6)).toBeCloseTo(1.1943285669558747 * 64, 6)
    expect(canopyBlocksPerTile(0)).toBe(64)
    expect(canopyBlocksPerTile(6)).toBe(1)
  })

  it('reads the image IFDs of a cloud-optimised GeoTIFF, largest first, without masks', () => {
    const buf = tiff([image(1024), image(1024, true), image(512)])
    const parsed = parseCogHeader(buf)
    expect(Array.isArray(parsed)).toBe(true)
    const images = parsed as Exclude<typeof parsed, { need: number } | null>
    expect(images.map((i) => i.width)).toEqual([1024, 512])
    expect(images[0].offsets).toEqual([100000, 100010, 100020, 100030])
    expect(images[0].counts).toEqual([10, 10, 10, 10])
  })

  it('asks for more bytes when the tables run past the buffer', () => {
    const buf = tiff([image(4096), image(2048)])
    const parsed = parseCogHeader(buf.subarray(0, 200))
    expect(parsed).toMatchObject({ need: expect.any(Number) })
    expect((parsed as { need: number }).need).toBeGreaterThan(200)
    expect(parseCogHeader(new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8]))).toBeNull()
  })
})

describe('canopy on the terrain grids', () => {
  it('reads the coarsest overview with pixels at most half a cell', () => {
    expect(canopyOverviewFor(1)).toBe(0)
    expect(canopyOverviewFor(10)).toBe(2) // 4.78 m pixels
    expect(canopyOverviewFor(40)).toBe(4) // 19.1 m
    expect(canopyOverviewFor(5000)).toBe(6) // 76.4 m, the coarsest there is
  })

  it('takes the tallest sample in each cell', () => {
    const n = 4
    const stride = 2
    const nodes = latticeNodes(n, stride)
    const pixel = 1
    const cell = 2
    const nodeX = new Float64Array(nodes * nodes)
    const nodeY = new Float64Array(nodes * nodes)
    for (let kj = 0; kj < nodes; kj++) {
      for (let ki = 0; ki < nodes; ki++) {
        nodeX[kj * nodes + ki] = (ki * stride + 0.5) * cell
        nodeY[kj * nodes + ki] = (kj * stride + 0.5) * cell
      }
    }
    // One tall pixel at Mercator (2.5, 2.5) .. inside cell (1, 1); everything else 5 m.
    const tallPx = Math.floor((2.5 + WEB_MERCATOR_HALF) / pixel)
    const tallPy = Math.floor((WEB_MERCATOR_HALF - 2.5) / pixel)
    const lookup = (px: number, py: number) => (px === tallPx && py === tallPy ? 30 : 5)
    const out = new Float32Array(n * n)
    rasterizeCanopy({ n, stride, nodes, nodeX, nodeY, cellMercator: cell, pixel }, lookup, out)
    expect(out[1 * n + 1]).toBe(30)
    expect(out[0]).toBe(5)
    expect(out[3 * n + 3]).toBe(5)
  })

  it('reads nothing in the polar band where the model is unreliable', () => {
    const nodeY = new Float64Array(4).fill(mercatorY(75 * DEG))
    const out = new Float32Array(4).fill(-1)
    rasterizeCanopy({ n: 2, stride: 1, nodes: 2, nodeX: new Float64Array(4), nodeY, cellMercator: 10, pixel: 5 }, () => 10, out)
    expect([...out]).toEqual([0, 0, 0, 0])
  })

  it('draws only the cells with a tree at a corner', () => {
    const n = 4
    const canopy = new Float32Array(n * n)
    canopy[1 * n + 1] = 20 // one tree, at vertex (1, 1)
    canopy[3 * n + 3] = MIN_TREE - 1 // a shrub: not a tree
    const tris = treeTriangles(canopy, n)
    // Vertex (1, 1) is a corner of the four cells around it: 4 cells × 2 triangles.
    expect(tris.length).toBe(4 * 6)
    expect(new Set(tris)).toEqual(new Set([0, 1, 2, 4, 5, 6, 8, 9, 10]))
    // A hole over cell (0, 0) leaves the other three.
    expect(treeTriangles(canopy, n, { i0: 0, i1: 0, j0: 0, j1: 0 }).length).toBe(3 * 6)
  })

  it('leaves out the cells a finer grid covers', () => {
    // Coarse: 10 cells of 10 m from −50; vertices at −45, −35, … 45. Fine square ±20.
    const hole = holeFor({ cx: 0, cy: 0, half: 50, n: 10 }, { cx: 0, cy: 0, half: 20 })
    // Cells whose two vertices both lie in [−20, 20]: vertices −15 … 15 (indices 3 … 6), cells 3 … 5.
    expect(hole).toEqual({ i0: 3, i1: 5, j0: 3, j1: 5 })
    expect(holeFor({ cx: 0, cy: 0, half: 50, n: 10 }, { cx: 0, cy: 0, half: 4 })).toBeNull()
  })
})

describe('CanopyField', () => {
  const frame = new LocalFrame(13.5 * DEG, 52.5 * DEG)

  function source(answer: (req: CanopyBlockRequest) => CanopyBlockResult) {
    const requests: CanopyBlockRequest[] = []
    const field = new CanopyField(async (req) => {
      requests.push(req)
      return answer(req)
    })
    return { field, requests }
  }

  it('resamples the blocks around a grid and caches them', async () => {
    const block = new Int16Array(CANOPY_BLOCK * CANOPY_BLOCK).fill(220) // 22 m, decimetres
    const { field, requests } = source(() => ({ status: 'ok', data: block }))
    const grid = await field.load(frame, 0, 0, 1000, 64, () => false)
    expect(grid?.complete).toBe(true)
    expect(grid?.heights.every((h) => h === 22)).toBe(true)
    // ±1 km at 31 m cells reads 19.1 m pixels (overview 4): 1.2 blocks across, so a few blocks.
    expect(requests.length).toBeGreaterThan(0)
    expect(requests.length).toBeLessThanOrEqual(9)
    expect(requests.every((r) => r.overview === 4)).toBe(true)
    const tileX = Math.floor(((mercatorX(13.5 * DEG) + WEB_MERCATOR_HALF) / (2 * WEB_MERCATOR_HALF)) * 1024)
    expect(requests.some((r) => r.quadkey === quadkey(tileX, Math.floor(((WEB_MERCATOR_HALF - mercatorY(52.5 * DEG)) / (2 * WEB_MERCATOR_HALF)) * 1024), 10))).toBe(true)
    const before = requests.length
    await field.load(frame, 0, 0, 1000, 64, () => false)
    expect(requests.length).toBe(before)
  })

  it('treats missing tiles as open ground and flags failures', async () => {
    const missing = source(() => ({ status: 'missing' }))
    const empty = await missing.field.load(frame, 0, 0, 1000, 64, () => false)
    expect(empty?.complete).toBe(true)
    expect(empty?.heights.every((h) => h === 0)).toBe(true)

    const failing = source(() => ({ status: 'error' }))
    const partial = await failing.field.load(frame, 0, 0, 1000, 64, () => false)
    expect(partial?.complete).toBe(false)
    // Failures aren't cached: the next load asks again.
    const asked = failing.requests.length
    await failing.field.load(frame, 0, 0, 1000, 64, () => false)
    expect(failing.requests.length).toBe(2 * asked)
  })

  it('asks again for blocks whose laser scan failed', async () => {
    const block = new Int16Array(CANOPY_BLOCK * CANOPY_BLOCK).fill(-80) // an 8 m building everywhere
    const { field, requests } = source(() => ({ status: 'ok', data: block, partial: true }))
    const grid = await field.load(frame, 0, 0, 1000, 64, () => false)
    expect(grid?.complete).toBe(false)
    expect(grid?.heights.every((h) => h === -8)).toBe(true)
    const asked = requests.length
    await field.load(frame, 0, 0, 1000, 64, () => false)
    expect(requests.length).toBe(2 * asked)
  })

  it('reads one overview coarser in Tyrol, for the laser scan', async () => {
    const { field, requests } = source(() => ({ status: 'missing' }))
    const kufstein = new LocalFrame(12.106 * DEG, 47.535 * DEG)
    await field.load(kufstein, 0, 0, 750, 512, () => false)
    // 2.9 m cells: overview 0 elsewhere, 1 in Tyrol.
    expect(requests.every((r) => r.overview === 1)).toBe(true)
    // Zürich, at the same latitude outside Tyrol.
    requests.length = 0
    await field.load(new LocalFrame(8.54 * DEG, 47.37 * DEG), 0, 0, 750, 512, () => false)
    expect(requests.every((r) => r.overview === 0)).toBe(true)
  })

  it('wraps across the antimeridian', async () => {
    const { field, requests } = source(() => ({ status: 'missing' }))
    const fiji = new LocalFrame(179.995 * DEG, -16.8 * DEG)
    const grid = await field.load(fiji, 0, 0, 2000, 64, () => false)
    expect(grid).not.toBeNull()
    const columns = new Set(requests.map((r) => r.quadkey))
    expect(columns.size).toBeLessThanOrEqual(4)
    expect(requests.length).toBeLessThanOrEqual(16)
  })
})
