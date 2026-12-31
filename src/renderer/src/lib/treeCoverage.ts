// Where the photorealistic tiles already have trees (and buildings), and where they are flat.
// Google models trees in some regions and only drapes photos over bare ground in others. The
// tree mesh (engine/trees/TreeLayer.ts) is drawn only in the flat ones. Each block of a grid is
// judged from a few probes: how far the tiles stand above the terrain model, at tall trees and
// on open ground nearby (pure, no Cesium).

import { MIN_STRUCTURE } from '@shared/surface'

/** Grid cells per block side. */
export const BLOCK_CELLS = 32
/** Trees lower than this are too close to the height differences between the two sources to judge by. */
const JUDGE_MIN = 5
/** Tiles that reach this share of the known tree heights have the trees. */
const RAISED = 0.3
/**
 * The same where most of the grid has them: on steep slopes the two sources differ enough to
 * make some modeled forest look low, while flat tiles still come out at about 0.
 */
const RAISED_AMONG_RAISED = 0.1
/** How many blocks around one have a say in its verdict. */
const REACH = 2
/** The two sources never disagree by more than this about the ground (meters); more is a bad probe. */
const MAX_OFFSET = 40

export interface ProbeCell {
  i: number
  j: number
  /** What stands there (meters above ground; 0: open ground). */
  height: number
}

export interface Probe {
  height: number
  /** Tile surface minus terrain model (meters). */
  above: number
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

/** Quantile of the open spots that is ground even when many of them are roofs. */
const LOW = 0.25

const quantile = (values: number[], q: number): number | null =>
  values.length === 0 ? null : [...values].sort((a, b) => a - b)[Math.floor(q * (values.length - 1))]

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
  /** The tiles have the trees here; false: flat; null: not known. */
  raised: boolean | null
  /** Ground of the tiles minus the terrain model (meters): lifts the mesh onto the tiles. */
  offset: number
}

/**
 * Judges every block of a size × size arrangement (null: not probed). A block is judged
 * together with its neighbors, since single probes are noisy and the regions Google modeled
 * are large. Blocks without a verdict of their own take the nearest one.
 */
export function judgeBlocks(blocks: ReadonlyArray<BlockProbes | null>, size: number): BlockVerdict[] {
  const usable = blocks.map((b) => (b ? b.probes.filter((p) => p.above > -MAX_OFFSET && p.above < MAX_OFFSET + p.height * 2) : []))
  const window = <T>(values: readonly T[][], k: number, reach: number): T[] => {
    const bi = k % size
    const bj = Math.floor(k / size)
    const out: T[] = []
    for (let j = Math.max(0, bj - reach); j <= Math.min(size - 1, bj + reach); j++) {
      for (let i = Math.max(0, bi - reach); i <= Math.min(size - 1, bi + reach); i++) out.push(...values[j * size + i])
    }
    return out
  }
  const near = (k: number, reach: number) => window(usable, k, reach)
  const openOf = (probes: Probe[], q: number) => quantile(probes.filter((p) => p.height === 0).map((p) => p.above), q)
  const everywhere = openOf(usable.flat(), LOW) ?? 0
  // How much of each tree the tiles have, given the ground of each block.
  const sharesOver = (grounds: number[]) => usable.map((own, k) => own.filter((p) => p.height > 0).map((p) => (p.above - grounds[k]) / p.height))

  // Roofs aren't in the tree heights: an open spot may be one, and raise the ground. But the
  // terrain model can be off by as much on a slope. Roofs only stand up where Google modeled
  // things, so the ground is a low estimate first, and the block's own where that says flat.
  let grounds = usable.map((own, k) => (own.length > 0 ? (openOf(near(k, 1), LOW) ?? openOf(near(k, 3), LOW) ?? everywhere) : 0))
  let shares = sharesOver(grounds)
  const modeled = (median(shares.flat()) ?? 0) >= RAISED
  if (!modeled) {
    grounds = usable.map((own, k) => openOf(own, 0.5) ?? openOf(near(k, 1), 0.5) ?? grounds[k])
    shares = sharesOver(grounds)
  }
  const needed = modeled ? RAISED_AMONG_RAISED : RAISED

  const verdicts: BlockVerdict[] = usable.map((own, k) => {
    if (own.length === 0) return { raised: null, offset: 0 }
    // Its own probes count twice.
    const ratio = median([...shares[k], ...window(shares, k, REACH)])
    if (ratio === null) return { raised: null, offset: grounds[k] }
    // Where the tiles are flat, the ground under the trees is known too.
    const raised = ratio >= needed
    return { raised, offset: raised ? grounds[k] : median(own.map((p) => p.above))! }
  })

  return verdicts.map((v, k) => {
    if (v.raised !== null) return v
    let best: BlockVerdict | null = null
    let bestDistance = Infinity
    for (let m = 0; m < verdicts.length; m++) {
      if (verdicts[m].raised === null) continue
      const d = ((m % size) - (k % size)) ** 2 + (Math.floor(m / size) - Math.floor(k / size)) ** 2
      if (d < bestDistance) {
        bestDistance = d
        best = verdicts[m]
      }
    }
    return best ? { raised: best.raised, offset: usable[k].length > 0 ? v.offset : best.offset } : v
  })
}

/**
 * Applies the verdicts to a grid of (terrain height, what stands there) pairs: the ground moves
 * onto the tiles (offsets blend between block centers) and blocks the tiles already model, or
 * nothing is known about, are emptied. `heights` receives what is left to draw.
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
      const h = verdicts[row + Math.floor(i / BLOCK_CELLS)].raised === false ? source[k] : 0
      heights[k] = h
      data[2 * k] = terrain[k] + offset
      data[2 * k + 1] = h
    }
  }
}
