// Tree heights on the terrain grids (pure, no Cesium). The engine side (engine/trees/CanopyField.ts)
// fetches CHMv2 blocks and maps grid cells to Web Mercator; this resamples them, and picks the
// cells the tree mesh (engine/trees/TreeLayer.ts) draws.

import { CANOPY_OVERVIEWS, canopyPixelSize, WEB_MERCATOR_HALF } from '@shared/canopy'
import { MIN_STRUCTURE } from '@shared/surface'

/** CHMv2 predicts a false ~10 m over polar ice and snow; nothing is read past this latitude (degrees). */
export const CANOPY_MAX_LATITUDE = 70
/** Canopy below this is shrubs, crops or model noise: not drawn as trees. */
export const MIN_TREE = 3

const R = WEB_MERCATOR_HALF / Math.PI

export const mercatorX = (longitude: number): number => R * longitude
export const mercatorY = (latitude: number): number => R * Math.log(Math.tan(Math.PI / 4 + latitude / 2))

/** Coarsest overview whose pixels are at most half a grid cell (Mercator metres). */
export function canopyOverviewFor(cellMercator: number): number {
  for (let ov = CANOPY_OVERVIEWS - 1; ov >= 0; ov--) if (canopyPixelSize(ov) <= cellMercator / 2) return ov
  return 0
}

/** Samples per cell side: a cell counts as tall as the tallest of these (at most 3 × 3). */
export const canopySamples = (cellMercator: number, pixel: number): number => Math.max(1, Math.min(3, Math.round(cellMercator / pixel)))

export interface CanopyRaster {
  n: number
  /** Cells between lattice nodes. */
  stride: number
  /** Nodes per side: node k sits on cell k · stride (the last may lie past the grid). */
  nodes: number
  /** Mercator x / y of the cell centres at the nodes, row-major, row 0 at the south. */
  nodeX: Float64Array
  nodeY: Float64Array
  /** Mercator size of a cell. */
  cellMercator: number
  /** Mercator size of a pixel of the overview read. */
  pixel: number
}

export const latticeNodes = (n: number, stride: number): number => Math.ceil((n - 1) / stride) + 1

/**
 * Tree height of each cell in rows [from, to), into `out` (n × n, row 0 south). `lookup`
 * returns the height at a global pixel of the overview (column east, row south from the top).
 * Between lattice nodes the Mercator position is interpolated bilinearly.
 */
export function rasterizeCanopy(r: CanopyRaster, lookup: (px: number, py: number) => number, out: Float32Array, from = 0, to = r.n): void {
  const { n, stride, nodes, nodeX, nodeY, cellMercator, pixel } = r
  const s = canopySamples(cellMercator, pixel)
  const yLimit = mercatorY((CANOPY_MAX_LATITUDE * Math.PI) / 180)
  const offsets: number[] = []
  for (let a = 0; a < s; a++) offsets.push(((a + 0.5) / s - 0.5) * cellMercator)
  for (let j = from; j < to; j++) {
    const kj = Math.min(Math.floor(j / stride), nodes - 2)
    const tj = (j - kj * stride) / stride
    for (let i = 0; i < n; i++) {
      const ki = Math.min(Math.floor(i / stride), nodes - 2)
      const ti = (i - ki * stride) / stride
      const a = kj * nodes + ki
      const b = a + nodes
      const mx = (nodeX[a] * (1 - ti) + nodeX[a + 1] * ti) * (1 - tj) + (nodeX[b] * (1 - ti) + nodeX[b + 1] * ti) * tj
      const my = (nodeY[a] * (1 - ti) + nodeY[a + 1] * ti) * (1 - tj) + (nodeY[b] * (1 - ti) + nodeY[b + 1] * ti) * tj
      let best = 0
      if (Math.abs(my) <= yLimit) {
        for (const oy of offsets) {
          const py = Math.floor((WEB_MERCATOR_HALF - (my + oy)) / pixel)
          for (const ox of offsets) {
            // Signed (tree > 0, building < 0): the tallest sample wins, keeping its kind.
            const h = lookup(Math.floor((mx + ox + WEB_MERCATOR_HALF) / pixel), py)
            if (Math.abs(h) > Math.abs(best)) best = h
          }
        }
      }
      out[j * n + i] = best
    }
  }
}

/** Cells (row-major, n − 1 per side) hidden because a finer grid draws them: an index range per axis. */
export interface CellHole {
  i0: number
  i1: number
  j0: number
  j1: number
}

/**
 * Triangle indices (into an n × n vertex grid, row-major) of the cells with a tree or building
 * at any corner, leaving out the cells in `hole`. Heights are signed (buildings < 0); anything
 * lower than MIN_STRUCTURE counts as open ground.
 */
export function treeTriangles(canopy: Float32Array, n: number, hole: CellHole | null = null): Uint32Array {
  let count = 0
  const cells = new Uint8Array((n - 1) * (n - 1))
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      if (hole && i >= hole.i0 && i <= hole.i1 && j >= hole.j0 && j <= hole.j1) continue
      const k = j * n + i
      const m = MIN_STRUCTURE
      if (Math.abs(canopy[k]) >= m || Math.abs(canopy[k + 1]) >= m || Math.abs(canopy[k + n]) >= m || Math.abs(canopy[k + n + 1]) >= m) {
        cells[j * (n - 1) + i] = 1
        count++
      }
    }
  }
  const out = new Uint32Array(count * 6)
  let o = 0
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      if (!cells[j * (n - 1) + i]) continue
      const k = j * n + i
      out[o++] = k
      out[o++] = k + 1
      out[o++] = k + n + 1
      out[o++] = k
      out[o++] = k + n + 1
      out[o++] = k + n
    }
  }
  return out
}

/**
 * The cells of a coarse grid (cx, cy, half, n) that lie wholly inside a finer square
 * (fine half-width `fineHalf` around fcx, fcy): the finer grid draws those.
 */
export function holeFor(
  coarse: { cx: number; cy: number; half: number; n: number },
  fine: { cx: number; cy: number; half: number }
): CellHole | null {
  const cell = (2 * coarse.half) / coarse.n
  // Vertex v sits at minX + (v + 0.5) · cell; cell i spans vertices i and i + 1.
  const minX = coarse.cx - coarse.half + 0.5 * cell
  const minY = coarse.cy - coarse.half + 0.5 * cell
  const i0 = Math.ceil((fine.cx - fine.half - minX) / cell)
  const i1 = Math.floor((fine.cx + fine.half - minX) / cell) - 1
  const j0 = Math.ceil((fine.cy - fine.half - minY) / cell)
  const j1 = Math.floor((fine.cy + fine.half - minY) / cell) - 1
  if (i1 < i0 || j1 < j0) return null
  return { i0, i1, j0, j1 }
}
