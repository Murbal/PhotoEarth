// The color scale of the elevation overlay, for the shader and the legend. Pure.
import type { Units } from '@shared/types'
import { FEET_PER_METER } from './units'

/**
 * Meters above sea level and their sRGB colors. Close together low down, where most land is;
 * the same everywhere, so that two places can be compared. app.css has them for the swatch.
 */
export const ELEVATION_STOPS: ReadonlyArray<readonly [meters: number, rgb: readonly [number, number, number]]> = [
  [0, [42, 127, 142]],
  [250, [63, 158, 87]],
  [500, [166, 201, 74]],
  [1000, [242, 211, 79]],
  [2000, [232, 131, 58]],
  [3000, [163, 57, 107]],
  [4500, [244, 236, 247]]
]

/** The stops in equal steps, as the legend draws them. */
export const ELEVATION_GRADIENT = `linear-gradient(90deg, ${ELEVATION_STOPS.map(([, rgb]) => `rgb(${rgb.join(', ')})`).join(', ')})`

/** Every other stop, the first and last among them: evenly spaced under the gradient. */
export function elevationLabels(units: Units): string[] {
  const shown = ELEVATION_STOPS.filter((_, i) => i % 2 === 0).map(([meters]) =>
    (units === 'imperial' ? Math.round((meters * FEET_PER_METER) / 100) * 100 : meters).toLocaleString('en-US')
  )
  return [...shown.slice(0, -1), `${shown.at(-1)} ${units === 'imperial' ? 'ft' : 'm'}`]
}
