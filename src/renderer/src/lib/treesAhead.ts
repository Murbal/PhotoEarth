// Whether trees stand in the way of an eye-level view (pure, no Cesium).

import { EARTH_RADIUS } from './terrainShadow'

/** Trees farther away than this belong to the scenery rather than block it (meters). */
const REACH = 500
/** The middle part of the picture that matters, as a share of its width. */
const MIDDLE = 0.5
const RAYS = 9
/** The camera is among trees when this close to some (meters). */
const UNDER = 4

export interface TreesAhead {
  /** Meters to the nearest trees in the way; 0 when the camera stands among them. */
  distance: number
  /** Their height (meters). */
  height: number
}

/** Ground height and what grows there, at a position; null outside the data. */
export type SurfaceSampler = (x: number, y: number) => { ground: number; tree: number } | null

export interface EyeView {
  x: number
  y: number
  height: number
  /** Radians: heading clockwise from north, pitch above the horizon, horizontal field of view. */
  heading: number
  pitch: number
  fov: number
}

/**
 * Trees that rise above the center of the picture in most of its middle part, before the ground
 * itself does. Null when the view is clear as far as the data can tell.
 */
export function treesAhead(eye: EyeView, sample: SurfaceSampler, step = 3): TreesAhead | null {
  const here = sample(eye.x, eye.y)
  if (here && here.tree > 0 && eye.height < here.ground + here.tree) return { distance: 0, height: here.tree }
  const found: TreesAhead[] = []
  const slope = Math.tan(Math.max(-1.4, Math.min(1.4, eye.pitch)))
  for (let r = 0; r < RAYS; r++) {
    const heading = eye.heading + (r / (RAYS - 1) - 0.5) * eye.fov * MIDDLE
    const dx = Math.sin(heading)
    const dy = Math.cos(heading)
    for (let d = UNDER; d <= REACH; d += step) {
      const s = sample(eye.x + dx * d, eye.y + dy * d)
      if (!s) break
      // Where the center of the picture passes above this place, on a curved earth.
      const line = eye.height + slope * d + (d * d) / (2 * EARTH_RADIUS)
      if (s.ground >= line) break
      if (s.tree > 0 && s.ground + s.tree >= line) {
        found.push({ distance: d, height: s.tree })
        break
      }
    }
  }
  if (found.length <= RAYS / 2) return null
  found.sort((a, b) => a.distance - b.distance)
  const { distance } = found[0]
  const heights = found.map((f) => f.height).sort((a, b) => a - b)
  return { distance, height: heights[heights.length >> 1] }
}
