// The numbers behind the fog and haze preview (pure): how far one sees, what color lit air has at
// a sun altitude, and a fog height that suits the terrain in view.

import type { FogDensity } from '@shared/types'
import { sunlightTint, type Rgb } from './lightPreview'

/** Contrast falls to 2 % at the meteorological visibility: extinction = 3.912 / visibility. */
const KOSCHMIEDER = 3.912

/** Extinction (1/m) of air one can see `visibility` meters through. */
export function extinction(visibility: number): number {
  return KOSCHMIEDER / Math.max(1, visibility)
}

/** How far one sees inside the fog, meters. */
export const FOG_VISIBILITY: Record<FogDensity, number> = { thin: 900, medium: 350, dense: 120 }

/** Haze thins out by a factor e over this height, meters. */
export const HAZE_SCALE_HEIGHT = 2000
/** Above this height (meters above sea level) the air clears as the camera climbs, instead of keeping the chosen visibility. */
const HAZE_REFERENCE_MAX = 1500

/** Extinction of the haze at the camera: the chosen visibility, for a camera within the range one can stand at. */
export function hazeAtCamera(visibility: number, cameraMsl: number): number {
  return extinction(visibility) * Math.exp(-Math.max(0, cameraMsl - HAZE_REFERENCE_MAX) / HAZE_SCALE_HEIGHT)
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => v + (b[i] - v) * t) as Rgb

/** Skylight in the air by sun altitude: night, the end of dusk, a sun on the horizon, day. */
const SKY: ReadonlyArray<{ altitude: number; color: Rgb }> = [
  { altitude: -16, color: [0.018, 0.024, 0.045] },
  { altitude: -7, color: [0.1, 0.12, 0.21] },
  { altitude: -1, color: [0.36, 0.38, 0.46] },
  { altitude: 6, color: [0.55, 0.59, 0.66] },
  { altitude: 25, color: [0.66, 0.71, 0.77] }
]

export interface AirLight {
  /** Light from the sky, reaching the air from all sides. */
  sky: Rgb
  /** Direct sunlight, before terrain shadows. */
  sun: Rgb
}

/** Colors of the light in fog and haze at an apparent sun altitude (degrees). Chosen to look right, not measured. */
export function airLight(altitude: number): AirLight {
  let sky = SKY[0].color
  for (let i = 1; i < SKY.length; i++) {
    const a = SKY[i - 1]
    const b = SKY[i]
    if (altitude >= a.altitude) sky = mix(a.color, b.color, Math.min(1, (altitude - a.altitude) / (b.altitude - a.altitude)))
  }
  const strength = 0.62 * smoothstep(-2.5, 3, altitude)
  return { sky: [...sky], sun: sunlightTint(altitude).map((c) => c * strength) as Rgb }
}

export interface HeightRange {
  min: number
  max: number
}

/**
 * How high the noise that shapes broken cloud reaches where it covers 0, 10, … 100 % of the area:
 * the quantiles of air_field in engine/airShaders.ts.
 */
const FIELD_QUANTILES = [0.94, 0.655, 0.603, 0.564, 0.531, 0.499, 0.468, 0.434, 0.396, 0.344, 0.06]

/** Cloud stands where the noise is above this, for a cover of 0–1. */
export function coverThreshold(cover: number): number {
  const x = Math.min(1, Math.max(0, cover)) * (FIELD_QUANTILES.length - 1)
  const i = Math.min(FIELD_QUANTILES.length - 2, Math.floor(x))
  return FIELD_QUANTILES[i] + (FIELD_QUANTILES[i + 1] - FIELD_QUANTILES[i]) * (x - i)
}

/** Lowest and highest ground among sampled heights, or null without any. */
export function heightRange(heights: ReadonlyArray<number | null>): HeightRange | null {
  const known = heights.filter((h): h is number => h !== null && Number.isFinite(h))
  if (known.length === 0) return null
  return { min: Math.min(...known), max: Math.max(...known) }
}

/** Fog over flat ground reaches this high, meters. */
const FLAT_FOG = 60

/**
 * A fog top for terrain between `range` (meters above sea level): high enough to fill the
 * valleys, low enough for the ridges to stand out.
 */
export function suggestFogTop(range: HeightRange): number {
  const top = range.min + Math.max(FLAT_FOG, (range.max - range.min) * 0.35)
  return Math.round(top / 10) * 10
}

/** Whether a fog top does something worth looking at here: more than a trace in the lowest valley, and not everything buried. */
export function fogTopFits(top: number, range: HeightRange): boolean {
  const relief = Math.max(range.max - range.min, 2 * FLAT_FOG)
  return top > range.min + relief * 0.12 && top < range.min + relief * 0.9
}

/** Range of the fog height slider: the terrain in view with room above, always including the current value. */
export function fogSliderRange(range: HeightRange | null, top: number): HeightRange {
  const r = range ?? { min: 0, max: 3000 }
  const min = Math.floor(Math.min(r.min, top) / 50) * 50
  const max = Math.ceil(Math.max(r.max, r.min + 300, top) / 50) * 50
  return { min, max }
}
