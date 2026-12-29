export interface LonLat {
  longitude: number
  latitude: number
}

export const METERS_PER_DEGREE = 111_195

/** Straight-line walking speed, m/s: 4.5 km/h on paths about 30 % longer than the direct line. */
export const WALK_SPEED = 1.25 / 1.3

/** Meters between two nearby points on a flat map; `cos` of a latitude near both. */
export function flatDistance(lonA: number, latA: number, lonB: number, latB: number, cos: number): number {
  let dLon = Math.abs(lonA - lonB)
  if (dLon > 180) dLon = 360 - dLon
  return Math.hypot(latA - latB, dLon * cos) * METERS_PER_DEGREE
}

export const cosDeg = (latitude: number): number => Math.cos((latitude * Math.PI) / 180)
