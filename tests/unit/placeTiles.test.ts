import { PbfWriter } from 'pbf'
import { describe, expect, it, vi } from 'vitest'
import { createNetwork, type HttpClient } from '../../src/host/network'
import { parsePlaceTile, parseTileJson, tileUrl } from '../../src/host/placeTiles'

type Props = Record<string, string | number>
interface Point {
  id: number
  x: number
  y: number
  props: Props
}

/** Encodes point layers as a Mapbox vector tile. */
function encode(layers: Record<string, Point[]>): Uint8Array {
  const tile = new PbfWriter()
  for (const [name, points] of Object.entries(layers)) {
    const keys: string[] = []
    const values: Array<string | number> = []
    const index = <T>(list: T[], v: T) => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1)
    const layer = new PbfWriter()
    layer.writeVarintField(15, 2)
    layer.writeStringField(1, name)
    layer.writeVarintField(5, 4096)
    for (const p of points) {
      const f = new PbfWriter()
      f.writeVarintField(1, p.id)
      f.writePackedVarint(2, Object.entries(p.props).flatMap(([k, v]) => [index(keys, k), index(values, v)]))
      f.writeVarintField(3, 1)
      f.writePackedVarint(4, [9, p.x << 1, p.y << 1])
      layer.writeBytesField(2, f.finish())
    }
    for (const k of keys) layer.writeStringField(3, k)
    for (const v of values) {
      const value = new PbfWriter()
      if (typeof v === 'string') value.writeStringField(1, v)
      else value.writeDoubleField(3, v)
      layer.writeBytesField(4, value.finish())
    }
    tile.writeBytesField(3, layer.finish())
  }
  return tile.finish()
}

const TILE = { source: 'https://a.example/planet', z: 12, x: 2139, y: 1447 }
const bytes = encode({
  place: [
    { id: 1, x: 2048, y: 2048, props: { class: 'village', name: 'Grindelwald', rank: 11 } },
    { id: 2, x: 0, y: 0, props: { class: 'city', name: 'Genève', 'name:en': 'Geneva', rank: 2 } },
    { id: 3, x: 0, y: 0, props: { class: 'island', name: 'Ufenau', rank: 1 } },
    { id: 4, x: 0, y: 0, props: { class: 'town', rank: 1 } }
  ],
  mountain_peak: [
    { id: 5, x: 10, y: 10, props: { class: 'peak', name: 'Mönch', 'name:en': 'Moench', 'name:latin': 'Mönch', ele: 4107, rank: 1 } },
    { id: 6, x: 10, y: 10, props: { class: 'saddle', name: 'Jungfraujoch', ele: 3471, rank: 1 } }
  ],
  water: [{ id: 7, x: 1, y: 1, props: { class: 'lake', name: 'Brienzersee' } }]
})

describe('place tiles', () => {
  it('reads settlements in English and summits by their local name', () => {
    const places = parsePlaceTile(bytes, TILE)
    expect(places.map((p) => [p.id, p.name, p.rank, p.elevation])).toEqual([
      ['village:1', 'Grindelwald', 11, null],
      ['city:2', 'Geneva', 2, null],
      ['peak:5', 'Mönch', 1, 4107]
    ])
    // The middle of the tile around the Eiger.
    expect(places[0].location.latitude).toBeCloseTo(46.588, 2)
    expect(places[0].location.longitude).toBeCloseTo(8.042, 2)
  })

  it('takes an empty tile, and rejects one that is something else', () => {
    expect(parsePlaceTile(new Uint8Array(), TILE)).toEqual([])
    expect(() => parsePlaceTile(new TextEncoder().encode('<!doctype html><html></html>'), TILE)).toThrow()
  })

  it('reads TileJSON', () => {
    const source = parseTileJson({ tiles: ['https://t.example/v1/{z}/{x}/{y}.pbf?key=k'], attribution: '© A' })!
    expect(source.attribution).toBe('© A')
    expect(tileUrl(source.template, TILE)).toBe('https://t.example/v1/12/2139/1447.pbf?key=k')
    for (const bad of [null, {}, { tiles: ['ftp://t.example/{z}/{x}/{y}'] }, { tiles: ['https://t.example/tile'] }]) expect(parseTileJson(bad)).toBeNull()
  })
})

describe('place tile requests', () => {
  function client(json: { status: number; body: string }, tile: { status: number; body: Uint8Array }) {
    const request = vi.fn(async () => json)
    const requestBytes = vi.fn(async () => tile)
    return { request, requestBytes, network: createNetwork({ request, requestBytes, isOnline: () => true, singleHop: null as never } satisfies HttpClient) }
  }
  const json = { status: 200, body: JSON.stringify({ tiles: ['https://t.example/{z}/{x}/{y}'], attribution: '© A' }) }

  it('asks for the TileJSON once, also for tiles loading at the same time', async () => {
    const { network, request, requestBytes } = client(json, { status: 200, body: bytes })
    const [a] = await Promise.all([network.placeTile(TILE), network.placeTile({ ...TILE, x: 2140 })])
    expect(a).toMatchObject({ ok: true, data: { attribution: '© A', places: [{ name: 'Grindelwald' }, {}, {}] } })
    expect(request).toHaveBeenCalledTimes(1)
    expect(requestBytes).toHaveBeenCalledTimes(2)
  })

  it('counts a missing tile as empty', async () => {
    const { network } = client(json, { status: 404, body: new Uint8Array() })
    expect(await network.placeTile(TILE)).toEqual({ ok: true, data: { places: [], attribution: '© A' } })
  })

  it('tells a wrong address from an outage, and asks again after a failure', async () => {
    const notJson = client({ status: 200, body: '<html>' }, { status: 200, body: bytes })
    expect(await notJson.network.placeTile(TILE)).toMatchObject({ ok: false, error: { status: 'invalid' } })
    await notJson.network.placeTile(TILE)
    expect(notJson.request).toHaveBeenCalledTimes(2)
    expect(await client({ status: 403, body: '' }, { status: 200, body: bytes }).network.placeTile(TILE)).toMatchObject({ error: { status: 'forbidden' } })
    expect(await client({ status: 0, body: '' }, { status: 200, body: bytes }).network.placeTile(TILE)).toMatchObject({ error: { status: 'error' } })
    expect(await client(json, { status: 503, body: new Uint8Array() }).network.placeTile(TILE)).toMatchObject({ error: { status: 'error' } })
  })
})
