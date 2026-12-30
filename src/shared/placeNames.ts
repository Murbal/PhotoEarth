/** TileJSON of the OpenStreetMap vector tiles the place names come from (free, no key). */
export const DEFAULT_PLACE_NAMES_URL = 'https://tiles.openfreemap.org/planet'
/** Finest zoom the names are read from; the names in bigger zooms aren't worth their tiles. */
export const PLACE_TILE_MAX_ZOOM = 12

/**
 * A usable TileJSON address, or null. Any host serving the OpenMapTiles layout works; plain
 * http only for one on this computer.
 */
export function placeNamesUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1000) return null
  try {
    const url = new URL(value.trim())
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? value.trim() : null
  } catch {
    return null
  }
}
