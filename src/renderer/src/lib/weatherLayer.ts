// What the weather layer shows: which part of which model, for which instants.
import type { OverlayId } from '@shared/types'
import { WEATHER_MODELS, type WeatherModel, type WeatherRun, type WeatherWindow } from '@shared/weatherGrid'
import { MOSAIC_MIN_REACH_M, mosaicReach } from './lightPollutionSources'

const METERS_PER_DEGREE = 111_195
/** Farther than this from the view center nothing is drawn: seen only from space. */
const MAX_REACH_M = 2_500_000
/** Loaded beyond what the view needs, so that small moves load nothing. */
const MARGIN = 1.3

export type WeatherShown = 'clouds' | 'rain'

/** What the weather layer draws for an overlay; null for the others. */
export function shownWeather(overlay: OverlayId): WeatherShown | null {
  return overlay === 'clouds' || overlay === 'rain' ? overlay : null
}

/** The layer fades in between these heights above the ground: lower down a cell fills the view. */
export const WEATHER_MIN_AGL = 1000
const WEATHER_FULL_AGL = 2500

/** 0 near the ground, 1 from high up. */
export function weatherFade(heightAgl: number | null): number {
  if (heightAgl === null) return 0
  const t = Math.min(1, Math.max(0, (heightAgl - WEATHER_MIN_AGL) / (WEATHER_FULL_AGL - WEATHER_MIN_AGL)))
  return t * t * (3 - 2 * t)
}

export interface WeatherView {
  longitude: number
  latitude: number
  heightAgl: number
}

/** Beyond this many times the camera's height the ground is a thin strip at the horizon. */
const REACH_PER_HEIGHT = 12

/** How far around the view center the view needs weather, meters. */
export const weatherReach = (heightAgl: number): number =>
  Math.min(MAX_REACH_M, mosaicReach(heightAgl), Math.max(MOSAIC_MIN_REACH_M, REACH_PER_HEIGHT * heightAgl))

/** The cells of `model` within `reach` of a point; null when it doesn't cover all of them. */
export function weatherWindow(model: WeatherModel, longitude: number, latitude: number, reach: number): WeatherWindow | null {
  const dLat = reach / METERS_PER_DEGREE
  const cos = Math.cos(Math.min(89, Math.abs(latitude) + dLat) * (Math.PI / 180))
  const dLon = Math.min(180, dLat / cos)
  const row = (lat: number): number => (lat - model.south) / model.latitudeStep
  const column = (lon: number): number => (lon - model.west) / model.longitudeStep
  let r0 = Math.floor(row(latitude - dLat))
  let r1 = Math.ceil(row(latitude + dLat))
  const c0 = Math.floor(column(longitude - dLon))
  const c1 = Math.ceil(column(longitude + dLon))
  if (model.global) {
    r0 = Math.max(0, r0)
    r1 = Math.min(model.rows - 1, r1)
    return { row: r0, rows: r1 - r0 + 1, column: c0, columns: Math.min(model.columns, c1 - c0 + 1) }
  }
  if (r0 < 0 || c0 < 0 || r1 >= model.rows || c1 >= model.columns) return null
  return { row: r0, rows: r1 - r0 + 1, column: c0, columns: c1 - c0 + 1 }
}

/** Whether `outer` holds all of `inner` (both of the same model). */
export function windowHolds(model: WeatherModel, outer: WeatherWindow, inner: WeatherWindow): boolean {
  if (inner.row < outer.row || inner.row + inner.rows > outer.row + outer.rows) return false
  if (model.global && outer.columns === model.columns) return true
  let shift = inner.column - outer.column
  if (model.global) shift = ((shift % model.columns) + model.columns) % model.columns
  return shift >= 0 && shift + inner.columns <= outer.columns
}

/** A model that suits the view, with the cells it needs and, a little wider, those to load. */
export interface WeatherPlan {
  model: WeatherModel
  needs: WeatherWindow
  load: WeatherWindow
}

/** The models that cover the view, finest first. */
export function weatherPlans(view: WeatherView): WeatherPlan[] {
  const reach = weatherReach(view.heightAgl)
  return WEATHER_MODELS.flatMap((model) => {
    if (reach > model.maxReach) return []
    const needs = weatherWindow(model, view.longitude, view.latitude, reach)
    if (!needs) return []
    return [{ model, needs, load: weatherWindow(model, view.longitude, view.latitude, reach * MARGIN) ?? needs }]
  })
}

/** The window's edges for the shader: west, north, width and height in degrees, through the outer cells' centers. */
export function windowEdges(model: WeatherModel, w: WeatherWindow): { west: number; north: number; width: number; height: number } {
  return {
    west: model.west + w.column * model.longitudeStep,
    north: model.south + (w.row + w.rows - 1) * model.latitudeStep,
    width: (w.columns - 1) * model.longitudeStep,
    height: (w.rows - 1) * model.latitudeStep
  }
}

/**
 * The first step that can be shown. The file of the instant a forecast starts at has no rain and,
 * from most models, no clouds either, so the hour until this step shows this step's sky.
 */
export const FIRST_STEP = 1

/** The forecast steps around an instant: `index` and the next, and how far it is between them (0–1). */
export function stepsAt(run: WeatherRun, utc: number): { index: number; fraction: number } | null {
  const { times } = run
  if (utc < times[0] || utc > times[times.length - 1]) return null
  let index = 0
  while (index < times.length - 2 && times[index + 1] <= utc) index++
  return { index, fraction: (utc - times[index]) / (times[index + 1] - times[index]) }
}

/** Steps to load ahead: those within `hours` of an instant, nearest first, without the two around it. */
export function stepsNearby(run: WeatherRun, utc: number, hours: number): number[] {
  const at = stepsAt(run, utc)
  if (!at) return []
  return run.times
    .map((t, i) => ({ i, away: Math.abs(t - utc) }))
    .filter(({ i, away }) => i >= FIRST_STEP && away <= hours * 3600_000 && i !== at.index && i !== at.index + 1)
    .sort((a, b) => a.away - b.away)
    .map(({ i }) => i)
}

/** Hours the rain at step `i`, FIRST_STEP or later, adds up: since the step before. */
export const stepHours = (run: WeatherRun, i: number): number => (run.times[i] - run.times[i - 1]) / 3600_000

/** The sky between two steps. Rain is the later step's, which has what falls between them. */
export function blendSteps(a: Uint8Array, b: Uint8Array, fraction: number, out: Uint8Array): void {
  const f = Math.round(256 * fraction)
  for (let i = 0; i < out.length; i += 4) {
    out[i] = (a[i] * (256 - f) + b[i] * f) >> 8
    out[i + 1] = (a[i + 1] * (256 - f) + b[i + 1] * f) >> 8
    out[i + 2] = (a[i + 2] * (256 - f) + b[i + 2] * f) >> 8
    out[i + 3] = b[i + 3]
  }
}
