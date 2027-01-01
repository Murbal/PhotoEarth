import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import { NO_FILTER, type LocationFilter } from '@shared/locations'
import { defaultSettings } from '@shared/settings'
import type { WeatherModelId } from '@shared/weatherGrid'
import type { ApiKeys, Bookmark, SavedProfile, SavedRoute, SavedShot, SecretsStatus, Settings } from '@shared/types'
import type { BodyDay } from '../lib/celestial'
import {
  DEFAULT_EYE_HEIGHT,
  type AlignmentBodyFilter,
  type AlignmentGeometry,
  type AlignmentPin,
  type LineOfSightResult,
  type MoonSkyFilter
} from '../lib/alignment'
import type { SkyEstimate } from '../lib/skyBrightness'
import type { SunlitSpan } from '../lib/horizon'
import type { GalacticCoreState } from '../lib/milkyWay'
import type { MoonState } from '../lib/moon'
import type { Horizon, SkylinePeak } from '../lib/panorama'
import type { ProfileSample, ProfileStats, GeoPoint } from '../lib/profile'
import type { BandSegment } from '../lib/sun'
import type { TreesAhead } from '../lib/treesAhead'
import { addDays } from '../lib/time'
import type { FaceFilters, FaceGrid } from '../lib/faceLight'
import type { StandSpot } from '../lib/standFinder'
import type { TimetableInfo } from '../lib/homeRange/gtfs'
import type { ReachGrid } from '../lib/homeRange/raster'
import type { ReachStop } from '../lib/homeRange/stops'
import type { ViewshedPointCheck, ViewshedStats } from '../lib/viewshed'
import type { Forecast } from '../lib/weather'

export type BannerLevel = 'error' | 'warning' | 'info'

export interface Toast {
  id: number
  message: string
}

/** A reference photo shown full size. */
export interface PhotoViewerState {
  locationId: string
  photoId: string
}

export interface BannerAction {
  label: string
  command: string
}

export interface Banner {
  /** Stable id; re-posting the same id replaces the banner. */
  id: string
  level: BannerLevel
  title: string
  message: string
  actions?: BannerAction[]
}

export interface CameraInfo {
  longitude: number
  latitude: number
  /** Meters above the WGS84 ellipsoid. */
  height: number
  heightMsl: number
  /** Above the rendered surface, when known. */
  heightAgl: number | null
  heading: number
  pitch: number
}

export interface CursorInfo {
  longitude: number
  latitude: number
  /** Meters above sea level, null while unknown. */
  elevation: number | null
}

export type PlaybackSpeedId = '1m' | '10m' | '1h' | '1d' | '7d'

export interface SimState {
  /** Local date (YYYY-MM-DD) in `timeZone`. */
  date: string
  /** Local wall-clock minutes of day. */
  minutes: number
  /** IANA zone of the camera target. */
  timeZone: string
  playing: boolean
  speed: PlaybackSpeedId
}

export interface SunInfo {
  utc: number
  azimuth: number
  altitude: number
  sunrise: number | null
  sunset: number | null
  solarNoon: number
  dawn: number | null
  dusk: number | null
  polar: 'day' | 'night' | null
  noonAltitude: number
  offsetMinutes: number
  zoneName: string
  /** The local day split into sky bands (slider shading, golden/blue hour and twilight times). */
  bands: BandSegment[]
}

/** The moon at the simulated instant and camera target, with its rise and set that local day. */
export interface MoonInfo extends MoonState, BodyDay {
  utc: number
  /** First new and full moon from the start of the local day (UTC instants). */
  nextNewMoon: number | null
  nextFullMoon: number | null
}

/** Galactic Core (Sagittarius A*) and Milky Way arch at the simulated instant and camera target. */
export interface MilkyWayInfo extends GalacticCoreState, BodyDay {
  utc: number
}

export type Panel = 'time' | 'layers' | 'bookmarks'

