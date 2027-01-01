// Reads routes and recorded tracks out of GPX files (pure).
import type { RouteLine } from '@shared/types'

export interface GpxRoute {
  /** As named in the file; null when it has no name. */
  name: string | null
  lines: RouteLine[]
}

/** Why a file can't be imported, in words for the user. */
export class GpxError extends Error {}

/** In any namespace: files differ in the version they declare, and some declare none. */
const all = (parent: Document | Element, name: string): Element[] => Array.from(parent.getElementsByTagNameNS('*', name))

const childText = (parent: Element, name: string): string | null => {
  const child = Array.from(parent.childNodes).find((n) => n.nodeType === 1 && (n as Element).localName === name)
  return child?.textContent?.trim() || null
}

const round = (v: number, digits: number): number => Number(v.toFixed(digits))

/** The points of a route or of one segment of a track; null for fewer than two. */
function readLine(elements: Element[]): RouteLine | null {
  const points: number[] = []
  const elevations: number[] = []
  for (const el of elements) {
    // An absent attribute would read as 0.
    const lon = Number.parseFloat(el.getAttribute('lon') ?? '')
    const lat = Number.parseFloat(el.getAttribute('lat') ?? '')
    if (!(Math.abs(lon) <= 180) || !(Math.abs(lat) <= 90)) continue
    // About 0.1 m: GPS is no better.
    const [x, y] = [round(lon, 6), round(lat, 6)]
    if (x === points[points.length - 2] && y === points[points.length - 1]) continue
    points.push(x, y)
    elevations.push(round(Number.parseFloat(childText(el, 'ele') ?? ''), 1))
  }
  return points.length >= 4 ? { points, elevations: filled(elevations) } : null
}

/** Elevations with the missing ones (NaN) filled in between those around them. Null when there are none, or all are 0. */
function filled(values: number[]): number[] | null {
  const known = values.flatMap((v, i) => (Number.isNaN(v) ? [] : [i]))
  if (!known.some((i) => values[i] !== 0)) return null
  const out = values.slice()
  out.fill(values[known[0]], 0, known[0])
  out.fill(values[known[known.length - 1]], known[known.length - 1])
  for (let k = 1; k < known.length; k++) {
    const [a, b] = [known[k - 1], known[k]]
    for (let i = a + 1; i < b; i++) out[i] = round(values[a] + ((values[b] - values[a]) * (i - a)) / (b - a), 1)
  }
  return out
}

/** The routes in a GPX document. Throws a GpxError when it has none. */
export function readGpx(doc: Document): GpxRoute[] {
  // Browsers keep what comes before an error in the XML: a route cut short without a word.
  if (doc.documentElement?.localName !== 'gpx' || all(doc, 'parsererror').length > 0) throw new GpxError('This isn’t a GPX file, or it is damaged.')
  const read = (parent: Element, lines: Element[][]): GpxRoute => ({
    name: childText(parent, 'name'),
    lines: lines.map(readLine).filter((l) => l !== null)
  })
  const tracks = all(doc, 'trk').map((trk) => read(trk, all(trk, 'trkseg').map((s) => all(s, 'trkpt'))))
  const routes = all(doc, 'rte').map((rte) => read(rte, [all(rte, 'rtept')]))
  const usable = (list: GpxRoute[]): GpxRoute[] => list.filter((r) => r.lines.length > 0)
  // A file with both usually has the same way twice, the route with only its turns.
  const found = usable(tracks).length > 0 ? usable(tracks) : usable(routes)
  if (found.length === 0) {
    throw new GpxError(all(doc, 'wpt').length > 0 ? 'The file has only waypoints, no route or track.' : 'The file has no route or track.')
  }
  return found
}

/** The file's text, in the encoding its XML declaration names. */
export function decodeXml(bytes: Uint8Array): string {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 200))
  const label = /^[^<]*<\?xml[^>]*encoding=["']([\w-]+)["']/.exec(start)?.[1]
  try {
    return new TextDecoder(label ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

export function parseGpx(bytes: Uint8Array): GpxRoute[] {
  return readGpx(new DOMParser().parseFromString(decodeXml(bytes), 'application/xml'))
}
