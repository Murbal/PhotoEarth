import { DOMParser } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import { decodeXml, GpxError, readGpx } from '@renderer/lib/gpx'

const read = (body: string, root = '<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">') =>
  readGpx(new DOMParser().parseFromString(`<?xml version="1.0"?>${root}${body}</gpx>`, 'application/xml') as unknown as Document)
const pt = (tag: string, lat: number | string, lon: number | string, ele?: number | string) =>
  `<${tag} lat="${lat}" lon="${lon}">${ele === undefined ? '' : `<ele>${ele}</ele>`}</${tag}>`

describe('readGpx', () => {
  it('reads a track with its name, segments and elevations', () => {
    const [route, ...more] = read(
      `<metadata><name>komoot</name></metadata><trk><name> Oeschinensee &amp; back </name>
       <trkseg>${pt('trkpt', 46.5, 7.7, 1500.04)}${pt('trkpt', 46.51, 7.71, 1520)}</trkseg>
       <trkseg>${pt('trkpt', 46.52, 7.72)}${pt('trkpt', 46.53, 7.73)}</trkseg>
       <trkseg>${pt('trkpt', 46.6, 7.8)}</trkseg></trk>`
    )
    expect(more).toEqual([])
    expect(route.name).toBe('Oeschinensee & back')
    expect(route.lines).toEqual([
      { points: [7.7, 46.5, 7.71, 46.51], elevations: [1500, 1520] },
      { points: [7.72, 46.52, 7.73, 46.53], elevations: null }
    ])
  })

  it('reads GPX 1.0, prefixed names and files without a namespace', () => {
    const body = (p: string) => `<${p}trk><${p}trkseg><${p}trkpt lat="1" lon="2"/><${p}trkpt lat="1" lon="3"/></${p}trkseg></${p}trk>`
    for (const [p, root] of [
      ['', '<gpx version="1.0" xmlns="http://www.topografix.com/GPX/1/0">'],
      ['', '<gpx>']
    ]) {
      expect(read(body(p), root)[0]).toEqual({ name: null, lines: [{ points: [2, 1, 3, 1], elevations: null }] })
    }
    const doc = new DOMParser().parseFromString(`<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1">${body('g:')}</g:gpx>`, 'application/xml')
    expect(readGpx(doc as unknown as Document)).toHaveLength(1)
  })

  it('takes planned routes only from files without a track', () => {
    const rte = `<rte><name>Plan</name>${pt('rtept', 1, 2)}${pt('rtept', 1, 3)}</rte>`
    const trk = (name: string) => `<trk><name>${name}</name><trkseg>${pt('trkpt', 1, 2)}${pt('trkpt', 1, 3)}</trkseg></trk>`
    expect(read(rte).map((r) => r.name)).toEqual(['Plan'])
    expect(read(rte + trk('Day 1') + trk('Day 2')).map((r) => r.name)).toEqual(['Day 1', 'Day 2'])
    expect(read(`${rte}<trk><name>Empty</name></trk>`).map((r) => r.name)).toEqual(['Plan'])
  })

  it('skips broken and repeated points and fills in missing elevations', () => {
    const [{ lines }] = read(
      `<trk><trkseg>${pt('trkpt', 1, 1)}${pt('trkpt', 'x', 1, 5)}${pt('trkpt', 91, 1, 5)}<trkpt lat="1"/>${pt('trkpt', 1, 2, 100)}${pt('trkpt', 1, 2, 100)}
       ${pt('trkpt', 1, 3)}${pt('trkpt', 1, 4, 200)}${pt('trkpt', 1, 5)}</trkseg></trk>`
    )
    expect(lines).toEqual([{ points: [1, 1, 2, 1, 3, 1, 4, 1, 5, 1], elevations: [100, 100, 150, 200, 200] }])
  })

  it('takes elevations that are all 0 for missing', () => {
    expect(read(`<rte>${pt('rtept', 1, 2, 0)}${pt('rtept', 1, 3, 0)}</rte>`)[0].lines[0].elevations).toBeNull()
  })

  it('says what is wrong with a file it can’t use', () => {
    expect(() => read(pt('wpt', 1, 2))).toThrow(/only waypoints/)
    expect(() => read('')).toThrow(/no route or track/)
    expect(() => read(`<rte>${pt('rtept', 1, 2)}${pt('rtept', 1, 3)}</rte><parsererror/>`)).toThrow(GpxError)
    expect(() => readGpx(new DOMParser().parseFromString('<kml/>', 'application/xml') as unknown as Document)).toThrow(/isn’t a GPX file/)
  })
})

describe('decodeXml', () => {
  it('follows the declared encoding, and reads anything else as UTF-8', () => {
    const latin1 = Uint8Array.from('<?xml version="1.0" encoding="ISO-8859-1"?><n>Höhenweg</n>', (c) => c.charCodeAt(0))
    expect(decodeXml(latin1)).toContain('Höhenweg')
    expect(decodeXml(new TextEncoder().encode('<?xml version="1.0"?><n>Höhenweg</n>'))).toContain('Höhenweg')
    expect(decodeXml(new TextEncoder().encode('<?xml version="1.0" encoding="nonsense"?><n>Höhenweg</n>'))).toContain('Höhenweg')
  })
})
