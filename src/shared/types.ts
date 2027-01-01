// Types shared by the main, preload and renderer processes.

import type { CanopyBlockRequest, CanopyBlockResult } from './canopy'
import type { WeatherGridRequest, WeatherGridResult, WeatherModelId, WeatherRunResult } from './weatherGrid'
import type { ParsedLocation } from './coords'

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra'
export type Units = 'metric' | 'imperial'
export type CoordFormat = 'decimal' | 'dms'
export type Theme = 'dark' | 'light'
/** Google 2D map types draped on the terrain globe. Satellite isn't offered: Google doesn't serve it to EEA accounts. */
export type ImageryType = 'roadmap' | 'terrain'
export type LightingMode = 'sun' | 'flat'

/** Camera pose. Angles in degrees, height in meters above the WGS84 ellipsoid. */
export interface CameraView {
  longitude: number
  latitude: number
  height: number
  heading: number
  pitch: number
  roll: number
}

export interface QualityOverrides {
  maximumScreenSpaceError: number | null
  shadowMapSize: number | null
  shadowCascades: 1 | 4 | null
  softShadows: boolean | null
  /** Range of building/tree detail shadows near a low camera, meters (0 = off). */
  detailShadowDistance: number | null
  /** Cells per side of the terrain shadow grids. */
  terrainShadowResolution: number | null
  msaaSamples: number | null
  fxaa: boolean | null
  resolutionScale: number | null
}

export interface QualitySettings {
  preset: QualityPreset
  overrides: QualityOverrides
  /** Render at the device pixel ratio instead of CSS pixels. */
  devicePixelRatioAware: boolean
  showFps: boolean
}

export interface NavigationSettings {
  /** 0 = off, 1 = maximum glide. */
  inertia: number
  speedMultiplier: number
  invertFlyY: boolean
  /** Minimum camera clearance above the surface, meters. */
  minClearance: number
  /**
   * What scrolling on the map does: 'auto' pans with two fingers on a trackpad (pinch zooms)
   * and zooms with a mouse wheel; 'pan' and 'zoom' force one behavior for every device.
   */
  scrollGesture: ScrollGesture
}

export type ScrollGesture = 'auto' | 'pan' | 'zoom'

export type SensorId = 'ff' | 'apsc' | 'apsc-canon' | 'm43' | '1in' | 'mf44' | 'phone' | 'custom'
export type FrameAspect = 'native' | '3:2' | '4:3' | '1:1' | '4:5' | '5:4' | '16:9' | '65:24'
export type CompositionGuide = 'none' | 'thirds' | 'phi' | 'center' | 'diagonals'

/** Viewfinder mode: the simulated camera and how its frame is drawn. */
export interface ViewfinderSettings {
  sensor: SensorId
  /** Dimensions of the custom sensor, mm (landscape). */
  customSensor: { width: number; height: number }
  /** Focal length on the dial, mm (35 mm-equivalent for sensors that are specified that way). */
  focalLength: number
  aspect: FrameAspect
  portrait: boolean
  guide: CompositionGuide
}

/**
 * Where the light pollution overlay comes from. `atlas-YYYY`: David Lorenz's Light
 * Pollution Atlas for that year (modeled zenith sky brightness from VIIRS); `black-marble`:
 * NASA's VIIRS Black Marble 2016 (light emitted upward, not sky brightness).
 */
export type LightPollutionSourceId =
  | 'atlas-2025'
  | 'atlas-2024'
  | 'atlas-2023'
  | 'atlas-2022'
  | 'atlas-2020'
  | 'atlas-2016'
  | 'black-marble'

export interface LightPollutionSettings {
  enabled: boolean
  opacity: number
  source: LightPollutionSourceId
}

/** The weather layer: forecast clouds or rain draped on the ground. */
export interface WeatherLayerSettings {
  enabled: boolean
  show: 'clouds' | 'rain'
  opacity: number
}

/** Horizon panorama: what the strip chart draws over the skyline. */
export interface HorizonSettings {
  /** The moon's path for the same date. */
  moon: boolean
  /** The Milky Way arch and Galactic Core path for the same date. */
  milkyWay: boolean
  /** Names of the peaks on the skyline (Places API Nearby Search). */
  peakNames: boolean
}

