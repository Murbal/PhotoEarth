// Forecast grids for the weather layer: which models there are, and what main hands the renderer.
// The data are Open-Meteo's published files (CC BY 4.0) in its public AWS bucket, which needs no
// key and, unlike the forecast API (shared/weather.ts), counts no requests.

/** Two names of the same bucket: Chromium opens only six connections to each. */
export const WEATHER_GRID_URLS = ['https://openmeteo.s3.amazonaws.com/data_spatial/', 'https://openmeteo.s3.us-west-2.amazonaws.com/data_spatial/'] as const

export type WeatherModelId = 'meteofrance_arome_france_hd' | 'meteofrance_arpege_europe' | 'ncep_gfs013'

export interface WeatherModel {
  id: WeatherModelId
  label: string
  /** Who made the forecast, for the credit. */
  source: string
  /** Center of the south-western cell and the distance between cells, degrees. */
  south: number
  west: number
  latitudeStep: number
  longitudeStep: number
  rows: number
  columns: number
  /** The columns go all the way around the Earth. */
  global: boolean
  /** Used for views that reach at most this far, meters: finer grids get too big beyond. */
  maxReach: number
  /** Last bytes of a file that hold its directory and the layer's indexes, with a little to spare. */
  tailBytes: number
}

/** Finest first. */
export const WEATHER_MODELS: readonly WeatherModel[] = [
  {
    id: 'meteofrance_arome_france_hd',
    label: 'AROME, 1 km',
    source: 'Météo-France',
    south: 37.5,
    west: -12,
    latitudeStep: 0.01,
    longitudeStep: 0.01,
    rows: 1791,
    columns: 2801,
    global: false,
    maxReach: 300_000,
    tailBytes: 70_000
  },
  {
    id: 'meteofrance_arpege_europe',
    label: 'ARPEGE, 10 km',
    source: 'Météo-France',
    south: 20,
    west: -32,
    latitudeStep: 0.1,
    longitudeStep: 0.1,
    rows: 521,
    columns: 741,
    global: false,
    maxReach: 1_500_000,
    tailBytes: 42_000
  },
  {
    id: 'ncep_gfs013',
    label: 'GFS, 13 km',
    source: 'NOAA',
    south: -89.912125,
    west: -180,
    latitudeStep: (2 * 89.912125) / 1535,
    longitudeStep: 360 / 3072,
    rows: 1536,
    columns: 3072,
    global: true,
    maxReach: Infinity,
    tailBytes: 94_000
  }
]

export const weatherModel = (id: unknown): WeatherModel | null => WEATHER_MODELS.find((m) => m.id === id) ?? null

/** Part of a model's grid. `column` may be negative or past the end on a global one. */
export interface WeatherWindow {
  row: number
  column: number
  rows: number
  columns: number
}

/** Cells of the largest window main reads; a view's stays well below. */
export const MAX_WINDOW_CELLS = 2_500_000

/** A model's latest complete forecast. */
export interface WeatherRun {
  model: WeatherModelId
  /** When it was started, and the instants it has values for, ascending (UTC). */
  run: number
  times: number[]
}

export type WeatherRunResult = { status: 'ok'; run: WeatherRun } | { status: 'error' }

export interface WeatherGridRequest {
  model: WeatherModelId
  run: number
  time: number
  /** Hours of rain the values at `time` add up. */
  hours: number
  window: WeatherWindow
  /** Loaded in advance: requests someone waits for go first. */
  ahead?: boolean
}

/**
 * 'ok': four bytes per cell, rows from the north: low, mid and high cloud cover (0–255 for
 * 0–100 %) and rain (see rainByte). 'outside': the model has no values in part of the window.
 */
export type WeatherGridResult = { status: 'ok'; data: Uint8Array } | { status: 'outside' } | { status: 'error' }

/** Rain that fills the scale, mm/h. */
export const MAX_RAIN = 25

/** Rain in a byte: by its square root, so that drizzle keeps its steps. */
export const rainByte = (mmPerHour: number): number => Math.round(255 * Math.sqrt(Math.min(MAX_RAIN, Math.max(0, mmPerHour)) / MAX_RAIN))
export const cloudByte = (percent: number): number => Math.round(2.55 * Math.min(100, Math.max(0, percent)))