/** The time panel's detail tabs; null shows only the clock and the day slider. */
export type TimeTab = 'sun' | 'night' | 'weather' | 'season'

/** Every tool panel. Panels that share a place on screen show one at a time (see useSheets). */
export type Sheet = Panel | 'alignment' | 'horizon' | 'viewshed' | 'faceLight' | 'homeRange' | 'profile' | 'viewfinder'

export interface ProfileState {
  active: boolean
  points: GeoPoint[]
  samples: ProfileSample[]
  stats: ProfileStats | null
  hoverIndex: number | null
  loading: boolean
  source: 'terrain' | 'tiles' | null
  error: string | null
  /** The saved profile this path was reopened from, if any. */
  savedId: string | null
}

export interface HorizonObserver {
  longitude: number
  latitude: number
  /** Eye height above sea level, meters. */
  eyeMsl: number
}

/** A named summit on the skyline, with its height above sea level. */
export interface HorizonPeak extends SkylinePeak {
  heightMsl: number
}

export interface HorizonState {
  open: boolean
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Terrain grids loaded so far, out of `levels`. */
  loaded: number
  levels: number
  observer: HorizonObserver | null
  /** Replaced (never mutated) whenever a finer grid arrives. */
  horizon: Horizon | null
  /** Ellipsoid → sea level offset at the observer (geoid undulation), meters. */
  geoid: number
  peaks: HorizonPeak[]
  peakStatus: 'off' | 'loading' | 'ready' | 'unavailable'
  hoverAzimuth: number | null
  selectedAzimuth: number | null
  error: string | null
}

export type AlignmentPickMode = 'camera' | 'subject' | null
export type AlignmentRangePreset = '30d' | '90d' | '1y' | '2y' | 'custom'

export interface AlignmentFilters {
  /** 'core' is the Milky Way's Galactic Core; 'both' is sun and moon. */
  bodies: AlignmentBodyFilter | 'core'
  rangePreset: AlignmentRangePreset
  /** Inclusive local start date (YYYY-MM-DD). */
  startDate: string
  /** Inclusive local end date (YYYY-MM-DD, used directly in custom mode). */
  endDate: string
  azimuthTolerance: number
  altitudeTolerance: number
  /** Minimum Moon illumination percentage (0–100). */
  minMoonIllumination: number
  moonSkyFilter: MoonSkyFilter
  /** Milky Way: how far sideways of the subject the core may be, degrees. */
  coreAzimuthTolerance: number
  /** Milky Way: how high above the subject the core may be, degrees. */
  coreMinAbove: number
  coreMaxAbove: number
  /** Milky Way: also list nights with the moon up. Otherwise `settings.astro.allowLowMoon` decides. */
  coreAnyMoon: boolean
}

/** "Where to stand": camera spots that put the sun or moon behind the subject on the simulated date. */
export interface StandState {
  on: boolean
  body: 'sun' | 'moon'
  /** Nearest spots to consider, meters. The farther away, the larger the disc against the subject. */
  minDistance: number
  status: 'idle' | 'loading' | 'ready' | 'error'
  spots: StandSpot[]
  /** The subject's zone, which the spots' times are shown in. */
  timeZone: string
  error: string | null
}

export interface AlignmentState {
  open: boolean
  pickMode: AlignmentPickMode
  camera: AlignmentPin | null
  subject: AlignmentPin | null
  /** Camera eye / tripod height above ground, meters. */
  eyeHeight: number
  /** Optional direct target direction (e.g. from Horizon Panorama without a subject pin). */
  manualDirection: { azimuth: number; altitude: number } | null
  geometry: AlignmentGeometry | null
  los: LineOfSightResult | null
  losLoading: boolean
  losSource: 'terrain' | 'tiles' | null
  filters: AlignmentFilters
  selectedMatchId: string | null
  stand: StandState
}

