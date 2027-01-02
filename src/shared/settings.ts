import { DEFAULT_PLACE_NAMES_URL, placeNamesUrl } from './placeNames'
import type {
  CameraView,
  CompositionGuide,
  FrameAspect,
  HomeRangeMode,
  HomeRangeSettings,
  ImageryType,
  LightPollutionSourceId,
  NightSkySettings,
  OverlayId,
  QualityOverrides,
  QualityPreset,
  SceneSettings,
  ScrollGesture,
  SensorId,
  Settings,
  SlopeSurface,
  ViewfinderSettings,
  ViewshedColorMode,
  ViewshedSettings
} from './types'

/** Bernese Oberland, looking north-east across the Lauterbrunnen valley towards the Jungfrau. */
export const DEFAULT_VIEW: CameraView = {
  longitude: 7.8,
  latitude: 46.48,
  height: 6500,
  heading: 55,
  pitch: -15,
  roll: 0
}

export const QUALITY_PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra']
export const SCROLL_GESTURES: readonly ScrollGesture[] = ['auto', 'pan', 'zoom']
export const LIGHT_POLLUTION_SOURCES: readonly LightPollutionSourceId[] = ['atlas-2025', 'black-marble']
/** Hosts of the light pollution tiles, allowed by the CSP (src/main/security.ts). */
export const LIGHT_POLLUTION_ORIGINS: readonly string[] = ['https://djlorenz.github.io', 'https://gibs.earthdata.nasa.gov']
export const OVERLAYS: readonly OverlayId[] = ['none', 'clouds', 'rain', 'light-pollution', 'elevation', 'slopes']
export const SLOPE_SURFACES: readonly SlopeSurface[] = ['photo', 'clay']
export const IMAGERY_TYPES: readonly ImageryType[] = ['roadmap', 'terrain']
export const SENSOR_IDS: readonly SensorId[] = ['ff', 'apsc', 'apsc-canon', 'm43', '1in', 'mf44', 'phone', 'custom']
export const FRAME_ASPECTS: readonly FrameAspect[] = ['native', '3:2', '4:3', '1:1', '4:5', '5:4', '16:9', '65:24']
export const COMPOSITION_GUIDES: readonly CompositionGuide[] = ['none', 'thirds', 'phi', 'center', 'diagonals']
/** Focal length range of the viewfinder, mm. */
export const FOCAL_RANGE = { min: 8, max: 800 } as const
/** Custom sensor dimension range, mm. */
export const SENSOR_SIZE_RANGE = { min: 1, max: 120 } as const
export const VIEWSHED_COLOR_MODES: readonly ViewshedColorMode[] = ['distance', 'solid']
/** Viewshed analysis radius range, meters (1 km – 100 km). */
export const VIEWSHED_RADIUS_RANGE = { min: 1000, max: 100000 } as const
/** Viewshed target / viewer height offset range above ground, meters. */
export const VIEWSHED_OFFSET_RANGE = { min: 0, max: 500 } as const
export const HOME_RANGE_MODES: readonly HomeRangeMode[] = ['out', 'back', 'both']
/** Longest journeys to choose from, minutes. */
export const HOME_RANGE_MINUTES: readonly number[] = [30, 45, 60, 75, 90, 120, 150, 180]
export const HOME_RANGE_FLEXIBLE: readonly number[] = [0, 30, 60, 120]
export const HOME_RANGE_WALKS: readonly number[] = [5, 10, 15, 30, 45, 60]
/** Minimum Galactic Core altitude range for the astro dark-window setting, degrees. */
export const MIN_CORE_ALTITUDE_RANGE = { min: 0, max: 45 } as const
/** 3D night sky brightness / exposure multiplier range. */
export const NIGHT_SKY_BRIGHTNESS_RANGE = { min: 0.4, max: 2.5 } as const
/**
 * Detail shadow range override, meters; 0 turns detail shadows off. Ultra uses 2500; past
 * ~5 km one shadow map spreads too thin for buildings and the heightmap shades terrain anyway.
 */
export const DETAIL_SHADOW_RANGE = { min: 0, max: 5000 } as const

export const EMPTY_OVERRIDES: QualityOverrides = {
  maximumScreenSpaceError: null,
  shadowMapSize: null,
  shadowCascades: null,
  softShadows: null,
  detailShadowDistance: null,
  terrainShadowResolution: null,
  msaaSamples: null,
  fxaa: null,
  resolutionScale: null
}

