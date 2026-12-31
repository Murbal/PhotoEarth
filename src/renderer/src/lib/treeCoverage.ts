// Where the photorealistic tiles already have trees (and buildings), and where they are flat.
// Google models trees in some regions and only drapes photos over bare ground in others. The
// tree mesh (engine/trees/TreeLayer.ts) is drawn only in the flat ones. Each block of a grid is
// judged from a few probes of the tiles: treetops are bumpy over a few meters, a draped photo is
// smooth however steep the ground is. How high the tiles stand above the terrain model doesn't
// tell: around cliffs the two differ by far more than a tree (pure, no Cesium).

import { MIN_STRUCTURE } from '@shared/surface'

/** Grid cells per block side. */
export const BLOCK_CELLS = 32
/** Lower trees say little: they hardly show in the tiles even where Google modeled them. */
const JUDGE_MIN = 5
/** How far to either side of a tree the tiles are read, to see how bumpy they are there (meters). */
export const BUMP_REACH = 4
/**
 * Tiles at least this bumpy (meters, the median around a block) have the trees. Measured at nine
 * places, cliffs and mountains among them: up to 0.12 where flat, 0.38 and more where modeled.
 */
const BUMPY = 0.22
/** How many blocks around one have a say in its verdict. */
const REACH = 2
/** With fewer trees probed than this around a block, all of the grid's have a say. */
const MIN_BUMPS = 16
/**
 * Trees can't be put on the tiles' ground where it is this far from the terrain model's (meters),
 * or differs by this much more or less within one block: they would float, or cover what's there.
 */
const MAX_OFFSET = 40
const MAX_SPREAD = 15

export interface ProbeCell {
  i: number
  j: number
  /** What stands there (meters above ground; 0: open ground). */
  height: number
}

export interface Probe {
  /** Tile surface minus terrain model (meters). */
  above: number
  /** At a tree: how far the tiles stand above or below the middle of the two sides (meters). */
  bump: number | null
}

/** Lowest and tallest |height| in the 3 × 3 cells around one. */
function around(heights: Float32Array, n: number, i: number, j: number): { low: number; high: number } {
  let low = Infinity
  let high = 0
  for (let y = Math.max(0, j - 1); y <= Math.min(n - 1, j + 1); y++) {
    for (let x = Math.max(0, i - 1); x <= Math.min(n - 1, i + 1); x++) {
      const h = Math.abs(heights[y * n + x])
      low = Math.min(low, h)
      high = Math.max(high, h)
    }
  }
  return { low, high }
}

/**
 * Cells to probe in one block: in each quarter the tree standing deepest among others (so a
 * small shift between the sources doesn't matter), and one spot of open ground. Empty when
 * nothing in the block is tall enough to draw.
 */