/** Astrophotography dark-window preferences. */
export interface AstroSettings {
  /** Minimum Galactic Core altitude (degrees) for the dark-window calculation. */
  minCoreAltitude: number
  /** Allow a thin crescent moon (≤ 10 % illuminated) in the dark window. */
  allowLowMoon: boolean
}

/** 3D night sky simulation settings (Milky Way, Hipparcos stars, planets, constellations & sky labels). */
export interface NightSkySettings {
  /** Show the simulated 3D night sky (Milky Way, stars & planets). */
  enabled: boolean
  /** Draw IAU constellation stick-figures in the 3D sky. */
  constellations: boolean
  /** Draw terrain-occluded sky labels (Galactic Core, constellations, DSOs, bright stars & planets). */
  labels: boolean
  /** Draw a terrain-occluded label & subtle ring on the Moon once it is dark. */
  moonLabel: boolean
  /** Exposure / brightness multiplier (0.5 = subtle naked eye, 1.25 = default astro preview, up to 2.5). */
  brightness: number
}

/** Home Range: which way the journeys go. */
export type HomeRangeMode = 'out' | 'back' | 'both'

/** Home Range: how far public transport reaches from home. Clock times are minutes of the day, in the home's time zone. */
export interface HomeRangeSettings {
  home: { longitude: number; latitude: number } | null
  mode: HomeRangeMode
  /** Longest journey each way, minutes. */
  maxMinutes: number
  /** Leave home at. */
  leave: number
  /** Be home by. */
  homeBy: number
  /** How much later one may leave, or how much earlier be home, minutes. */
  flexible: number
  /** Longest walk at either end, minutes. */
  walkMinutes: number
  opacity: number
  /** Names of the stops in range on the map. */
  stopNames: boolean
}

export type ViewshedColorMode = 'distance' | 'solid'

/** Viewshed analysis overlay: line-of-sight visibility from a selected target point. */
export interface ViewshedSettings {
  /** Analysis radius, meters. */
  radius: number
  /** Target height offset above ground, meters (e.g. 1.7 m eye height, 0 m peak, 50 m tower/drone). */
  targetOffset: number
  /** Surrounding viewer height offset above ground, meters (e.g. 1.7 m standing photographer). */
  viewerOffset: number
  /** Overlay opacity (0–1). */
  opacity: number
  /** Distance-tinted visibility ('distance') or uniform tint ('solid'). */
  colorMode: ViewshedColorMode
  /** Draw concentric distance rings within the analysis radius. */
  showRings: boolean
}

export interface Settings {
  version: 1
  units: Units
  coordFormat: CoordFormat
  theme: Theme
  quality: QualitySettings
  navigation: NavigationSettings
  lastCamera: CameraView | null
  imagery: ImageryType
  /** Place names on the map. */
  placeLabels: boolean
  /** TileJSON address of the vector tiles the names on the map and the horizon come from. */
  placeNamesUrl: string
  /** Artificial night sky brightness overlay. */
  lightPollution: LightPollutionSettings
  /** Forecast clouds or rain on the map (loads the area in view from Open-Meteo's AWS bucket). */
  weatherLayer: WeatherLayerSettings
  verticalExaggeration: number
  lighting: LightingMode
  shadows: boolean
  /** Shadow-map detail (buildings, trees) on top of heightmap terrain shadows. */
  detailShadows: boolean
  /** Shades slopes by their angle to the sun, on the photo or on plain clay. */
  lightPreview: LightPreviewMode
  showSunIndicator: boolean
  /** Moon direction line on the map, like the sun's. */
  showMoonIndicator: boolean
  /** Galactic Core direction line on the map, like the sun's and moon's. */
  showMilkyWayIndicator: boolean
  /** Open-Meteo cloud, wind and visibility forecast in the time panel (sends the view center to Open-Meteo). */
  forecast: boolean
  /** Astrophotography / Milky Way dark-window preferences. */
  astro: AstroSettings
  /** 3D night sky simulation (Milky Way, stars, constellations & labels). */
  nightSky: NightSkySettings
  viewfinder: ViewfinderSettings
  horizon: HorizonSettings
  viewshed: ViewshedSettings
  homeRange: HomeRangeSettings
  /**
   * Trees drawn near a low camera where the 3D tiles are flat, from Meta / WRI tree heights; in
   * Tyrol, trees and buildings from Land Tirol's laser scan. Sends the area around the camera
   * to Meta's AWS bucket (and Land Tirol's map server).
   */
  trees: boolean
  /** Footpaths and tracks near the camera, on the ground and, more faintly, behind trees. */
  paths: boolean
  bookmarkIncludeTime: boolean
  /** Markers for the saved locations on the map. */
  showLocationMarkers: boolean
  onboardingComplete: boolean
}