export interface ViewshedTarget {
  longitude: number
  latitude: number
  /** Ground/surface footing at the target (ellipsoidal), meters. */
  groundEllipsoidal: number
  /** Ground/surface footing at the target (above sea level), meters. */
  groundMsl: number
  /** Geoid undulation at the target, meters. */
  geoid: number
  /** For an area target (the rest is then its center): its lowest and highest ground, meters. */
  area: { lowMsl: number; highMsl: number } | null
}

/** What map clicks set for the viewshed: a target point, the corners of an area, or nothing. */
export type ViewshedPicking = 'point' | 'area' | null

export interface ViewshedState {
  open: boolean
  /** Waiting for map clicks to set or move the viewshed target. */
  picking: ViewshedPicking
  /** Corners clicked so far while picking an area. */
  corners: number
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Terrain grids loaded so far, out of `levels`. */
  loaded: number
  levels: number
  target: ViewshedTarget | null
  stats: ViewshedStats | null
  error: string | null
}

export interface FaceLightState {
  open: boolean
  /** Waiting for map clicks on the corners of a face. */
  picking: boolean
  corners: number
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** 0–1 while loading. */
  progress: number
  face: {
    latitude: number
    longitude: number
    /** Degrees: 0 flat, 90 a wall. */
    slope: number
    /** Compass direction it faces. */
    aspect: number
    /** The slope is the drawn outline's, because the terrain model has no such wall. */
    fromOutline: boolean
  } | null
  grid: FaceGrid | null
  filters: FaceFilters
  /** Compass direction from the face to the viewer; null looks at it straight on. */
  viewBearing: number | null
  error: string | null
}

export interface HomeRangeState {
  open: boolean
  /** Waiting for a map click that sets home. */
  picking: boolean
  /** Imported timetables; null until they're read from disk. */
  timetables: TimetableInfo[] | null
  importing: { name: string; fraction: number; index: number; count: number } | null
  status: 'idle' | 'searching' | 'ready' | 'error'
  /** The last result; stays up while the next one is searched. */
  grid: ReachGrid | null
  /** The stops in range, those with the most service first. */
  stops: ReachStop[]
  error: string | null
}

export interface InspectInfo {
  longitude: number
  latitude: number
  elevation: number | null
  loading: boolean
  screen: { x: number; y: number } | null
}

/** Sun times at the inspected point: flat-horizon rise/set vs. the terrain's skyline. */
export interface SpotSunInfo {
  /** `no-terrain`: no terrain heights without a Cesium ion token. */
  status: 'loading' | 'ready' | 'unavailable' | 'no-terrain'
  /** Civil date and zone the times are for (the simulation's). */
  date: string
  timeZone: string
  /** Flat-horizon (SunCalc) times at the point. */
  sunrise: number | null
  sunset: number | null
  polar: 'day' | 'night' | null
  /** The sun clears / drops behind the skyline (when `status` is `ready`). */
  firstLight: number | null
  lastLight: number | null
  spans: SunlitSpan[]
  sunlitMs: number
}

/** Open-Meteo forecast for the view center (hooks/useForecastFeed). */
export interface WeatherState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** The latest forecast; it may be for a place the view has since moved away from. */
  forecast: Forecast | null
  error: string | null
}

/** Estimated night sky brightness at the inspected point, while the overlay is on. */
export interface SkyInfo {
  /** `outside`: beyond the data (65° S – 75° N). */
  status: 'loading' | 'ready' | 'outside' | 'unavailable'
  /** Label of the data set the estimate comes from. */
  source: string
  estimate: SkyEstimate | null
}

/** Where the last search (place or coordinates) took the camera. */
export interface Destination {
  name: string
  /** Address or other context, e.g. "Austria" or "from Google Maps link". */
  detail: string
  latitude: number
  longitude: number
}