export function probeCells(heights: Float32Array, n: number, bi: number, bj: number): ProbeCell[] {
  const out: ProbeCell[] = []
  let any = false
  const half = BLOCK_CELLS / 2
  for (let q = 0; q < 4; q++) {
    const i0 = bi * BLOCK_CELLS + (q & 1) * half
    const j0 = bj * BLOCK_CELLS + (q >> 1) * half
    let tree: ProbeCell | null = null
    let open: ProbeCell | null = null
    for (let j = j0; j < j0 + half; j++) {
      for (let i = i0; i < i0 + half; i++) {
        const h = Math.abs(heights[j * n + i])
        if (h >= MIN_STRUCTURE) any = true
        else if (open) continue
        const { low, high } = around(heights, n, i, j)
        if (low > (tree?.height ?? 0)) tree = { i, j, height: low }
        if (!open && high === 0) open = { i, j, height: 0 }
      }
    }
    if (tree && tree.height >= JUDGE_MIN) out.push(tree)
    if (open) out.push(open)
  }
  return any ? out : []
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export interface BlockProbes {
  probes: Probe[]
}

export interface BlockVerdict {
  /** Trees are to be drawn; false: the tiles have them, or their ground can't be matched; null: not known. */
  draw: boolean | null
  /** Ground of the tiles minus the terrain model (meters): lifts the mesh onto the tiles. */
  offset: number
}

/**
 * Judges every block of a size × size arrangement (null: not probed). A block is judged
 * together with its neighbors, since single probes are noisy and the regions Google modeled
 * are large. Blocks that weren't probed take the nearest verdict.
 */
export function judgeBlocks(blocks: ReadonlyArray<BlockProbes | null>, size: number): BlockVerdict[] {
  const bumps = blocks.map((b) => (b ? b.probes.flatMap((p) => (p.bump === null ? [] : [p.bump])) : []))
  const overall = median(bumps.flat())
  const verdicts: BlockVerdict[] = blocks.map((block, k) => {
    if (!block || block.probes.length === 0 || overall === null) return { draw: null, offset: 0 }
    // Only used where the tiles are flat: the ground under the trees is known there too.
    const offset = median(block.probes.map((p) => p.above))!
    const spread = median(block.probes.map((p) => Math.abs(p.above - offset)))!
    if (Math.abs(offset) > MAX_OFFSET || spread > MAX_SPREAD) return { draw: false, offset }
    const bi = k % size
    const bj = Math.floor(k / size)
    const near: number[] = []
    for (let j = Math.max(0, bj - REACH); j <= Math.min(size - 1, bj + REACH); j++) {
      for (let i = Math.max(0, bi - REACH); i <= Math.min(size - 1, bi + REACH); i++) near.push(...bumps[j * size + i])
    }
    const bump = near.length < MIN_BUMPS ? overall : median(near)!
    return { draw: bump < BUMPY, offset }
  })

  return verdicts.map((v, k) => {
    if (v.draw !== null) return v
    let best: BlockVerdict | null = null
    let bestDistance = Infinity
    for (let m = 0; m < verdicts.length; m++) {
      if (verdicts[m].draw === null) continue
      const d = ((m % size) - (k % size)) ** 2 + (Math.floor(m / size) - Math.floor(k / size)) ** 2
      if (d < bestDistance) {
        bestDistance = d
        best = verdicts[m]
      }
    }
    return best ?? v
  })
}

/**
 * Applies the verdicts to a grid of (terrain height, what stands there) pairs: the ground moves
 * onto the tiles (offsets blend between block centers) and blocks where trees aren't to be drawn,
 * or nothing is known, are emptied. `heights` receives what is left to draw.
 */
export function applyVerdicts(terrain: Float32Array, source: Float32Array, n: number, verdicts: readonly BlockVerdict[], data: Float32Array, heights: Float32Array): void {
  const size = n / BLOCK_CELLS
  const last = size - 1
  for (let j = 0; j < n; j++) {
    const v = Math.min(last, Math.max(0, (j + 0.5) / BLOCK_CELLS - 0.5))
    const v0 = Math.min(Math.floor(v), Math.max(0, last - 1))
    const v1 = Math.min(last, v0 + 1)
    const tv = v - v0
    const row = Math.floor(j / BLOCK_CELLS) * size
    for (let i = 0; i < n; i++) {
      const u = Math.min(last, Math.max(0, (i + 0.5) / BLOCK_CELLS - 0.5))
      const u0 = Math.min(Math.floor(u), Math.max(0, last - 1))
      const u1 = Math.min(last, u0 + 1)
      const tu = u - u0
      const offset =
        (verdicts[v0 * size + u0].offset * (1 - tu) + verdicts[v0 * size + u1].offset * tu) * (1 - tv) +
        (verdicts[v1 * size + u0].offset * (1 - tu) + verdicts[v1 * size + u1].offset * tu) * tv
      const k = j * n + i
      const h = verdicts[row + Math.floor(i / BLOCK_CELLS)].draw ? source[k] : 0
      heights[k] = h
      data[2 * k] = terrain[k] + offset
      data[2 * k + 1] = h
    }
  }
}
