// Saved viewfinder compositions (shots): sanitizers, portable PNG recipe serialization, and filename helpers. Pure.

import {
  defaultNightSky,
  defaultSettings,
  IMAGERY_TYPES,
  LIGHT_POLLUTION_SOURCES,
  LIGHT_PREVIEW_MODES,
  MAX_EXAGGERATION,
  MIN_EXAGGERATION,
  NIGHT_SKY_BRIGHTNESS_RANGE,
  sanitizeAir,
  sanitizeHikingTrails,
  sanitizeCameraView,
  sanitizeViewfinder
} from './settings'
import type {
  BookmarkTime,
  SavedShot,
  Settings,
  ShotMeta,
  ShotPatch,
  ShotRecipe,
  ShotSceneState
} from './types'

export const SHOT_RECIPE_VERSION = 1 as const
export const MAX_SHOTS = 200
export const MAX_SHOT_NAME = 200
export const MAX_SHOT_NOTES = 4000

const SHOT_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|avif)$/

type Json = unknown
const isObject = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: Json): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const bool = (v: Json, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)
const num = (v: Json, fallback: number, min = -Infinity, max = Infinity) => (finite(v) ? clamp(v, min, max) : fallback)
const oneOf = <T extends string>(v: Json, options: readonly T[], fallback: T): T =>
  typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fallback

function isoDate(v: Json, fallback: string): string {
  return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : fallback
}

export function sanitizeShotName(raw: Json, fallback = 'Untitled composition'): string {
  const name = typeof raw === 'string' ? raw.trim().slice(0, MAX_SHOT_NAME) : ''
  return name || fallback
}

function sanitizeShotTime(raw: Json, fallbackIso: string): BookmarkTime {
  if (!isObject(raw) || typeof raw.utc !== 'string' || Number.isNaN(Date.parse(raw.utc))) {
    return { utc: fallbackIso, timeZone: 'UTC' }
  }
  return {
    utc: new Date(raw.utc).toISOString(),
    timeZone: typeof raw.timeZone === 'string' && raw.timeZone.trim() ? raw.timeZone.trim().slice(0, 100) : 'UTC'
  }
}

export function defaultShotScene(): ShotSceneState {
  const d = defaultSettings()
  return {
    lighting: d.lighting,
    shadows: d.shadows,
    detailShadows: d.detailShadows,
    lightPreview: d.lightPreview,
    air: { ...d.air, source: 'manual' },
    verticalExaggeration: d.verticalExaggeration,
    imagery: d.imagery,
    placeLabels: d.placeLabels,
    lightPollution: { ...d.lightPollution },
    hikingTrails: { ...d.hikingTrails },
    nightSky: defaultNightSky(),
    showSunIndicator: d.showSunIndicator,
    showMoonIndicator: d.showMoonIndicator,
    showMilkyWayIndicator: d.showMilkyWayIndicator
  }
}

export function shotSceneFromSettings(settings: Settings): ShotSceneState {
  return {
    lighting: settings.lighting,
    shadows: settings.shadows,
    detailShadows: settings.detailShadows,
    lightPreview: settings.lightPreview,
    air: { ...settings.air },
    verticalExaggeration: settings.verticalExaggeration,
    imagery: settings.imagery,
    placeLabels: settings.placeLabels,
    lightPollution: { ...settings.lightPollution },
    hikingTrails: { ...settings.hikingTrails },
    nightSky: { ...settings.nightSky },
    showSunIndicator: settings.showSunIndicator,
    showMoonIndicator: settings.showMoonIndicator,
    showMilkyWayIndicator: settings.showMilkyWayIndicator
  }
}

export function sanitizeShotScene(raw: Json): ShotSceneState {
  const d = defaultShotScene()
  const r = isObject(raw) ? raw : {}
  const lp = isObject(r.lightPollution) ? r.lightPollution : {}
  const ns = isObject(r.nightSky) ? r.nightSky : {}
  return {
    lighting: oneOf(r.lighting, ['sun', 'flat'], d.lighting),
    shadows: bool(r.shadows, d.shadows),
    detailShadows: bool(r.detailShadows, d.detailShadows),
    lightPreview: oneOf(r.lightPreview, LIGHT_PREVIEW_MODES, d.lightPreview),
    // Compositions from before fog and haze existed were captured in clear air: the default.
    // Captured fog is kept as it looked then, never forecast anew.
    air: { ...sanitizeAir(r.air), source: 'manual' },
    verticalExaggeration: num(r.verticalExaggeration, d.verticalExaggeration, MIN_EXAGGERATION, MAX_EXAGGERATION),
    imagery: oneOf(r.imagery, IMAGERY_TYPES, d.imagery),
    placeLabels: bool(r.placeLabels, d.placeLabels),
    lightPollution: {
      enabled: bool(lp.enabled, d.lightPollution.enabled),
      opacity: num(lp.opacity, d.lightPollution.opacity, 0, 1),
      source: oneOf(lp.source, LIGHT_POLLUTION_SOURCES, d.lightPollution.source)
    },
    hikingTrails: sanitizeHikingTrails(r.hikingTrails),
    nightSky: {
      enabled: bool(ns.enabled, d.nightSky.enabled),
      constellations: bool(ns.constellations, d.nightSky.constellations),
      labels: bool(ns.labels, d.nightSky.labels),
      moonLabel: bool(ns.moonLabel, d.nightSky.moonLabel),
      brightness: num(ns.brightness, d.nightSky.brightness, NIGHT_SKY_BRIGHTNESS_RANGE.min, NIGHT_SKY_BRIGHTNESS_RANGE.max)
    },
    showSunIndicator: bool(r.showSunIndicator, d.showSunIndicator),
    showMoonIndicator: bool(r.showMoonIndicator, d.showMoonIndicator),
    showMilkyWayIndicator: bool(r.showMilkyWayIndicator, d.showMilkyWayIndicator)
  }
}

