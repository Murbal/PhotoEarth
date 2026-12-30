import { describe, expect, it } from 'vitest'
import type { PlaceName, PlaceNameKind } from '@shared/types'
import {
  comparePriority,
  KnownPlaces,
  MAX_PEAKS_PER_TILE,
  MAX_PLACES_PER_TILE,
  minRangeOf,
  overlaps,
  rangeOf,
  RateLimiter,
  tileAt,
  tileKey,
  tileSize,
  tilesAround,
  tilesForView,
  zoomForDistance
} from '@renderer/lib/placeLabels'

const place = (id: string, kind: PlaceNameKind, name: string, latitude: number, longitude: number, rank = 11, elevation: number | null = null): PlaceName => ({
  id,
  kind,
  name,
  location: { latitude, longitude },
  rank,
  elevation
})
const EIGER = { latitude: 46.577, longitude: 8.005 }

describe('tiles for a view', () => {
  it('finds the tile of a point', () => {
    expect(tileAt(12, EIGER)).toEqual({ z: 12, x: 2139, y: 1447 })
    expect(tileAt(2, { latitude: 89.9, longitude: 0 }).y).toBe(0)
    expect(tileAt(2, { latitude: -89.9, longitude: 0 }).y).toBe(3)
  })

  it('takes the 2×2 block nearest the point, across the antimeridian and up to the poles', () => {
    const block = tilesAround(10, EIGER)
    expect(new Set(block.map(tileKey)).size).toBe(4)
    expect(block).toContainEqual(tileAt(10, EIGER))
    expect(new Set(tilesAround(6, { latitude: 10, longitude: 179.99 }).map((t) => t.x))).toEqual(new Set([63, 0]))
    expect(tilesAround(4, { latitude: 85, longitude: 5 }).every((t) => t.y === 0)).toBe(true)
  })

  it('uses the finest tiles that span the view, plus coarser ones', () => {
    for (const d of [100, 5000, 20000, 90000, 400000]) expect(tileSize(zoomForDistance(d, 46.6), 46.6)).toBeGreaterThanOrEqual(d * 0.6)
    expect(zoomForDistance(100, 46.6)).toBe(12)
    // Interlaken and Visp aren't in zoom 8 tiles.
    expect(zoomForDistance(78000, 46.6)).toBe(9)
    expect(zoomForDistance(2e7, 46.6)).toBe(2)
    expect(tilesForView(EIGER, 4000).map((t) => t.z)).toEqual([10, 10, 10, 10, 12, 12, 12, 12])
    expect(tilesForView(EIGER, 2e7).every((t) => t.z === 2)).toBe(true)
  })
})

