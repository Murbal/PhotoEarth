import type { SkyBand } from '../lib/sun'

/** Slider shading for each sky band. */
export const BAND_COLORS: Record<SkyBand, string> = {
  night: '#0d1222',
  astronomical: '#17203f',
  nautical: '#27386f',
  blue: '#3f6cc4',
  goldenTwilight: '#cc7f5c',
  golden: '#efb060',
  day: '#a5cbe8'
}