export type LightPreviewMode = 'off' | 'photo' | 'clay'

export interface BookmarkTime {
  /** ISO 8601 UTC instant. */
  utc: string
  /** IANA zone of the bookmarked location at save time. */
  timeZone: string
}

export type LocationStatus = 'to-visit' | 'visited'

/** A point on the ground. Degrees; height in meters above the WGS84 ellipsoid. */
export interface GeoPosition {
  longitude: number
  latitude: number
  /**
   * Null while only estimated from the camera (bookmarks saved before locations had a
   * position); measured on the surface the next time the location is visited.
   */
  height: number | null
}

/** A reference photo, copied into the app's photo directory (never referenced by its original path). */
export interface LocationPhoto {
  id: string
  /** Stored file name, `<id>.<ext>`; the thumbnail is `<id>.thumb.jpg`. */
  file: string
  /** Original file name, for display only. */
  name: string
  bytes: number
  /** Pixel size as displayed (EXIF orientation applied). */
  width: number
  height: number
  addedAt: string
}

/**
 * A saved scouting location. It grew out of the view bookmarks: every bookmark is a location,
 * and a plain bookmark is one with no notes, tags or photos.
 */
export interface Bookmark {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  camera: CameraView
  time?: BookmarkTime
  /** Set when the view was saved in viewfinder mode: reopens framed with the same lens. */
  viewfinder?: ViewfinderSettings
  /** The spot itself (map marker): the pin or view center when saved. */
  position: GeoPosition
  status: LocationStatus
  notes: string
  /** Lowercase, unique. */
  tags: string[]
  /** Free text, e.g. "Sunrise, late October, after fresh snow". */
  bestTime: string
  photos: LocationPhoto[]
}

export interface NewBookmark {
  name: string
  camera: CameraView
  time?: BookmarkTime
  viewfinder?: ViewfinderSettings
  position?: GeoPosition
  status?: LocationStatus
  notes?: string
  tags?: string[]
  bestTime?: string
}

/** Editable fields. `null` clears the saved time or lens. Photos change only through addPhoto/removePhoto. */
export interface BookmarkPatch {
  name?: string
  camera?: CameraView
  time?: BookmarkTime | null
  viewfinder?: ViewfinderSettings | null
  position?: GeoPosition
  status?: LocationStatus
  notes?: string
  tags?: string[]
  bestTime?: string
}

/** A photo to import: the original file's bytes and a JPEG thumbnail made by the renderer. */
export interface PhotoUpload {
  name: string
  data: Uint8Array
  thumb: Uint8Array
  width: number
  height: number
}

export type PhotoResult = { ok: true; bookmark: Bookmark } | { ok: false; error: string }

/** A file chosen in the native photo picker: a one-time token, never its path. */
export interface PickedPhoto {
  token: string
  name: string
  bytes: number
}

export type PickedPhotoData = { ok: true; data: Uint8Array } | { ok: false; error: string }

/** Where this device is, as reported by the operating system. */
export interface DeviceLocation {
  latitude: number
  longitude: number
  /** Radius of the error circle, in meters. */
  accuracy: number
}

export type DeviceLocationResult = { ok: true; location: DeviceLocation } | { ok: false; error: string }

/** A saved elevation profile path, on its own or attached to a location. */
export interface SavedProfile {
  id: string
  name: string
  createdAt: string
  /** The clicked vertices, with their surface heights (ellipsoidal) when known. */
  points: GeoPosition[]
  /** The location it belongs to, or null for a general profile. */
  locationId: string | null
}

export interface NewProfile {
  name: string
  points: GeoPosition[]
  locationId?: string | null
}