const emptyHorizon: HorizonState = {
  open: false,
  status: 'idle',
  loaded: 0,
  levels: 0,
  observer: null,
  horizon: null,
  geoid: 0,
  peaks: [],
  peakStatus: 'off',
  hoverAzimuth: null,
  selectedAzimuth: null,
  error: null
}

const emptyViewshed: ViewshedState = {
  open: false,
  picking: null,
  corners: 0,
  status: 'idle',
  loaded: 0,
  levels: 0,
  target: null,
  stats: null,
  error: null
}

const emptyFaceLight: FaceLightState = {
  open: false,
  picking: false,
  corners: 0,
  status: 'idle',
  progress: 0,
  face: null,
  grid: null,
  filters: { low: false, raking: false, side: false },
  viewBearing: null,
  error: null
}

const emptyHomeRange: HomeRangeState = {
  open: false,
  picking: false,
  timetables: null,
  importing: null,
  status: 'idle',
  grid: null,
  stops: [],
  error: null
}

const emptyProfile: ProfileState = {
  active: false,
  points: [],
  samples: [],
  stats: null,
  hoverIndex: null,
  loading: false,
  source: null,
  error: null,
  savedId: null
}

function defaultAlignmentFilters(startDate: string): AlignmentFilters {
  return {
    bodies: 'both',
    rangePreset: '1y',
    startDate,
    endDate: addDays(startDate, 365),
    azimuthTolerance: 1.0,
    altitudeTolerance: 1.0,
    minMoonIllumination: 0,
    moonSkyFilter: 'any',
    coreAzimuthTolerance: 5,
    coreMinAbove: 2,
    coreMaxAbove: 20,
    coreAnyMoon: false
  }
}

function emptyAlignment(startDate: string): AlignmentState {
  return {
    open: false,
    pickMode: null,
    camera: null,
    subject: null,
    eyeHeight: DEFAULT_EYE_HEIGHT,
    manualDirection: null,
    geometry: null,
    los: null,
    losLoading: false,
    losSource: null,
    filters: defaultAlignmentFilters(startDate),
    selectedMatchId: null,
    stand: { on: false, body: 'moon', minDistance: 0, status: 'idle', spots: [], timeZone: 'UTC', error: null }
  }
}

