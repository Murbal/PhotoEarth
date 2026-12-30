import { VectorTile, type VectorTileFeature, type VectorTileLayer } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { placeNamesUrl } from '@shared/placeNames'
import type { PlaceName, PlaceNameKind, PlaceTileRequest } from '@shared/types'

/** `class` of the OpenMapTiles `place` layer → our kinds. The rest (islands, continents, …) isn't labeled. */
const PLACE_KINDS: Record<string, PlaceNameKind> = {
  country: 'country',
  state: 'state',
  province: 'state',
  city: 'city',
  town: 'town',
  village: 'village',
  suburb: 'suburb',
  hamlet: 'hamlet'
}
const PEAK_CLASSES = new Set(['peak', 'volcano'])
const MAX_NAME = 80

function text(...values: unknown[]): string | null {
  for (const v of values) if (typeof v === 'string' && v.trim()) return v.trim().slice(0, MAX_NAME)
  return null
}

const number = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function toPlace(feature: VectorTileFeature, kind: PlaceNameKind, name: string | null, tile: PlaceTileRequest): PlaceName | null {
  if (!name) return null
  const { geometry } = feature.toGeoJSON(tile.x, tile.y, tile.z)
  if (geometry.type !== 'Point') return null
  const [longitude, latitude] = geometry.coordinates
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  return {
    // The same OpenStreetMap object keeps its id across tiles and zooms.
    id: feature.id ? `${kind}:${feature.id}` : `${kind}:${name}:${latitude.toFixed(2)}:${longitude.toFixed(2)}`,
    name,
    kind,
    location: { latitude, longitude },
    rank: number(feature.properties.rank) ?? 99,
    elevation: kind === 'peak' ? number(feature.properties.ele) : null
  }
}

/** Reads the towns, areas and summits out of a vector tile in the OpenMapTiles layout. Throws on a malformed tile. */
export function parsePlaceTile(data: Uint8Array, tile: PlaceTileRequest): PlaceName[] {
  const layers = new VectorTile(new PbfReader(data)).layers as Record<string, VectorTileLayer | undefined>
  const out: PlaceName[] = []
  const add = (place: PlaceName | null) => {
    if (place) out.push(place)
  }
  const places = layers.place
  for (let i = 0; i < (places?.length ?? 0); i++) {
    const f = places!.feature(i)
    const p = f.properties
    const kind = Object.hasOwn(PLACE_KINDS, String(p.class)) ? PLACE_KINDS[String(p.class)] : null
    if (kind) add(toPlace(f, kind, text(p['name:en'], p.name_en, p['name:latin'], p.name), tile))
  }
  const peaks = layers.mountain_peak
  for (let i = 0; i < (peaks?.length ?? 0); i++) {
    const f = peaks!.feature(i)
    const p = f.properties
    // Summits keep their local name (Mönch, not Moench) where it's written in Latin letters.
    if (PEAK_CLASSES.has(String(p.class))) add(toPlace(f, 'peak', text(p['name:latin'], p['name:en'], p.name), tile))
  }
  return out
}

export interface TileSource {
  /** Tile address with {z}, {x} and {y}. */
  template: string
  attribution: string
}

/** The tile address and credit from a TileJSON document; null when it has none we can use. */
export function parseTileJson(json: unknown): TileSource | null {
  const raw = (json ?? {}) as { tiles?: unknown; attribution?: unknown }
  const template = Array.isArray(raw.tiles) ? placeNamesUrl(raw.tiles[0]) : null
  if (!template || !['{z}', '{x}', '{y}'].every((v) => template.includes(v))) return null
  return { template, attribution: typeof raw.attribution === 'string' ? raw.attribution.slice(0, 2000) : '' }
}

export function tileUrl(template: string, { z, x, y }: PlaceTileRequest): string {
  return template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
}
