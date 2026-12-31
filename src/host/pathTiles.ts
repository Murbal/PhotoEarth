import { VectorTile, type VectorTileLayer } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import type { PathKind, PathLine, PlaceTileRequest } from '@shared/types'

/** `class` of the OpenMapTiles `transportation` layer → our kinds. Roads and railways aren't drawn. */
const PATH_KINDS: Record<string, PathKind> = { path: 'path', track: 'track' }
/** `class=path` that isn't a way through the landscape. */
const SKIPPED_SUBCLASSES = new Set(['platform', 'corridor'])

interface Point {
  x: number
  y: number
}

/**
 * The parts of a line inside the tile. Tiles repeat a margin of their neighbors' lines; without it
 * the pieces of a line meet at the border, where lib/paths.ts joins them again.
 */
export function clipLine(line: Point[], extent: number): Point[][] {
  const out: Point[][] = []
  let run: Point[] = []
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]
    const b = line[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    let t0 = 0
    let t1 = 1
    // Liang–Barsky: how far along the piece it enters and leaves each side.
    for (const [p, q] of [[-dx, a.x], [dx, extent - a.x], [-dy, a.y], [dy, extent - a.y]]) {
      if (p === 0) {
        if (q < 0) t1 = -1
      } else if (p < 0) t0 = Math.max(t0, q / p)
      else t1 = Math.min(t1, q / p)
    }
    if (t0 >= t1) {
      if (run.length > 1) out.push(run)
      run = []
      continue
    }
    if (run.length === 0 || t0 > 0) {
      if (run.length > 1) out.push(run)
      run = [{ x: a.x + t0 * dx, y: a.y + t0 * dy }]
    }
    run.push({ x: a.x + t1 * dx, y: a.y + t1 * dy })
    if (t1 < 1) {
      out.push(run)
      run = []
    }
  }
  if (run.length > 1) out.push(run)
  return out
}

/** Reads the footpaths and tracks out of a vector tile in the OpenMapTiles layout. Throws on a malformed tile. */
export function parsePathTile(data: Uint8Array, tile: Pick<PlaceTileRequest, 'z' | 'x' | 'y'>): PathLine[] {
  const layer = (new VectorTile(new PbfReader(data)).layers as Record<string, VectorTileLayer | undefined>).transportation
  const across = 2 ** tile.z
  const out: PathLine[] = []
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer!.feature(i)
    const p = f.properties
    const kind = Object.hasOwn(PATH_KINDS, String(p.class)) ? PATH_KINDS[String(p.class)] : null
    if (!kind || f.type !== 2 || SKIPPED_SUBCLASSES.has(String(p.subclass)) || p.brunnel === 'tunnel' || p.indoor) continue
    for (const line of f.loadGeometry().flatMap((l) => clipLine(l, f.extent))) {
      const points = line.flatMap(({ x, y }) => [
        ((tile.x + x / f.extent) / across) * 360 - 180,
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + y / f.extent)) / across))) * 180) / Math.PI
      ])
      out.push({ kind, bridge: p.brunnel === 'bridge', points })
    }
  }
  return out
}