export interface AppState {
  booted: boolean
  paletteOpen: boolean
  shortcutsOpen: boolean
  settingsOpen: boolean
  onboardingOpen: boolean
  compositionsOpen: boolean
  /** Optional shot id to open directly in Inspect mode when Compositions opens. */
  compositionsInspectId: string | null
  photoViewer: PhotoViewerState | null
  toast: Toast | null
  /** Incremented each time a viewfinder composition is captured, for a brief shutter flash. */
  shutterFlash: number
  settings: Settings
  keys: ApiKeys
  secrets: SecretsStatus | null
  camera: CameraInfo | null
  /** The point in the middle of the view; the last one while it shows the sky. Ellipsoidal height. */
  target: { longitude: number; latitude: number; height: number } | null
  cursor: CursorInfo | null
  scale: { pixels: number; label: string } | null
  sim: SimState
  sun: SunInfo | null
  moon: MoonInfo | null
  milkyWay: MilkyWayInfo | null
  banners: Banner[]
  panels: Record<Panel, boolean>
  timeTab: TimeTab | null
  /** The panel opened or picked last. On a phone it is the only one shown. */
  sheetFront: Sheet | null
  /** Open panels in the order they came forward, `sheetFront` last (kept by useSheetFront). */
  sheetStack: Sheet[]
  profile: ProfileState
  horizon: HorizonState
  alignment: AlignmentState
  viewshed: ViewshedState
  faceLight: FaceLightState
  homeRange: HomeRangeState
  inspect: InspectInfo | null
  /** Line-of-sight status from the inspected point to the active viewshed target. */
  inspectViewshed: ViewshedPointCheck | null
  spotSun: SpotSunInfo | null
  weather: WeatherState
  sky: SkyInfo | null
  destination: Destination | null
  /** Waiting for the system to say where this device is. */
  locating: boolean
  pendingTiles: number
  fps: number | null
  flyMode: boolean
  eyeLevel: boolean
  /** Viewfinder mode: lens field of view and crop frame (settings.viewfinder). */
  viewfinder: boolean
  /** Height at the window's bottom that the 3D view leaves to the panels, CSS px: 0 outside the viewfinder. */
  viewCut: number
  /** Saved scouting locations. */
  bookmarks: Bookmark[]
  /** Saved elevation profile paths. */
  profiles: SavedProfile[]
  /** Imported GPX routes. */
  routes: SavedRoute[]
  /** Saved viewfinder compositions (images + exact view state). */
  shots: SavedShot[]
  /** What the locations panel and the map markers show. */
  locationFilter: LocationFilter
  /** The location open in the editor, highlighted on the map. */
  activeLocation: string | null
  /** The location last flown to or saved: captures made there belong to it. */
  visitedLocation: string | null
  terrainReady: boolean
  tilesetReady: boolean
  /** Dev-only toggle (PHOTOEARTH_NO_3D_TILES=1): skip loading Photorealistic 3D Tiles. */
  disable3dTiles: boolean
  /** Heightmap terrain shadows. */
  terrainShadows: 'off' | 'loading' | 'ready' | 'unavailable'
  /** Trees near a low camera: 'far' while the camera is too high for them. */
  /** The weather layer; `low`: the camera is too close to the ground for it. */
  weatherLayer: {
    status: 'off' | 'low' | 'loading' | 'ready' | 'no-forecast' | 'unavailable'
    model: WeatherModelId | null
    /** When the forecast was started (UTC). */
    run: number | null
  }
  trees: 'off' | 'far' | 'loading' | 'ready' | 'unavailable' | 'no-terrain'
  /** Drawn trees in the way of the eye-level view. */
  treesAhead: TreesAhead | null

  set: (partial: Partial<AppState>) => void
  showToast: (message: string) => void
  isModalOpen: () => boolean
  patchSettings: (recipe: (draft: Settings) => void) => void
  postBanner: (banner: Banner) => void
  dismissBanner: (id: string) => void
  togglePanel: (panel: Panel, open?: boolean) => void
  patchSim: (patch: Partial<SimState>) => void
  patchProfile: (patch: Partial<ProfileState>) => void
  resetProfile: () => void
  patchHorizon: (patch: Partial<HorizonState>) => void
  resetHorizon: () => void
  patchAlignment: (patch: Partial<AlignmentState>) => void
  patchAlignmentFilters: (patch: Partial<AlignmentFilters>) => void
  patchStand: (patch: Partial<StandState>) => void
  patchViewshed: (patch: Partial<ViewshedState>) => void
  resetViewshed: () => void
  patchFaceLight: (patch: Partial<FaceLightState>) => void
  resetFaceLight: () => void
  patchHomeRange: (patch: Partial<HomeRangeState>) => void
  resetHomeRange: () => void
}