describe('known places', () => {
  it('keeps one entry per place, with its best rank and most exact position', () => {
    const known = new KnownPlaces()
    expect(known.merge(10, [place('a', 'town', 'Interlaken', 46.68, 7.86, 12)])).toBe(true)
    expect(known.merge(10, [place('a', 'town', 'Interlaken', 46.68, 7.86, 12)])).toBe(false)
    expect(known.merge(12, [place('a', 'town', 'Interlaken', 46.6863, 7.8632, 14)])).toBe(true)
    expect(known.byId.get('a')).toMatchObject({ rank: 12, latitude: 46.6863, zoom: 12 })
    // A coarser tile doesn't move it back.
    known.merge(8, [place('a', 'town', 'Interlaken', 46.7, 7.9, 11)])
    expect(known.byId.get('a')).toMatchObject({ rank: 11, latitude: 46.6863, zoom: 12 })
  })

  it('merges the same name mapped twice close together, but not far apart or of another sort', () => {
    const known = new KnownPlaces()
    known.merge(12, [
      place('a', 'village', 'Wengen', 46.605, 7.921, 12),
      place('b', 'hamlet', 'Wengen', 46.606, 7.922, 11),
      place('c', 'village', 'Wengen', 48.6, 9.1),
      place('d', 'peak', 'Wengen', 46.605, 7.921, 1)
    ])
    expect([...known.byId.keys()].sort()).toEqual(['a', 'c', 'd'])
    expect(known.byId.get('a')!.kind).toBe('village')
  })

  it('takes only the most important names of a crowded tile', () => {
    const known = new KnownPlaces()
    known.merge(10, [
      ...Array.from({ length: 300 }, (_, i) => place(`v${i}`, 'village', `V${i}`, 46 + i * 0.001, 8, 11 + i)),
      ...Array.from({ length: 90 }, (_, i) => place(`p${i}`, 'peak', `P${i}`, 46 + i * 0.001, 8, 1, i * 10)),
      place('bern', 'city', 'Bern', 46.95, 7.44, 5)
    ])
    expect(known.byId.size).toBe(MAX_PLACES_PER_TILE + MAX_PEAKS_PER_TILE)
    expect(known.byId.has('bern')).toBe(true)
    expect(known.byId.has('v299')).toBe(false)
    expect(known.byId.has('p89')).toBe(true)
    expect(known.byId.has('p0')).toBe(false)
  })

  it('orders by importance, and summits by height', () => {
    const known = new KnownPlaces()
    known.merge(10, [
      place('hamlet', 'hamlet', 'Alpiglen', 46.6, 8),
      place('eiger', 'peak', 'Eiger', 46.577, 8.005, 1, 3970),
      place('village', 'village', 'Grindelwald', 46.62, 8.04),
      place('town', 'town', 'Interlaken', 46.69, 7.86),
      place('bern', 'city', 'Bern', 46.95, 7.44, 5),
      place('canton', 'state', 'Canton of Bern', 46.8, 7.6, 5),
      place('ch', 'country', 'Switzerland', 46.8, 8.2, 2),
      place('jungfrau', 'peak', 'Jungfrau', 46.537, 7.962, 1, 4158)
    ])
    expect([...known.byId.values()].sort(comparePriority).map((p) => p.id)).toEqual(['ch', 'bern', 'canton', 'town', 'jungfrau', 'eiger', 'village', 'hamlet'])
  })

  it('shows important places from farther away', () => {
    const known = new KnownPlaces()
    known.merge(12, [place('minor', 'peak', 'Minor', 46.5, 8, 5), place('eiger', 'peak', 'Eiger', 46.577, 8.005, 1, 3970)])
    const get = (id: string) => known.byId.get(id)!
    expect(rangeOf(get('eiger'))).toBeGreaterThan(rangeOf(get('minor')))
    // Standing out in a wider tile raises it.
    const before = rangeOf(get('eiger'))
    expect(known.merge(8, [place('eiger', 'peak', 'Eiger', 46.577, 8.005, 1, 3970)])).toBe(true)
    expect(rangeOf(get('eiger'))).toBeGreaterThan(before)
    const range = (kind: PlaceNameKind, rank: number) => rangeOf({ kind, rank, reach: 0 })
    expect(range('city', 2)).toBeGreaterThan(range('city', 7))
    expect(range('city', 7)).toBeGreaterThan(range('town', 12))
    expect(range('town', 12)).toBeGreaterThan(range('village', 11))
    // Areas only show from high up.
    expect(minRangeOf({ kind: 'country' })).toBeGreaterThan(minRangeOf({ kind: 'state' }))
    expect(minRangeOf({ kind: 'city' })).toBe(0)
  })
})

describe('overlaps', () => {
  it('counts boxes closer than the padding', () => {
    const a = { x: 0, y: 0, width: 100, height: 20 }
    expect(overlaps(a, { x: 50, y: 10, width: 100, height: 20 })).toBe(true)
    expect(overlaps(a, { x: 0, y: 40, width: 100, height: 20 }, 4)).toBe(false)
    expect(overlaps(a, { x: 103, y: 0, width: 40, height: 20 }, 4)).toBe(true)
    expect(overlaps(a, { x: 103, y: 0, width: 40, height: 20 }, 0)).toBe(false)
  })
})

describe('RateLimiter', () => {
  it('allows up to the limit per window and says when the next request fits', () => {
    const limiter = new RateLimiter(5, 60_000)
    limiter.record(3, 0)
    limiter.record(1, 10_000)
    expect(limiter.wait(1, 20_000)).toBe(0)
    limiter.record(1, 20_000)
    // Full: the first three age out at 60 s.
    expect(limiter.wait(1, 30_000)).toBe(30_000)
    expect(limiter.wait(3, 30_000)).toBe(30_000)
    // Four more need the request from 10 s gone too.
    expect(limiter.wait(4, 30_000)).toBe(40_000)
    expect(limiter.wait(3, 60_000)).toBe(0)
  })
})
