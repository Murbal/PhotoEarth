import type { Bookmark } from '@shared/types'
import { haversine, type GeoPoint } from './profile'

/** A view is still "at" a location this close to its spot or its saved camera, meters. */
export const AT_LOCATION_M = 2000

/**
 * The location a capture belongs to: the first of `candidates` (ids, most deliberate first) that
 * the view is still at, or null. Locations stay open or were flown to long before a capture, so
 * having been selected isn't enough.
 */
export function captureLocation(
  candidates: ReadonlyArray<string | null>,
  bookmarks: readonly Bookmark[],
  camera: GeoPoint,
  target: GeoPoint | null
): Bookmark | null {
  for (const id of candidates) {
    const b = id ? bookmarks.find((x) => x.id === id) : undefined
    if (!b) continue
    const near = [haversine(camera, b.camera), haversine(camera, b.position), target ? haversine(target, b.position) : Infinity]
    if (Math.min(...near) <= AT_LOCATION_M) return b
  }
  return null
}