function sanitizeDirection(raw: Json): { azimuth: number; altitude: number } | null {
  if (!isObject(raw) || !finite(raw.azimuth) || !finite(raw.altitude)) return null
  const azimuth = raw.azimuth >= 0 && raw.azimuth < 360 ? raw.azimuth : ((raw.azimuth % 360) + 360) % 360
  return {
    azimuth,
    altitude: clamp(raw.altitude, -90, 90)
  }
}

export function sanitizeShotMeta(raw: Json): ShotMeta {
  const r = isObject(raw) ? raw : {}
  const target =
    isObject(r.target) && finite(r.target.latitude) && finite(r.target.longitude)
      ? { latitude: clamp(r.target.latitude, -90, 90), longitude: clamp(r.target.longitude, -180, 180) }
      : null
  const moonDir = sanitizeDirection(r.moon)
  const moon =
    moonDir && isObject(r.moon) && finite(r.moon.illumination)
      ? { ...moonDir, illumination: clamp(r.moon.illumination, 0, 1) }
      : null
  return {
    heightMsl: finite(r.heightMsl) ? clamp(r.heightMsl, -1000, 5e7) : null,
    heightAgl: finite(r.heightAgl) ? clamp(r.heightAgl, -1000, 5e7) : null,
    eyeLevel: bool(r.eyeLevel, false),
    target,
    sun: sanitizeDirection(r.sun),
    moon,
    milkyWay: sanitizeDirection(r.milkyWay)
  }
}

export function sanitizeSavedShot(raw: Json, now = new Date().toISOString()): SavedShot | null {
  if (!isObject(raw) || typeof raw.id !== 'string' || typeof raw.file !== 'string') return null
  if (!SHOT_FILE.test(raw.file) || !raw.file.startsWith(`${raw.id}.`)) return null
  const camera = sanitizeCameraView(raw.camera)
  if (!camera) return null
  const createdAt = isoDate(raw.createdAt, now)
  return {
    id: raw.id,
    name: sanitizeShotName(raw.name),
    createdAt,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, MAX_SHOT_NOTES) : '',
    file: raw.file,
    bytes: finite(raw.bytes) ? Math.max(0, Math.round(raw.bytes)) : 0,
    width: finite(raw.width) ? Math.max(0, Math.round(raw.width)) : 0,
    height: finite(raw.height) ? Math.max(0, Math.round(raw.height)) : 0,
    camera,
    viewfinder: sanitizeViewfinder(raw.viewfinder),
    time: sanitizeShotTime(raw.time, createdAt),
    scene: sanitizeShotScene(raw.scene),
    meta: sanitizeShotMeta(raw.meta),
    locationId: typeof raw.locationId === 'string' && raw.locationId ? raw.locationId.slice(0, 100) : null
  }
}

export function applyShotPatch(current: SavedShot, patch: Json): SavedShot | null {
  const p: Partial<Record<keyof ShotPatch, Json>> = isObject(patch) ? patch : {}
  const next: Record<string, Json> = { ...current }
  if (p.name !== undefined) next.name = p.name
  if (p.notes !== undefined) next.notes = p.notes
  if (p.locationId !== undefined) next.locationId = p.locationId
  const updated = sanitizeSavedShot(next, current.createdAt)
  if (!updated) return null
  return {
    ...updated,
    id: current.id,
    file: current.file,
    bytes: current.bytes,
    width: current.width,
    height: current.height,
    createdAt: current.createdAt,
    camera: current.camera,
    viewfinder: current.viewfinder,
    time: current.time,
    scene: current.scene,
    meta: current.meta
  }
}

/** Builds the portable recipe object embedded inside exported PNGs and copied JSON. */
export function buildShotRecipe(
  shot: Pick<SavedShot, 'name' | 'notes' | 'camera' | 'viewfinder' | 'time' | 'scene' | 'meta'> & { createdAt?: string }
): ShotRecipe {
  return {
    version: SHOT_RECIPE_VERSION,
    name: shot.name,
    notes: shot.notes,
    capturedAt: shot.createdAt ?? new Date().toISOString(),
    camera: shot.camera,
    viewfinder: shot.viewfinder,
    time: shot.time,
    scene: shot.scene,
    meta: shot.meta
  }
}

/** Parses and validates a JSON string extracted from a PhotoEarth PNG or clipboard. */
export function parseShotRecipe(rawJson: string): ShotRecipe | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  if (!isObject(parsed)) return null
  const camera = sanitizeCameraView(parsed.camera)
  if (!camera) return null
  const capturedAt = isoDate(parsed.capturedAt ?? parsed.createdAt, new Date().toISOString())
  return {
    version: SHOT_RECIPE_VERSION,
    name: sanitizeShotName(parsed.name),
    notes: typeof parsed.notes === 'string' ? parsed.notes.slice(0, MAX_SHOT_NOTES) : '',
    capturedAt,
    camera,
    viewfinder: sanitizeViewfinder(parsed.viewfinder),
    time: sanitizeShotTime(parsed.time, capturedAt),
    scene: sanitizeShotScene(parsed.scene),
    meta: sanitizeShotMeta(parsed.meta)
  }
}

/** Safe cross-platform filename stem for exporting a composition PNG. */
export function safeShotFilename(name: string): string {
  const withoutControls = Array.from(name, (ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('')
  const cleaned = withoutControls
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120)
  return cleaned || 'photoearth-composition'
}