export interface ProfilePatch {
  name?: string
  locationId?: string | null
}

/** Scene rendering settings captured with a viewfinder composition so the exact view can be reconstructed. */
export interface ShotSceneState {
  lighting: LightingMode
  shadows: boolean
  detailShadows: boolean
  lightPreview: LightPreviewMode
  verticalExaggeration: number
  imagery: ImageryType
  placeLabels: boolean
  lightPollution: LightPollutionSettings
  nightSky: NightSkySettings
  showSunIndicator: boolean
  showMoonIndicator: boolean
  showMilkyWayIndicator: boolean
}

/** Instantaneous sky & vantage readings at capture time, for comparing compositions. */
export interface ShotMeta {
  /** Camera elevation above sea level, meters. */
  heightMsl: number | null
  /** Camera height above the rendered surface, meters. */
  heightAgl: number | null
  /** Whether eye-level mode was active when captured. */
  eyeLevel: boolean
  /** Point the camera looked at (view center), when known. */
  target: LatLng | null
  /** Sun azimuth & altitude at capture instant (degrees). */
  sun: { azimuth: number; altitude: number } | null
  /** Moon azimuth, altitude (degrees) & illumination fraction (0..1). */
  moon: { azimuth: number; altitude: number; illumination: number } | null
  /** Galactic Core azimuth & altitude (degrees). */
  milkyWay: { azimuth: number; altitude: number } | null
}

/** Portable exact view recipe embedded inside exported composition PNGs (iTXt `PhotoEarth` chunk). */
export interface ShotRecipe {
  version: 1
  name: string
  notes: string
  capturedAt: string
  camera: CameraView
  viewfinder: ViewfinderSettings
  time: BookmarkTime
  scene: ShotSceneState
  meta: ShotMeta
}

/** A saved viewfinder composition: cropped image + exact view reconstruction details. */
export interface SavedShot {
  id: string
  name: string
  createdAt: string
  notes: string
  /** Stored image file in the photo store (`<id>.png`), served via photo://local/<file>. */
  file: string
  bytes: number
  width: number
  height: number
  camera: CameraView
  viewfinder: ViewfinderSettings
  time: BookmarkTime
  scene: ShotSceneState
  meta: ShotMeta
  locationId: string | null
}

/** Payload sent from the renderer to save a captured viewfinder composition. */
export interface NewShotUpload {
  name: string
  notes?: string
  camera: CameraView
  viewfinder: ViewfinderSettings
  time: BookmarkTime
  scene: ShotSceneState
  meta: ShotMeta
  locationId?: string | null
  data: Uint8Array
  thumb: Uint8Array
  width: number
  height: number
}

export interface ShotPatch {
  name?: string
  notes?: string
  locationId?: string | null
}

export type ShotResult = { ok: true; shot: SavedShot } | { ok: false; error: string }
export type ExportShotResult = { ok: true; cancelled?: boolean; fileName?: string } | { ok: false; error: string }

/** A stretch of a route without a gap. */
export interface RouteLine {
  /** Longitude, latitude, longitude, latitude, … in degrees. */
  points: number[]
  /** Meters above sea level at each point, as the file has them; null without any. */
  elevations: number[] | null
}

/** A route or recorded track imported from a GPX file. */
export interface SavedRoute {
  id: string
  name: string
  createdAt: string
  lines: RouteLine[]
  /** Index into ROUTE_COLORS. */
  color: number
  /** Drawn on the map. */
  visible: boolean
}

export type NewRoute = Pick<SavedRoute, 'name' | 'lines' | 'color'>
export type RoutePatch = Partial<Pick<SavedRoute, 'name' | 'visible'>>
export type RouteResult = { ok: true; route: SavedRoute } | { ok: false; error: string }

export interface ApiKeys {
  googleApiKey: string | null
  cesiumIonToken: string | null
}

export interface SecretsStatus {
  /** OS-backed encryption (DPAPI / Keychain / libsecret) is available. */
  encryptionAvailable: boolean
  /** Electron safeStorage backend (Linux only, otherwise "os"). */
  backend: string
  /** True when keys can only be held for this session (never written in plaintext). */
  memoryOnly: boolean
  hasGoogleApiKey: boolean
  hasCesiumIonToken: boolean
}

