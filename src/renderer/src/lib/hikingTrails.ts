import { planMosaic, type LightPollutionSource, type MosaicPlan } from './lightPollutionSources'

/**
 * Marked hiking routes from OpenStreetMap, drawn by Waymarked Trails as transparent tiles.
 * Its usage policy asks for moderate access, cached tiles and a correct referrer: tiles are
 * only requested once the camera rests (a few small blocks, through the HTTP cache), and the main process sets the Referer (src/main/security.ts).
 */
export const HIKING_TRAILS: { id: string; imagery: LightPollutionSource['imagery'] } = {
  id: 'waymarked-trails',
  imagery: {
    url: 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png',
    tileSize: 256,
    maximumLevel: 17,
    bounds: { west: -180, south: -85.05, east: 180, north: 85.05 },
    credit:
      '<a href="https://hiking.waymarkedtrails.org" target="_blank">Waymarked Trails</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/de/deed.en" target="_blank">CC BY-SA</a>) © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>'
  }
}

/** The same credit for exported pictures. */
export const HIKING_TRAILS_CREDIT_TEXT = 'Hiking trails: Waymarked Trails (CC BY-SA) © OpenStreetMap'

/** Tiles across and down each level around the camera, and the one around the view center. */
export const TRAIL_TILES_ACROSS = 5
export const TRAIL_FOCUS_TILES_ACROSS = 7
/** The levels: one around the point the camera looks at, then three growing ones around the camera. */
export const TRAIL_LEVELS = 4
/** The level nearest the camera reaches at least this far, meters. */
const MIN_REACH_M = 500
/** Each level around the camera reaches this many times as far as the one before. */
const REACH_STEP = 4
/** Levels reaching farther are left out: their tiles are too coarse to follow a trail. */
export const TRAIL_MAX_REACH_M = 120_000

export interface TrailView {
  longitude: number
  latitude: number
  /** Camera height above the ground, meters. */
  heightAgl: number
  /** The point looked at, and how far it is from the camera, meters. */
  target: { longitude: number; latitude: number; distance: number } | null
  /** Half the wider angle of view, radians. */
  halfFov: number
}

/**
 * The tile blocks to draw, most detailed first where they overlap. Detail around the camera
 * falls off with distance as perspective does; the first level sharpens what the view is
 * centered on, however far away and however long the lens.
 */
export function planTrails(view: TrailView): Array<MosaicPlan | null> {
  const { imagery } = HIKING_TRAILS
  const plan = (longitude: number, latitude: number, reach: number, across: number) =>
    reach > TRAIL_MAX_REACH_M ? null : planMosaic(imagery, longitude, latitude, reach, across)
  const height = Math.max(0, view.heightAgl)
  const reaches = [1, REACH_STEP, REACH_STEP ** 2].map((k) => k * Math.max(MIN_REACH_M, 1.2 * height))
  const around = reaches.map((reach) => plan(view.longitude, view.latitude, reach, TRAIL_TILES_ACROSS))
  let focus: MosaicPlan | null = null
  if (view.target) {
    const { longitude, latitude, distance } = view.target
    focus = plan(longitude, latitude, Math.max(MIN_REACH_M / 2, distance * Math.tan(view.halfFov)), TRAIL_FOCUS_TILES_ACROSS)
    // Not worth its tiles where a level around the camera is as detailed.
    const covering = around[reaches.findIndex((reach) => reach >= distance)]
    if (focus && covering && focus.z <= covering.z) focus = null
  }
  return [focus, ...around]
}

/** World Web Mercator units (0–1, y from the north) of a point. */
export function worldMercator(longitude: number, latitude: number): { x: number; y: number } {
  const lat = (latitude * Math.PI) / 180
  return { x: longitude / 360 + 0.5, y: 0.5 - Math.asinh(Math.tan(lat)) / (2 * Math.PI) }
}

const WGS84_A = 6_378_137
const WGS84_E2 = 0.00669437999014

/** What the shader needs of the anchor: sine and cosine of its latitude, distance from the Earth's axis, meridian radius. */
export function anchorTerms(latitude: number): [sin: number, cos: number, axis: number, meridian: number] {
  const lat = (latitude * Math.PI) / 180
  const sin = Math.sin(lat)
  const cos = Math.cos(lat)
  const w = 1 - WGS84_E2 * sin * sin
  return [sin, cos, (WGS84_A / Math.sqrt(w)) * cos, (WGS84_A * (1 - WGS84_E2)) / w ** 1.5]
}

/**
 * Web Mercator offset from the anchor of a point at `east`, `north`, `up` meters in the
 * anchor's local frame. Everything is a difference from the anchor, so it keeps centimeters in
 * the shader's 32-bit floats, where world coordinates are off by a meter or more and would
 * make the lines jagged. The shader (HikingTrails.ts) does the same steps.
 */
export function mercatorOffset(latitude: number, east: number, north: number, up: number): { x: number; y: number } {
  const [sin, cos, axis, meridian] = anchorTerms(latitude)
  const dx = up * cos - north * sin
  const dz = north * cos + up * sin
  // Change of distance from the axis.
  const dp = (dx * (2 * axis + dx) + east * east) / (Math.hypot(axis + dx, east) + axis)
  const dLat = Math.atan2(dz * cos - dp * sin, meridian + dp * cos + dz * sin)
  // tanh of the difference in isometric latitude, then atanh as a series.
  const d = 2 * Math.cos(Math.asin(sin) + dLat / 2) * Math.sin(dLat / 2)
  const q = d / (1 - sin * (sin + d))
  const q2 = q * q
  return {
    x: Math.atan2(east, axis + dx) / (2 * Math.PI),
    y: -(q * (1 + q2 * (1 / 3 + q2 / 5))) / (2 * Math.PI)
  }
}

/**
 * How a level's texture coordinates follow from the offset to the anchor: at the anchor
 * (`u`, `v`) and per Mercator unit (`su`, `sv`). Takes the short way around the antimeridian.
 */
export function levelTransform(rect: readonly [number, number, number, number], anchor: { x: number; y: number }): [u: number, v: number, su: number, sv: number] {
  const [west, north, width, height] = rect
  const fromCenter = anchor.x - (west + width / 2)
  return [(fromCenter - Math.round(fromCenter)) / width + 0.5, (anchor.y - north) / height, 1 / width, 1 / height]
}