export function defaultViewfinder(): ViewfinderSettings {
  return { sensor: 'ff', customSensor: { width: 36, height: 24 }, focalLength: 50, aspect: 'native', portrait: false, guide: 'thirds' }
}

export function defaultViewshed(): ViewshedSettings {
  return { radius: 15000, targetOffset: 1.7, viewerOffset: 1.7, opacity: 0.45, colorMode: 'distance', showRings: true }
}

export function defaultHomeRange(): HomeRangeSettings {
  return { home: null, mode: 'out', maxMinutes: 90, leave: 480, homeBy: 1320, flexible: 60, walkMinutes: 15, opacity: 0.6, stopNames: true }
}

export function defaultNightSky(): NightSkySettings {
  return { enabled: true, labels: true, brightness: 1.25 }
}

export function defaultScene(): SceneSettings {
  return {
    overlay: 'none',
    lightPollution: { opacity: 0.5, source: 'atlas-2025' },
    weatherLayer: { opacity: 0.5 },
    elevationLayer: { opacity: 0.5 },
    slopeSurface: 'photo',
    placeLabels: true,
    paths: false,
    lighting: 'sun',
    shadows: true,
    nightSky: defaultNightSky(),
    imagery: 'roadmap',
    showSunIndicator: false,
    showMoonIndicator: false,
    showMilkyWayIndicator: false
  }
}

export function defaultSettings(): Settings {
  return {
    version: 2,
    ...defaultScene(),
    units: 'metric',
    coordFormat: 'decimal',
    theme: 'dark',
    quality: {
      preset: 'high',
      overrides: { ...EMPTY_OVERRIDES },
      devicePixelRatioAware: false,
      showFps: false
    },
    navigation: {
      inertia: 0.8,
      speedMultiplier: 1,
      invertFlyY: false,
      minClearance: 2,
      scrollGesture: 'auto'
    },
    lastCamera: null,
    placeNamesUrl: DEFAULT_PLACE_NAMES_URL,
    forecast: true,
    astro: { minCoreAltitude: 5, allowLowMoon: false },
    viewfinder: defaultViewfinder(),
    horizon: { moon: true, milkyWay: true, peakNames: true },
    viewshed: defaultViewshed(),
    homeRange: defaultHomeRange(),
    bookmarkIncludeTime: true,
    showLocationMarkers: true,
    onboardingComplete: false
  }
}

type Json = unknown

const isObject = (v: Json): v is Record<string, Json> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const finite = (v: Json): v is number => typeof v === 'number' && Number.isFinite(v)

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function num(v: Json, fallback: number, min = -Infinity, max = Infinity): number {
  return finite(v) ? clamp(v, min, max) : fallback
}