export type CheckStatus =
  | 'ok'
  | 'missing'
  | 'invalid'
  | 'disabled'
  | 'quota'
  | 'offline'
  | 'forbidden'
  | 'error'

export interface ApiCheck {
  status: CheckStatus
  message: string
}

export interface ValidationResult {
  mapTiles: ApiCheck
  places: ApiCheck
  ion: ApiCheck
}

export interface LatLng {
  latitude: number
  longitude: number
}

export interface PlaceSuggestion {
  placeId: string
  mainText: string
  secondaryText: string
}

export interface PlaceDetails {
  location: LatLng
  viewport?: { low: LatLng; high: LatLng }
}

/** Kinds of names on the map. `state` is any first-level area: a state, canton or province. */
export type PlaceNameKind = 'country' | 'state' | 'city' | 'town' | 'village' | 'suburb' | 'hamlet' | 'peak'

/** A named place from a vector tile. */
export interface PlaceName {
  id: string
  name: string
  kind: PlaceNameKind
  location: LatLng
  /**
   * 1 = most important. For countries, states, cities and towns, ranks up to 10 compare
   * worldwide. Higher ones, and all ranks of summits, only compare places near each other in
   * tiles of one zoom.
   */
  rank: number
  /** Summits only: meters above sea level, where known. */
  elevation: number | null
}

/** A web map tile, and the TileJSON address of the tiles it is from. */
export interface PlaceTileRequest {
  source: string
  z: number
  x: number
  y: number
}

export interface PlaceTile {
  places: PlaceName[]
  /** The source's credit (HTML). */
  attribution: string
}

/** Kinds of ways drawn on the 3D view: footpaths (and steps, cycle and bridle paths), and forest or farm tracks. */
export type PathKind = 'path' | 'track'

export interface PathLine {
  kind: PathKind
  bridge: boolean
  /** Longitude, latitude, longitude, latitude, … in degrees. */
  points: number[]
}

export interface PathTile {
  lines: PathLine[]
  /** The source's credit (HTML). */
  attribution: string
}

export interface AutocompleteRequest {
  input: string
  sessionToken: string
  bias?: LatLng
}

/** Hourly forecast at one point (Open-Meteo). Columns line up with `time`; null where the model has no value. */
export interface WeatherSeries {
  /** The model grid cell the values are for. */
  latitude: number
  longitude: number
  /** Meters above sea level of that cell. */
  elevation: number | null
  /** UTC instants (ms) on the hour. */
  time: number[]
  /** Cloud cover in percent: below ~2 km, ~2–6 km, above ~6 km. */
  cloudLow: (number | null)[]
  cloudMid: (number | null)[]
  cloudHigh: (number | null)[]
  /** Meters. */
  visibility: (number | null)[]
  /** 10 m above ground, m/s; direction it blows from, degrees. */
  windSpeed: (number | null)[]
  windGusts: (number | null)[]
  windDirection: (number | null)[]
  /** Percent; mm over the preceding hour. */
  precipitationProbability: (number | null)[]
  precipitation: (number | null)[]
  /** 2 m above ground, °C, %. */
  temperature: (number | null)[]
  dewPoint: (number | null)[]
  humidity: (number | null)[]
  /** WMO weather interpretation code (45, 48: fog). */
  weatherCode: (number | null)[]
}

export interface WeatherRequest {
  /** 1–3 points, answered in the same order. */
  points: LatLng[]
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: ApiCheck }

/** Where a Google Maps short link leads: the full URL and what it parses to. */
export interface ResolvedMapsLink {
  url: string
  location: ParsedLocation
}

export interface AppInfo {
  version: string
  platform: string
  /** Referer sent with Google requests (for referrer-restricted keys). */
  googleReferer: string
  /** Dev-only toggle (PHOTOEARTH_NO_3D_TILES=1): skip loading Photorealistic 3D Tiles. */
  disable3dTiles?: boolean
  /** bookmarks.json couldn't be read on this start: renamed aside, or left in place because that failed too. */
  bookmarksUnreadable?: 'set-aside' | 'in-place' | null
}

