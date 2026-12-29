// Fog and low cloud read off an Open-Meteo forecast (pure): one level layer with a base, a top and
// a cover, and how far one sees in the air around it.

import { FOG_MIN_COVER, FOG_MIN_DEPTH, FOG_TOP_RANGE, HAZE_VISIBILITY_RANGE } from '@shared/settings'
import type { AirSettings, FogDensity, FogLayer, WeatherSeries } from '@shared/types'
import { hourIndex } from './weather'

const HOUR = 3600_000

/** Cloud with a base above this height over the ground isn't low cloud anymore, meters. */
const LOW_CLOUD = 3000
/** Percent of cloud below which a level counts as clear. */
const TRACE = 15
/** Rising air condenses 125 m higher per °C between temperature and dew point. */
const CONDENSATION = 125
/** Fog depth where no level above has cloud: that of the mixed air at the ground, within these bounds. */
const FOG_DEPTH = { min: FOG_MIN_DEPTH, max: 300, unknown: 150 }
/** Depth of low cloud the levels are too coarse to show. */
const CLOUD_DEPTH = 300
/** Cloud starting this close above the ground belongs to fog on it. */
const NEAR_GROUND = 400

export interface ForecastLayer extends FogLayer {
  kind: 'fog' | 'cloud'
}

/** What is drawn: a layer, and how far one can see outside it (km; null: no haze). */
export interface AirNow {
  layer: FogLayer | null
  haze: number | null
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** Rain, snow and showers also cut visibility below 1 km; that isn't fog. */
function isFog(code: number | null, visibility: number | null): boolean {
  if (code === 45 || code === 48) return true
  return visibility !== null && visibility < 1000 && (code === null || code < 50)
}

const fogDensity = (visibility: number | null): FogDensity => (visibility === null ? 'medium' : visibility < 200 ? 'dense' : visibility < 600 ? 'medium' : 'thin')

/** The lowest stretch of cloudy levels over the ground: heights above sea level, and its densest cover. */
function cloudStretch(s: WeatherSeries, i: number, ground: number): { base: number; top: number; cover: number } | null {
  const levels = (s.levels ?? [])
    .map((l) => ({ height: l.height[i], cloud: l.cloud[i] }))
    .filter((l): l is { height: number; cloud: number } => l.height !== null && l.cloud !== null && l.height > ground + 20)
    .sort((a, b) => a.height - b.height)
  const low = levels.filter((l) => l.height <= ground + LOW_CLOUD)
  const peak = Math.max(0, ...low.map((l) => l.cloud))
  if (peak < TRACE) return null
  const edge = Math.max(TRACE / 2, peak / 2)
  const first = levels.findIndex((l) => l.cloud >= edge)
  let last = first
  while (last + 1 < levels.length && levels[last + 1].cloud >= edge) last++
  const crossing = (a: { height: number; cloud: number }, b: { height: number; cloud: number }) =>
    lerp(a.height, b.height, (edge - a.cloud) / (b.cloud - a.cloud))
  const base = first === 0 ? levels[0].height : crossing(levels[first - 1], levels[first])
  const top = last === levels.length - 1 ? levels[last].height : crossing(levels[last], levels[last + 1])
  return { base, top, cover: Math.max(...levels.slice(first, last + 1).map((l) => l.cloud)) }
}

/** The fog or low cloud of one forecast hour, or null when it has none. */
export function layerOfHour(s: WeatherSeries, i: number): ForecastLayer | null {
  const lowest = s.levels?.[0]?.height[i] ?? null
  const ground = s.elevation ?? lowest
  if (ground === null) return null
  const stretch = cloudStretch(s, i, ground)
  const visibility = s.visibility[i]
  const temperature = s.temperature[i]
  const dewPoint = s.dewPoint[i]
  if (isFog(s.weatherCode[i], visibility)) {
    const mixed = s.boundaryLayer?.[i] ?? null
    const depth = clamp(mixed ?? FOG_DEPTH.unknown, FOG_DEPTH.min, FOG_DEPTH.max)
    const top = stretch && stretch.base <= ground + NEAR_GROUND ? Math.max(stretch.top, ground + depth) : ground + depth
    return { kind: 'fog', fogBase: null, fogTop: clamp(top, FOG_TOP_RANGE.min, FOG_TOP_RANGE.max), fogCover: 1, fogDensity: fogDensity(visibility) }
  }
  const total = s.cloudLow[i] ?? 0
  const cover = Math.max(total, stretch?.cover ?? 0) / 100
  if (cover < FOG_MIN_COVER || (!stretch && total < 2 * TRACE)) return null
  const condensation = ground + CONDENSATION * Math.max(0, (temperature ?? 0) - (dewPoint ?? 0))
  let base: number
  let top: number
  if (stretch) {
    top = stretch.top
    // Cloudy down to the lowest level: the surface says better where it begins.
    base = stretch.base <= ground + NEAR_GROUND ? Math.max(condensation, ground + FOG_MIN_DEPTH) : stretch.base
  } else {
    base = Math.max(condensation, ground + 2 * FOG_MIN_DEPTH)
    top = base + CLOUD_DEPTH
  }
  if (base > ground + LOW_CLOUD) return null
  top = clamp(Math.max(top, ground + 2 * FOG_MIN_DEPTH), FOG_TOP_RANGE.min, FOG_TOP_RANGE.max)
  return { kind: 'cloud', fogBase: Math.min(base, top - FOG_MIN_DEPTH), fogTop: top, fogCover: Math.min(1, cover), fogDensity: 'dense' }
}

/** The layer at an instant: it rises, sinks, gathers and breaks up from hour to hour. */
export function layerAt(s: WeatherSeries, utc: number): ForecastLayer | null {
  if (hourIndex(s, utc) < 0) return null
  const x = clamp((utc - s.time[0]) / HOUR, 0, s.time.length - 1)
  const i = Math.floor(x)
  const t = x - i
  const a = layerOfHour(s, i)
  const b = t > 0 ? layerOfHour(s, i + 1) : a
  const near = t < 0.5 ? a : b
  if (!a || !b) {
    const one = a ?? b
    if (!one) return null
    const cover = one.fogCover * (a ? 1 - t : t)
    return cover < FOG_MIN_COVER ? null : { ...one, fogCover: cover }
  }
  // Fog lifting into cloud, or the other way round: there's no way in between.
  if (a.fogBase === null || b.fogBase === null) if (a.fogBase !== b.fogBase) return near
  return {
    ...near!,
    fogBase: a.fogBase === null || b.fogBase === null ? null : lerp(a.fogBase, b.fogBase, t),
    fogTop: lerp(a.fogTop, b.fogTop, t),
    fogCover: lerp(a.fogCover, b.fogCover, t)
  }
}

/** Forecast visibility outside of fog, km; null in fog (it says nothing about the air above) or without a value. */
export function hazeAt(s: WeatherSeries, utc: number): number | null {
  if (hourIndex(s, utc) < 0) return null
  const x = clamp((utc - s.time[0]) / HOUR, 0, s.time.length - 1)
  const i = Math.floor(x)
  const t = x - i
  const of = (k: number): number | null => {
    const v = s.visibility[k] ?? null
    return v === null || isFog(s.weatherCode[k], v) ? null : v / 1000
  }
  const a = of(i)
  const b = t > 0 ? of(i + 1) : a
  const v = a !== null && b !== null ? lerp(a, b, t) : (a ?? b)
  return v === null ? null : clamp(v, HAZE_VISIBILITY_RANGE.min, HAZE_VISIBILITY_RANGE.max)
}

/** What to draw at an instant, from the forecast (null: none at hand) or from the values set by hand. */
export function airNow(air: AirSettings, forecast: WeatherSeries | null, utc: number): AirNow {
  if (air.source === 'manual') {
    const { fogBase, fogTop, fogCover, fogDensity: density } = air
    return { layer: air.fog ? { fogBase, fogTop, fogCover, fogDensity: density } : null, haze: air.haze ? air.visibility : null }
  }
  return {
    layer: air.fog && forecast ? layerAt(forecast, utc) : null,
    haze: air.haze && forecast ? hazeAt(forecast, utc) : null
  }
}

/** The settings that draw `now` without a forecast: for compositions, which keep the air they were captured in. */
export function fixedAir(air: AirSettings, now: AirNow): AirSettings {
  if (air.source === 'manual') return { ...air }
  const layer = now.layer ?? air
  return {
    source: 'manual',
    fog: now.layer !== null,
    fogBase: layer.fogBase,
    fogTop: layer.fogTop,
    fogCover: layer.fogCover,
    fogDensity: layer.fogDensity,
    haze: now.haze !== null,
    visibility: now.haze ?? air.visibility
  }
}

/** The first hour after `utc` with fog, or with low cloud over at least half the sky, or null. */
export function nextLayer(s: WeatherSeries, utc: number): { utc: number; layer: ForecastLayer } | null {
  for (let i = 0; i < s.time.length; i++) {
    if (s.time[i] <= utc) continue
    const layer = layerOfHour(s, i)
    if (layer && (layer.kind === 'fog' || layer.fogCover >= 0.5)) return { utc: s.time[i], layer }
  }
  return null
}
