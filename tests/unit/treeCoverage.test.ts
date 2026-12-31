import { describe, expect, it } from 'vitest'
import { applyVerdicts, BLOCK_CELLS, judgeBlocks, probeCells, type BlockProbes, type Probe } from '@renderer/lib/treeCoverage'

const N = BLOCK_CELLS * 2

describe('probeCells', () => {
  it('probes inside stands, on open ground, and nothing in empty blocks', () => {
    const heights = new Float32Array(N * N)
    for (let j = 2; j < 10; j++) for (let i = 2; i < 10; i++) heights[j * N + i] = 15
    const cells = probeCells(heights, N, 0, 0)
    const tree = cells.find((c) => c.height > 0)!
    expect(tree.height).toBe(15)
    expect(tree.i).toBeGreaterThan(2)
    expect(tree.i).toBeLessThan(9)
    expect(cells.some((c) => c.height === 0)).toBe(true)
    expect(probeCells(heights, N, 1, 1)).toEqual([])
  })

  it('finds no tree to judge by in a row one cell wide', () => {
    const heights = new Float32Array(N * N)
    for (let i = 0; i < N; i++) heights[5 * N + i] = 12
    const cells = probeCells(heights, N, 0, 0)
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.every((c) => c.height === 0)).toBe(true)
  })
})

describe('judgeBlocks', () => {
  const block = (...probes: Probe[]): BlockProbes => ({ probes })
  const open = (above: number): Probe => ({ height: 0, above })
  const tree = (above: number, height = 15): Probe => ({ height, above })

  it('tells flat tiles from modeled trees despite an offset between the sources', () => {
    const [flat] = judgeBlocks([block(open(6), tree(6.5), tree(5.5))], 1)
    expect(flat.raised).toBe(false)
    expect(flat.offset).toBeCloseTo(6)
    const [raised] = judgeBlocks([block(open(6), tree(19), tree(22))], 1)
    expect(raised).toEqual({ raised: true, offset: 6 })
  })

  it('takes the ground of a closed forest from the blocks around it', () => {
    const v = judgeBlocks([block(tree(20)), block(open(8), open(8)), block(tree(8)), block(open(8))], 2)
    expect(v[0].raised).toBe(true)
  })

  it('is not misled by roofs, which the tree heights count as open ground', () => {
    const [v] = judgeBlocks([block(open(19), open(16), tree(17), tree(16)), block(open(1), open(0)), block(open(20)), null], 2)
    expect(v.raised).toBe(true)
  })

  it('wants more to call a pocket of a modeled forest flat, but still finds flat tiles there', () => {
    const blocks = Array.from({ length: 49 }, () => block(open(0), tree(12), tree(11)))
    const corner = (above: number) => blocks.map((b, k) => (k % 7 < 3 && k < 21 ? block(open(0), tree(above), tree(above)) : b))
    expect(judgeBlocks(corner(3), 7)[0].raised).toBe(true)
    expect(judgeBlocks(corner(0), 7)[0].raised).toBe(false)
  })

  it('finds flat tiles on a slope the terrain model has too low', () => {
    const flat = block(open(0), open(1), tree(0.5), tree(0))
    const blocks = Array.from({ length: 25 }, () => flat)
    blocks[0] = blocks[1] = blocks[5] = block(open(13), open(12), tree(14), tree(13))
    const [v] = judgeBlocks(blocks, 5)
    expect(v.raised).toBe(false)
    expect(v.offset).toBeCloseTo(13, 0)
  })

  it('gives unprobed blocks the nearest verdict, and none without any', () => {
    expect(judgeBlocks([block(open(2), tree(2)), null, null, null], 2)[3]).toEqual({ raised: false, offset: 2 })
    expect(judgeBlocks([null, null, null, null], 2).every((v) => v.raised === null)).toBe(true)
  })

  it('outvotes one bad probe', () => {
    const good = () => block(open(0), tree(0.5), tree(-0.5))
    const blocks = Array.from({ length: 9 }, good)
    blocks[4] = block(open(0), tree(12))
    expect(judgeBlocks(blocks, 3)[4].raised).toBe(false)
  })
})

describe('applyVerdicts', () => {
  it('draws only flat blocks, on the ground of the tiles', () => {
    const terrain = new Float32Array(N * N).fill(100)
    const source = new Float32Array(N * N).fill(10)
    const data = new Float32Array(2 * N * N)
    const heights = new Float32Array(N * N)
    const flat = { raised: false, offset: 4 }
    applyVerdicts(terrain, source, N, [flat, { raised: true, offset: 4 }, { raised: null, offset: 0 }, flat], data, heights)
    expect(heights[0]).toBe(10)
    expect(heights[N - 1]).toBe(0)
    expect(heights[(N - 1) * N]).toBe(0)
    expect(data[0]).toBe(104)
    expect(data[1]).toBe(10)
  })
})
