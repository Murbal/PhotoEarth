// Colour and strength of the light in the slope light preview (pure). A surface gets
// `sky + sun · max(0, n·l)`, with n its normal and l the direction of the sun, as a factor on the
// photo's own colour. The numbers are chosen to look right rather than measured: a camera's
// exposure follows the light, so flat ground stays near its photo's brightness under a high sun,
// and a slope facing a low sun gets brighter than flat ground instead of everything going dark.

export type Rgb = [number, number, number]

export interface PreviewLight {
  sun: Rgb
  sky: Rgb
}

/** What a surface in shadow keeps of its colour. Same as the plain terrain shadows' tint. */
export const SKY_LIGHT: Rgb = [0.4, 0.44, 0.54]
/** Sunlight at the horizon, and once the sun is `WHITE_ALTITUDE` up. */
const LOW_SUN: Rgb = [1, 0.58, 0.3]
const WHITE_ALTITUDE = 25

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Hue of direct sunlight at an apparent sun altitude (degrees); red is always 1. */
export function sunlightTint(altitude: number): Rgb {
  const t = smoothstep(-2, WHITE_ALTITUDE, altitude)
  return LOW_SUN.map((c) => c + (1 - c) * t) as Rgb
}

/** The preview's light at an apparent sun altitude (degrees). */
export function previewLight(altitude: number): PreviewLight {
  const up = smoothstep(-1, 1, altitude)
  const strength = up * (1.2 - 0.48 * smoothstep(5, 50, altitude))
  return { sun: sunlightTint(altitude).map((c) => c * strength) as Rgb, sky: [...SKY_LIGHT] }
}