function bool(v: Json, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function oneOf<T extends string>(v: Json, options: readonly T[], fallback: T): T {
  return typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fallback
}

function choice(v: Json, options: readonly number[], fallback: number): number {
  return finite(v) && options.includes(v) ? v : fallback
}

function nullableNum(v: Json, min: number, max: number): number | null {
  return finite(v) ? clamp(v, min, max) : null
}

function nullableBool(v: Json): boolean | null {
  return typeof v === 'boolean' ? v : null
}

export function sanitizeCameraView(v: Json): CameraView | null {
  if (!isObject(v)) return null
  const { longitude, latitude, height, heading, pitch, roll } = v
  if (![longitude, latitude, height, heading, pitch, roll].every(finite)) return null
  return {
    longitude: clamp(longitude as number, -180, 180),
    latitude: clamp(latitude as number, -90, 90),
    height: clamp(height as number, -500, 5e7),
    heading: heading as number,
    pitch: clamp(pitch as number, -90, 90),
    roll: roll as number
  }
}

export function sanitizeViewfinder(v: Json): ViewfinderSettings {
  const d = defaultViewfinder()
  const r = isObject(v) ? v : {}
  const custom = isObject(r.customSensor) ? r.customSensor : {}
  const size = (x: Json, fallback: number) => num(x, fallback, SENSOR_SIZE_RANGE.min, SENSOR_SIZE_RANGE.max)
  return {
    sensor: oneOf(r.sensor, SENSOR_IDS, d.sensor),
    customSensor: { width: size(custom.width, d.customSensor.width), height: size(custom.height, d.customSensor.height) },
    focalLength: num(r.focalLength, d.focalLength, FOCAL_RANGE.min, FOCAL_RANGE.max),
    aspect: oneOf(r.aspect, FRAME_ASPECTS, d.aspect),
    portrait: bool(r.portrait, d.portrait),
    guide: oneOf(r.guide, COMPOSITION_GUIDES, d.guide)
  }
}

export function sanitizeHomeRange(v: Json): HomeRangeSettings {
  const d = defaultHomeRange()
  const r = isObject(v) ? v : {}
  const home = isObject(r.home) ? r.home : {}
  return {
    home:
      finite(home.longitude) && finite(home.latitude)
        ? { longitude: clamp(home.longitude, -180, 180), latitude: clamp(home.latitude, -85, 85) }
        : null,
    mode: oneOf(r.mode, HOME_RANGE_MODES, d.mode),
    maxMinutes: choice(r.maxMinutes, HOME_RANGE_MINUTES, d.maxMinutes),
    leave: Math.round(num(r.leave, d.leave, 0, 1439)),
    homeBy: Math.round(num(r.homeBy, d.homeBy, 0, 1439)),
    flexible: choice(r.flexible, HOME_RANGE_FLEXIBLE, d.flexible),
    walkMinutes: choice(r.walkMinutes, HOME_RANGE_WALKS, d.walkMinutes),
    opacity: num(r.opacity, d.opacity, 0.1, 0.9),
    stopNames: bool(r.stopNames, d.stopNames)
  }
}

/** The overlay of settings and compositions saved while each had its own switch and could be on together. */
function overlayBefore(r: Record<string, Json>): OverlayId {
  const on = (v: Json): v is Record<string, Json> => isObject(v) && v.enabled === true
  // Light pollution came first: it hid light on slopes and lay under the weather.
  if (on(r.lightPollution)) return 'light-pollution'
  if (on(r.weatherLayer)) return r.weatherLayer.show === 'rain' ? 'rain' : 'clouds'
  if (r.lighting !== 'flat' && (r.lightPreview === 'photo' || r.lightPreview === 'clay')) return 'slopes'
  return 'none'
}

export function sanitizeScene(raw: Json): SceneSettings {
  const d = defaultScene()
  const r = isObject(raw) ? raw : {}
  const lp = isObject(r.lightPollution) ? r.lightPollution : {}
  const wx = isObject(r.weatherLayer) ? r.weatherLayer : {}
  const el = isObject(r.elevationLayer) ? r.elevationLayer : {}
  const ns = isObject(r.nightSky) ? r.nightSky : {}
  return {
    overlay: oneOf(r.overlay, OVERLAYS, overlayBefore(r)),
    lightPollution: {
      opacity: num(lp.opacity, d.lightPollution.opacity, 0, 1),
      source: oneOf(lp.source, LIGHT_POLLUTION_SOURCES, d.lightPollution.source)
    },
    weatherLayer: { opacity: num(wx.opacity, d.weatherLayer.opacity, 0, 1) },
    elevationLayer: { opacity: num(el.opacity, d.elevationLayer.opacity, 0, 1) },
    slopeSurface: oneOf(r.slopeSurface ?? r.lightPreview, SLOPE_SURFACES, d.slopeSurface),
    placeLabels: bool(r.placeLabels, d.placeLabels),
    paths: bool(r.paths, d.paths),
    lighting: oneOf(r.lighting, ['sun', 'flat'], d.lighting),
    shadows: bool(r.shadows, d.shadows),
    nightSky: {
      enabled: bool(ns.enabled, d.nightSky.enabled),
      labels: bool(ns.labels, d.nightSky.labels),
      brightness: num(ns.brightness, d.nightSky.brightness, NIGHT_SKY_BRIGHTNESS_RANGE.min, NIGHT_SKY_BRIGHTNESS_RANGE.max)
    },
    imagery: oneOf(r.imagery, IMAGERY_TYPES, d.imagery),
    showSunIndicator: bool(r.showSunIndicator, d.showSunIndicator),
    showMoonIndicator: bool(r.showMoonIndicator, d.showMoonIndicator),
    showMilkyWayIndicator: bool(r.showMilkyWayIndicator, d.showMilkyWayIndicator)
  }
}

/**
 * Coerces untrusted JSON (from disk or IPC) into a valid Settings object.
 * Unknown keys are dropped; missing or invalid values fall back to defaults.
 */
export function sanitizeSettings(raw: Json): Settings {
  const d = defaultSettings()
  const r = isObject(raw) ? raw : {}
  const q = isObject(r.quality) ? r.quality : {}
  const o = isObject(q.overrides) ? q.overrides : {}
  const n = isObject(r.navigation) ? r.navigation : {}
  const horizon = isObject(r.horizon) ? r.horizon : {}
  const astro = isObject(r.astro) ? r.astro : {}
  const vs = isObject(r.viewshed) ? r.viewshed : {}
  const cascades = o.shadowCascades === 1 || o.shadowCascades === 4 ? o.shadowCascades : null
  const scene = sanitizeScene(r)
  // Every setting is saved, also untouched ones: what still has version 1's default gets the new one.
  if (r.version === 1) {
    if (scene.lightPollution.opacity === 0.6) scene.lightPollution.opacity = d.lightPollution.opacity
    if (scene.weatherLayer.opacity === 0.8) scene.weatherLayer.opacity = d.weatherLayer.opacity
  }

  return {
    version: 2,
    ...scene,
    units: oneOf(r.units, ['metric', 'imperial'], d.units),
    coordFormat: oneOf(r.coordFormat, ['decimal', 'dms'], d.coordFormat),
    theme: oneOf(r.theme, ['dark', 'light'], d.theme),
    quality: {
      preset: oneOf(q.preset, QUALITY_PRESETS, d.quality.preset),
      overrides: {
        maximumScreenSpaceError: nullableNum(o.maximumScreenSpaceError, 1, 64),
        shadowMapSize: nullableNum(o.shadowMapSize, 512, 8192),
        shadowCascades: cascades,
        softShadows: nullableBool(o.softShadows),
        // Shadows of buildings and trees used to have their own switch.
        detailShadowDistance: r.detailShadows === false ? 0 : nullableNum(o.detailShadowDistance, DETAIL_SHADOW_RANGE.min, DETAIL_SHADOW_RANGE.max),
        terrainShadowResolution: nullableNum(o.terrainShadowResolution, 128, 1024),
        msaaSamples: nullableNum(o.msaaSamples, 1, 8),
        fxaa: nullableBool(o.fxaa),
        resolutionScale: nullableNum(o.resolutionScale, 0.25, 2)
      },
      devicePixelRatioAware: bool(q.devicePixelRatioAware, d.quality.devicePixelRatioAware),
      showFps: bool(q.showFps, d.quality.showFps)
    },
    navigation: {
      inertia: num(n.inertia, d.navigation.inertia, 0, 0.95),
      speedMultiplier: num(n.speedMultiplier, d.navigation.speedMultiplier, 0.1, 10),
      invertFlyY: bool(n.invertFlyY, d.navigation.invertFlyY),
      minClearance: num(n.minClearance, d.navigation.minClearance, 0.5, 100),
      scrollGesture: oneOf(n.scrollGesture, SCROLL_GESTURES, d.navigation.scrollGesture)
    },
    lastCamera: sanitizeCameraView(r.lastCamera),
    placeNamesUrl: placeNamesUrl(r.placeNamesUrl) ?? d.placeNamesUrl,
    forecast: bool(r.forecast, d.forecast),
    astro: {
      minCoreAltitude: num(astro.minCoreAltitude, d.astro.minCoreAltitude, MIN_CORE_ALTITUDE_RANGE.min, MIN_CORE_ALTITUDE_RANGE.max),
      allowLowMoon: bool(astro.allowLowMoon, d.astro.allowLowMoon)
    },
    viewfinder: sanitizeViewfinder(r.viewfinder),
    horizon: {
      moon: bool(horizon.moon, d.horizon.moon),
      milkyWay: bool(horizon.milkyWay, d.horizon.milkyWay),
      peakNames: bool(horizon.peakNames, d.horizon.peakNames)
    },
    viewshed: {
      radius: num(vs.radius, d.viewshed.radius, VIEWSHED_RADIUS_RANGE.min, VIEWSHED_RADIUS_RANGE.max),
      targetOffset: num(vs.targetOffset, d.viewshed.targetOffset, VIEWSHED_OFFSET_RANGE.min, VIEWSHED_OFFSET_RANGE.max),
      viewerOffset: num(vs.viewerOffset, d.viewshed.viewerOffset, VIEWSHED_OFFSET_RANGE.min, VIEWSHED_OFFSET_RANGE.max),
      opacity: num(vs.opacity, d.viewshed.opacity, 0, 1),
      colorMode: oneOf(vs.colorMode, VIEWSHED_COLOR_MODES, d.viewshed.colorMode),
      showRings: bool(vs.showRings, d.viewshed.showRings)
    },
    homeRange: sanitizeHomeRange(r.homeRange),
    bookmarkIncludeTime: bool(r.bookmarkIncludeTime, d.bookmarkIncludeTime),
    showLocationMarkers: bool(r.showLocationMarkers, d.showLocationMarkers),
    onboardingComplete: bool(r.onboardingComplete, d.onboardingComplete)
  }
}