/** Commands sent from the main-process menu to the renderer. */
export type MenuCommand =
  | 'open-settings'
  | 'open-palette'
  | 'open-shortcuts'
  | 'toggle-fps'
  | 'save-bookmark'
  | 'toggle-bookmarks'
  | 'toggle-time-panel'
  | 'toggle-viewfinder'
  | 'capture-viewfinder'
  | 'open-compositions'

export interface PhotoEarthApi {
  info(): Promise<AppInfo>
  settings: {
    get(): Promise<Settings>
    set(settings: Settings): Promise<void>
    /** Best-effort synchronous flush, used while the window unloads. */
    flush(settings: Settings): void
  }
  keys: {
    get(): Promise<ApiKeys>
    set(keys: Partial<ApiKeys>): Promise<SecretsStatus>
    status(): Promise<SecretsStatus>
    validate(keys: ApiKeys): Promise<ValidationResult>
  }
  /** Saved scouting locations (formerly view bookmarks). */
  bookmarks: {
    list(): Promise<Bookmark[]>
    create(bookmark: NewBookmark): Promise<Bookmark>
    update(id: string, patch: BookmarkPatch): Promise<Bookmark | null>
    /** Also deletes the location's photos and its attached profiles. */
    remove(id: string): Promise<boolean>
    addPhoto(id: string, photo: PhotoUpload): Promise<PhotoResult>
    /** Opens the native file picker for photos to add to a location; [] when cancelled. */
    pickPhotos(id: string): Promise<PickedPhoto[]>
    /** Reads a file chosen in the picker (each token works once). */
    readPickedPhoto(token: string): Promise<PickedPhotoData>
    removePhoto(id: string, photoId: string): Promise<Bookmark | null>
  }
  profiles: {
    list(): Promise<SavedProfile[]>
    create(profile: NewProfile): Promise<SavedProfile | null>
    update(id: string, patch: ProfilePatch): Promise<SavedProfile | null>
    remove(id: string): Promise<boolean>
  }
  /** Imported GPX routes. */
  routes: {
    list(): Promise<SavedRoute[]>
    create(route: NewRoute): Promise<RouteResult>
    update(id: string, patch: RoutePatch): Promise<SavedRoute | null>
    remove(id: string): Promise<boolean>
  }
  shots: {
    list(): Promise<SavedShot[]>
    create(shot: NewShotUpload): Promise<ShotResult>
    update(id: string, patch: ShotPatch): Promise<SavedShot | null>
    remove(id: string): Promise<boolean>
    /** Saves the composition PNG (with embedded exact-view metadata) to disk or shares it. */
    exportImage(id: string): Promise<ExportShotResult>
  }
  places: {
    autocomplete(request: AutocompleteRequest): Promise<Result<PlaceSuggestion[]>>
    details(placeId: string, sessionToken: string): Promise<Result<PlaceDetails>>
    /** The named places in one vector tile (for map labels and the horizon's peaks; no key). */
    tile(request: PlaceTileRequest): Promise<Result<PlaceTile>>
    /** The footpaths and tracks in one vector tile of the same source. */
    paths(request: PlaceTileRequest): Promise<Result<PathTile>>
  }
  weather: {
    /** Hourly forecast for the next 16 days at each point (Open-Meteo, no key). */
    forecast(request: WeatherRequest): Promise<Result<WeatherSeries[]>>
    /** A forecast model's latest run, for the weather layer. */
    run(model: WeatherModelId): Promise<WeatherRunResult>
    /** Clouds and rain in part of a model's grid at one instant. */
    grid(request: WeatherGridRequest): Promise<WeatherGridResult>
  }
  maps: {
    /** Follows a maps.app.goo.gl / goo.gl/maps link to its google.com/maps URL (online, no key). */
    resolveShortLink(url: string): Promise<Result<ResolvedMapsLink>>
  }
  canopy: {
    /** One 512 × 512 block of tree (and building) heights. */
    block(request: CanopyBlockRequest): Promise<CanopyBlockResult>
  }
  /** Asks the operating system where this device is (it may ask the user for permission first). */
  deviceLocation(): Promise<DeviceLocationResult>
  openExternal(url: string): Promise<void>
  onMenuCommand(listener: (command: MenuCommand) => void): () => void
  /** photoearth:// links opened outside the app, including one that started it. */
  onViewLink(listener: (url: string) => void): () => void
}