function todayIn(): { date: string; minutes: number } {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`,
    minutes: now.getUTCHours() * 60 + now.getUTCMinutes()
  }
}

let toastId = 0

export const useAppStore = create<AppState>()(
  subscribeWithSelector((set, get) => ({
    booted: false,
    paletteOpen: false,
    shortcutsOpen: false,
    settingsOpen: false,
    onboardingOpen: false,
    compositionsOpen: false,
    compositionsInspectId: null,
    photoViewer: null,
    toast: null,
    shutterFlash: 0,
    settings: defaultSettings(),
    keys: { googleApiKey: null, cesiumIonToken: null },
    secrets: null,
    camera: null,
    target: null,
    cursor: null,
    scale: null,
    sim: { ...todayIn(), timeZone: 'UTC', playing: false, speed: '10m' },
    sun: null,
    moon: null,
    milkyWay: null,
    banners: [],
    panels: { time: false, layers: false, bookmarks: false },
    timeTab: null,
    sheetFront: null,
    sheetStack: [],
    profile: emptyProfile,
    horizon: emptyHorizon,
    alignment: emptyAlignment(todayIn().date),
    viewshed: emptyViewshed,
    faceLight: emptyFaceLight,
    homeRange: emptyHomeRange,
    inspect: null,
    inspectViewshed: null,
    spotSun: null,
    weather: { status: 'idle', forecast: null, error: null },
    sky: null,
    destination: null,
    locating: false,
    pendingTiles: 0,
    fps: null,
    flyMode: false,
    eyeLevel: false,
    viewfinder: false,
    viewCut: 0,
    bookmarks: [],
    profiles: [],
    routes: [],
    shots: [],
    locationFilter: NO_FILTER,
    activeLocation: null,
    visitedLocation: null,
    terrainReady: false,
    tilesetReady: false,
    disable3dTiles: false,
    terrainShadows: 'off',
    weatherLayer: { status: 'off', model: null, run: null },
    trees: 'off',
    treesAhead: null,

    set: (partial) => set(partial),
    showToast: (message) => {
      const id = ++toastId
      set({ toast: { id, message } })
      setTimeout(() => {
        if (get().toast?.id === id) set({ toast: null })
      }, 2600)
    },
    isModalOpen: () => {
      const s = get()
      return s.paletteOpen || s.settingsOpen || s.shortcutsOpen || s.onboardingOpen || s.compositionsOpen || !!s.photoViewer
    },
    patchSettings: (recipe) => {
      const draft = structuredClone(get().settings)
      recipe(draft)
      set({ settings: draft })
    },
    postBanner: (banner) =>
      set((s) => ({ banners: [...s.banners.filter((b) => b.id !== banner.id), banner] })),
    dismissBanner: (id) => set((s) => ({ banners: s.banners.filter((b) => b.id !== id) })),
    togglePanel: (panel, open) =>
      set((s) => {
        const panels = { ...s.panels, [panel]: open ?? !s.panels[panel] }
        // Layers and saved locations share the side panel: opening one closes the other.
        if (panels[panel] && panel === 'layers') panels.bookmarks = false
        if (panels[panel] && panel === 'bookmarks') panels.layers = false
        return { panels }
      }),
    patchSim: (patch) => set((s) => ({ sim: { ...s.sim, ...patch } })),
    patchProfile: (patch) => set((s) => ({ profile: { ...s.profile, ...patch } })),
    resetProfile: () => set({ profile: emptyProfile }),
    patchHorizon: (patch) => set((s) => ({ horizon: { ...s.horizon, ...patch } })),
    resetHorizon: () => set({ horizon: emptyHorizon }),
    patchAlignment: (patch) => set((s) => ({ alignment: { ...s.alignment, ...patch } })),
    patchAlignmentFilters: (patch) =>
      set((s) => ({ alignment: { ...s.alignment, filters: { ...s.alignment.filters, ...patch } } })),
    patchStand: (patch) => set((s) => ({ alignment: { ...s.alignment, stand: { ...s.alignment.stand, ...patch } } })),
    patchViewshed: (patch) => set((s) => ({ viewshed: { ...s.viewshed, ...patch } })),
    resetViewshed: () => set({ viewshed: emptyViewshed, inspectViewshed: null }),
    patchFaceLight: (patch) => set((s) => ({ faceLight: { ...s.faceLight, ...patch } })),
    resetFaceLight: () => set((s) => ({ faceLight: { ...emptyFaceLight, filters: s.faceLight.filters } })),
    patchHomeRange: (patch) => set((s) => ({ homeRange: { ...s.homeRange, ...patch } })),
    resetHomeRange: () => set({ homeRange: emptyHomeRange })
  }))
)

export const appState = (): AppState => useAppStore.getState()
