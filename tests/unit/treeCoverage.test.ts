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
  const open = (above: number): Probe => ({ above, bump: null })
  const tree = (above: number, bump: number): Probe => ({ above, bump })

  it('draws trees where the tiles are smooth, on their ground, and not where they are bumpy', () => {
    expect(judgeBlocks([block(open(6), tree(6.5, 0.02), tree(5.5, 0))], 1)).toEqual([{ draw: true, offset: 6 }])
    expect(judgeBlocks([block(open(6), tree(19, 1.1), tree(22, 0.7))], 1)[0].draw).toBe(false)
  })

  it('finds modeled trees where the terrain model is above them, as below cliffs', () => {
    // Meteora: the tiles' treetops were up to 40 m below the terrain model.
    const blocks = [block(open(1), tree(-15, 0.8), tree(-9, 0.6)), block(tree(-7, 0.5), tree(2, 1.3)), block(open(3), tree(-12, 0.4)), null]
    expect(judgeBlocks(blocks, 2).every((v) => v.draw === false)).toBe(true)
  })

  it('finds flat tiles on a slope the terrain model has too low', () => {
    const [v] = judgeBlocks([block(open(13), open(12), tree(14, 0.05), tree(13, 0.1))], 1)
    expect(v.draw).toBe(true)
    expect(v.offset).toBeCloseTo(13)
  })

  it('draws nothing where the ground of the tiles cannot be matched', () => {
    expect(judgeBlocks([block(open(-30), open(35), tree(20, 0), tree(-22, 0))], 1)[0].draw).toBe(false)
    expect(judgeBlocks([block(open(90), tree(92, 0))], 1)[0].draw).toBe(false)
  })

  it('gives unprobed blocks the nearest verdict, and none without any', () => {
    expect(judgeBlocks([block(open(2), tree(2, 0)), null, null, null], 2)[3]).toEqual({ draw: true, offset: 2 })
    expect(judgeBlocks([null, null, null, null], 2).every((v) => v.draw === null)).toBe(true)
  })

  it('does not call a pocket flat from a few smooth trees amid a modeled forest', () => {
    const blocks: Array<BlockProbes | null> = Array.from({ length: 64 }, () => null)
    for (let k = 0; k < 8; k++) blocks[k] = block(open(0), tree(9, 0.8), tree(12, 1.2), tree(11, 0.9), tree(8, 0.7))
    blocks[63] = block(open(0), tree(0.2, 0.11), tree(0.9, 0))
    expect(judgeBlocks(blocks, 8).every((v) => v.draw === false)).toBe(true)
  })

  it('outvotes one bad probe', () => {
    const blocks = Array.from({ length: 9 }, () => block(open(0), tree(0.5, 0.01), tree(-0.5, 0.03)))
    blocks[4] = block(open(0), tree(12, 3))
    expect(judgeBlocks(blocks, 3)[4].draw).toBe(true)
  })
})

describe('applyVerdicts', () => {
  it('draws only flat blocks, on the ground of the tiles', () => {
    const terrain = new Float32Array(N * N).fill(100)
    const source = new Float32Array(N * N).fill(10)
    const data = new Float32Array(2 * N * N)
    const heights = new Float32Array(N * N)
    const flat = { draw: true, offset: 4 }
    applyVerdicts(terrain, source, N, [flat, { draw: false, offset: 4 }, { draw: null, offset: 0 }, flat], data, heights)
    expect(heights[0]).toBe(10)
    expect(heights[N - 1]).toBe(0)
    expect(heights[(N - 1) * N]).toBe(0)
    expect(data[0]).toBe(104)
    expect(data[1]).toBe(10)
  })
})
