import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  CesiumWidget,
  Color,
  ContextLimits,
  EllipsoidTerrainProvider,
  KeyboardEventModifier,
  PerspectiveFrustum,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type Scene
} from 'cesium'
import { locationRange } from '@shared/deviceLocation'
import { estimateTarget, matchesFilter } from '@shared/locations'
import { DEFAULT_VIEW } from '@shared/settings'
import { shotSceneFromSettings } from '@shared/shots'
import type {
  AirSettings,
  AirSource,
  ApiCheck,
  ApiKeys,
  Bookmark,
  BookmarkTime,
  DeviceLocation,
  CameraView,
  GeoPosition,
  NewBookmark,
  PlaceDetails,
  SavedProfile,
  SavedShot,
  Settings,
  ShotMeta,
  ShotSceneState,
  ViewfinderSettings
} from '@shared/types'
import type { ViewLink } from '@shared/viewLink'
import { zonedToUtc } from '../lib/time'
import { HIKING_TRAILS_CREDIT_TEXT, type TrailView } from '../lib/hikingTrails'
import { lookupTimeZone } from '../lib/timezone'
import { formatLatLon, type ParsedLocation } from '@shared/coords'
import { loadGeoid, toMsl } from '../lib/geoid'
import { fogTopFits, heightRange, suggestFogTop, type HeightRange } from '../lib/air'
import { airNow, fixedAir, type AirNow } from '../lib/airForecast'
import { drawCredits, readCredits } from '../lib/credits'
import { fitFrame, FRAME_INSET, lensView } from '../lib/lens'
import { pitchWithCore } from '../lib/coreAlignment'
import { galacticCorePosition } from '../lib/milkyWay'
import { formatDistance } from '../lib/units'
import type { GeoPoint } from '../lib/profile'
import { haversine } from '../lib/profile'
import { appState, useAppStore, type AppState, type ViewshedPicking } from '../store/appStore'
import type { StandSpot } from '../lib/standFinder'
import { Air } from './Air'
import { AirForecast } from './AirForecast'
import { AlignmentTool } from './AlignmentTool'
import { CameraController, EYE_LEVEL_MAX_AGL } from './CameraController'
import { FaceLightTool } from './FaceLightTool'
import { GlobeMaterial } from './GlobeMaterial'
import { GoogleImagery } from './GoogleImagery'
import { HorizonTool } from './HorizonTool'
import { HikingTrails } from './HikingTrails'
import { LightPollution, type OverlayView } from './LightPollution'
import { locationPin, MapPins, shotPin } from './MapPins'
import { PlaceLabels } from './PlaceLabels'
import { PointInspector } from './PointInspector'
import { ProfileTool } from './ProfileTool'
import { resolveQuality } from './quality'
import { Readouts } from './Readouts'
import { RenderLoop } from './RenderLoop'
import { SearchMarker } from './SearchMarker'
import { MilkyWayController } from './MilkyWayController'
import { MoonController } from './MoonController'
import { NightSky } from './NightSky'
import { installDetailShadowPatch } from './shadows/detailShadowPatch'
import { SpotSun } from './SpotSun'
import { StandFinder } from './StandFinder'
import { SunController } from './SunController'
import { TerrainManager } from './TerrainManager'
import { TerrainShadows } from './TerrainShadows'
import { TilePreloader } from './TilePreloader'
import { TilesetManager } from './TilesetManager'
import { setUploadBudgets } from './uploadBudget'
import { Viewfinder } from './Viewfinder'
import { HomeRangeTool } from './HomeRangeTool'
import { ViewshedTool } from './ViewshedTool'
import { cameraTarget, cartographicDeg, currentView, pickSurface, surfaceHeight, toDeg } from './util'

type ProviderKey = 'tiles' | 'terrain' | 'imagery' | 'labels'

// The engine is created once and kept across React refreshes, so a hot update of engine code
// would leave the old instance running: reload the page instead (dev only).
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())

function subscribeJson<T>(selector: (s: AppState) => T, listener: (value: T) => void): () => void {
  return useAppStore.subscribe(selector, listener, {
    equalityFn: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b)
  })
}

/** Map labels show when turned on and the Google place names setting allows the requests. */
/** A camera closer to the ground than this looks at the view from a place, not at a map, meters. */
const AIR_AROUND_CAMERA = 4000

interface GroundSurvey {
  range: HeightRange
  lowest: GeoPoint
}

/** Moves the top of fog on the ground to a height that shows something here. Low cloud stays where it is. */
function fitFog(air: AirSettings, range: HeightRange): void {
  if (air.fogBase === null && !fogTopFits(air.fogTop, range)) air.fogTop = suggestFogTop(range)
}

const labelsOn = (s: Settings): boolean => s.placeLabels && s.googleNames

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))])
}

/**
 * Owns the Cesium widget and the managers from the architecture diagram. React never
 * touches Cesium directly: it updates the store, and the engine reacts to store changes.
 */
export class Engine {
  readonly widget: CesiumWidget
  readonly scene: Scene
  readonly renderLoop: RenderLoop
  readonly tiles: TilesetManager
  readonly terrain: TerrainManager
  readonly imagery: GoogleImagery
  readonly lightPollution: LightPollution
  readonly hikingTrails: HikingTrails
  readonly labels: PlaceLabels
  readonly camera: CameraController
  readonly sun: SunController
  readonly moon: MoonController
  readonly milkyWay: MilkyWayController
  readonly nightSky: NightSky
  readonly globeMaterial: GlobeMaterial
  readonly profile: ProfileTool
  readonly horizon: HorizonTool
  readonly alignment: AlignmentTool
  readonly viewshed: ViewshedTool
  readonly faceLight: FaceLightTool
  readonly standFinder: StandFinder
  readonly homeRange: HomeRangeTool
  readonly inspector: PointInspector
  readonly spotSun: SpotSun
  readonly searchMarker: SearchMarker
  readonly readouts: Readouts
  readonly terrainShadows: TerrainShadows
  readonly preloader: TilePreloader
  readonly viewfinder: Viewfinder
  readonly air: Air
  readonly airForecast: AirForecast
  readonly markers: MapPins
  readonly shotMarkers: MapPins
  private readonly handler: ScreenSpaceEventHandler
  private readonly subs: Array<() => void> = []
  private clickTimer: number | null = null
  private saveTimer: number | null = null
  private refreshTimer: number | null = null
  private moveRaf: number | null = null
  private pendingMove: Cartesian2 | null = null
  private terrainOnGlobe: unknown = null
  private keys: ApiKeys = { googleApiKey: null, cesiumIonToken: null }
  private tilesTokenLoaded: string | null = null
  /** Changes when another link is opened or the user takes over, which ends placing the last one. */
  private viewLinkToken = 0
  private survey: { at: GeoPoint; result: Promise<GroundSurvey | null> } | null = null
  private failed = { tiles: false, terrain: false, imagery: false, labels: false }
  private destroyed = false

  constructor(container: HTMLElement, creditContainer: HTMLElement) {
    this.widget = new CesiumWidget(container, {
      baseLayer: false,
      terrainProvider: new EllipsoidTerrainProvider(),
      scene3DOnly: true,
      // Render only when something changes; RenderLoop parks rAF while idle.
      requestRenderMode: true,
      maximumRenderTimeChange: Number.POSITIVE_INFINITY,
      useDefaultRenderLoop: false,
      creditContainer,
      msaaSamples: 4,
      shadows: false,
      showRenderLoopErrors: false,
      contextOptions: { webgl: { alpha: false, powerPreference: 'high-performance' } }
    })
    const scene = (this.scene = this.widget.scene)
    this.renderLoop = new RenderLoop(this.widget)
    scene.rethrowRenderErrors = false
    scene.renderError.addEventListener((_s: Scene, error: unknown) => {
      console.error('[photoearth] render error', error)
      appState().postBanner({
        id: 'render',
        level: 'error',
        title: 'Rendering error',
        message: `The 3D view hit a GPU error (${String((error as Error)?.message ?? error).slice(0, 160)}). Try a lower quality preset.`,
        actions: [{ label: 'Settings', command: 'open-settings' }]
      })
    })
    const globe = scene.globe
    globe.show = false
    globe.baseColor = Color.fromCssColorString('#22344a')
    globe.depthTestAgainstTerrain = true
    globe.showGroundAtmosphere = true
    globe.preloadSiblings = true
    globe.tileCacheSize = 400
    scene.fog.enabled = true
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = true
    scene.postProcessStages.fxaa.enabled = false

    const status = (key: ProviderKey, title: string) => ({
      error: (check: ApiCheck) => this.reportFailure(key, title, check),
      ready: () => this.reportReady(key)
    })
    const tiles = status('tiles', 'Photorealistic 3D Tiles unavailable')
    const terrain = status('terrain', 'Cesium World Terrain unavailable')
    const imagery = status('imagery', 'Google 2D imagery unavailable')
    const labels = status('labels', 'Google place names unavailable')

    installDetailShadowPatch()
    this.terrainShadows = new TerrainShadows(
      scene,
      () => this.terrain?.provider ?? null,
      (state) => {
        appState().set({ terrainShadows: state })
        this.sun?.setTerrainShadows(state === 'ready')
        this.applyGlobeOverlays()
      }
    )
    this.viewshed = new ViewshedTool(
      this.widget,
      () => this.terrain?.provider ?? null,
      () => {
        this.applyGlobeOverlays()
        this.refreshInspectViewshed()
      },
      () => this.cancelOtherPickModes('viewshed')
    )
    this.lightPollution = new LightPollution(
      scene,
      this.widget.creditDisplay,
      () => this.overlayView(),
      () => this.applyGlobeOverlays()
    )
    this.hikingTrails = new HikingTrails(scene, this.widget.creditDisplay, () => this.trailView())
    this.tiles = new TilesetManager(scene, {
      onError: tiles.error,
      onReady: () => {
        tiles.ready()
        appState().set({ tilesetReady: true })
      },
      onProgress: (pending) => {
        appState().set({ pendingTiles: pending })
        if (pending === 0) this.scheduleRefresh()
      }
    }, this.terrainShadows.binding, this.viewshed.binding, this.lightPollution.binding, this.hikingTrails.binding)
    this.terrain = new TerrainManager(terrain.error, () => {
      terrain.ready()
      appState().set({ terrainReady: true })
    })
    this.imagery = new GoogleImagery(scene, this.widget.creditDisplay, imagery.error, imagery.ready)
    this.labels = new PlaceLabels(scene, { onError: labels.error, onReady: labels.ready }, {
      nearby: (req) => window.photoearth.places.nearby(req),
      cities: (req) => window.photoearth.places.cities(req)
    })
    this.camera = new CameraController(scene, {
      onFlyModeChange: (flyMode) => appState().set({ flyMode }),
      onEyeLevelChange: (eyeLevel) => appState().set({ eyeLevel }),
      onUserInput: () => void this.viewLinkToken++,
      keyboardEnabled: () => !appState().isModalOpen(),
      // Touch never reaches Cesium's event handler: the camera controller passes taps on.
      onTap: (position) => this.onClick(position),
      onTapCancel: () => {
        if (this.clickTimer !== null) window.clearTimeout(this.clickTimer)
        this.clickTimer = null
      },
      onDoubleTap: (position) => this.onDoubleClick(position),
      sampleGround: (lon, lat) => this.preciseGround(lon, lat)
    })
    this.viewfinder = new Viewfinder(scene, this.camera)
    this.sun = new SunController(this.widget, this.tiles)
    this.moon = new MoonController(this.widget)
    this.milkyWay = new MilkyWayController(this.widget)
    this.nightSky = new NightSky(scene)
    this.globeMaterial = new GlobeMaterial(scene, this.terrainShadows, this.viewshed)
    this.profile = new ProfileTool(
      this.widget,
      (points) => this.sampleProfile(points),
      () => this.cancelOtherPickModes('profile')
    )
    this.horizon = new HorizonTool(this.widget, {
      provider: () => this.terrain.provider,
      nearby: (req) => window.photoearth.places.nearby(req),
      knownPeaks: () => this.labels.knownPeaks(),
      canNamePeaks: () => !!this.keys.googleApiKey && appState().settings.googleNames
    })
    this.alignment = new AlignmentTool(this.widget, {
      sampleGround: (lon, lat) => this.preciseGround(lon, lat),
      samplePath: (points) => this.sampleProfile(points),
      onPickStart: () => this.cancelOtherPickModes('alignment')
    })
    this.standFinder = new StandFinder(this.widget, () => this.terrain?.provider ?? null)
    this.faceLight = new FaceLightTool(
      this.widget,
      () => this.terrain?.provider ?? null,
      () => {
        this.cancelOtherPickModes('faceLight')
        this.inspector.clear()
      }
    )
    this.homeRange = new HomeRangeTool(
      this.widget,
      (lon, lat) => this.preciseGround(lon, lat),
      () => this.cancelOtherPickModes('homeRange'),
      () => this.labels.poke()
    )
    this.labels.avoid = () => this.homeRange.stopLabels.boxes
    this.inspector = new PointInspector(this.widget, (lon, lat) => this.preciseGround(lon, lat))
    this.spotSun = new SpotSun(() => this.terrain?.provider ?? null)
    this.searchMarker = new SearchMarker(this.widget, (lon, lat) => this.preciseGround(lon, lat))
    this.readouts = new Readouts(scene, (target) => this.onTarget(target))
    this.air = new Air(scene, this.terrainShadows.binding)
    this.airForecast = new AirForecast(
      () => this.airPlace(),
      async () => (await this.surveyGround())?.lowest ?? null
    )
    this.shotMarkers = new MapPins(scene, (points) => this.sampleTerrainHeights(points), 20_000)
    this.markers = new MapPins(scene, (points) => this.sampleTerrainHeights(points), 250_000)
    this.preloader = new TilePreloader(scene, () => {
      const cam = appState().camera
      return cam && cam.heightAgl !== null ? cam.height - cam.heightAgl : null
    })

    this.handler = new ScreenSpaceEventHandler(scene.canvas)
    this.wireMouse(creditContainer)
    scene.camera.moveStart.addEventListener(() => this.onMoveStart())
    scene.camera.moveEnd.addEventListener(() => this.onMoveEnd())
    scene.postRender.addEventListener(() => this.inspector.updateScreen())
    globe.tileLoadProgressEvent.addEventListener((queued: number) => {
      // The globe is the 3D view while the 3D Tiles aren't: its tiles drive the loading bar.
      if (!appState().tilesetReady) appState().set({ pendingTiles: queued })
      if (queued === 0) this.scheduleRefresh()
    })
    window.addEventListener('online', this.onOnline)
    this.subscribe()
  }

  // ───────────────────────────── lifecycle ─────────────────────────────

  start(keys: ApiKeys): void {
    const s = appState()
    this.camera.setView(s.settings.lastCamera ?? DEFAULT_VIEW)
    this.applyQuality()
    this.camera.configure(s.settings.navigation)
    this.viewshed.configure(s.settings.viewshed, s.settings.units)
    this.scene.verticalExaggeration = s.settings.verticalExaggeration
    this.applyMode()
    this.readouts.refresh()
    this.sun.update()
    this.moon.update()
    this.milkyWay.update()
    this.nightSky.configure(s.settings.nightSky)
    this.updateNightSky()
    void this.setKeys(keys)
    void loadGeoid().then(() => {
      if (this.destroyed) return
      this.readouts.refresh()
    })
  }

  destroy(): void {
    this.destroyed = true
    window.removeEventListener('online', this.onOnline)
    this.subs.forEach((u) => u())
    this.handler.destroy()
    this.viewfinder.destroy()
    this.camera.destroy()
    this.sun.destroy()
    this.spotSun.destroy()
    this.moon.destroy()
    this.milkyWay.destroy()
    this.nightSky.destroy()
    this.readouts.destroy()
    this.imagery.destroy()
    this.lightPollution.destroy()
    this.hikingTrails.destroy()
    this.labels.destroy()
    this.terrainShadows.destroy()
    this.viewshed.destroy()
    this.homeRange.destroy()
    this.preloader.destroy()
    this.air.destroy()
    this.airForecast.destroy()
    this.markers.destroy()
    this.shotMarkers.destroy()
    this.alignment.destroy()
    this.standFinder.destroy()
    this.faceLight.destroy()
    this.renderLoop.destroy()
    this.widget.destroy()
  }

  requestRender(): void {
    if (this.destroyed) return
    this.scene.requestRender()
  }

  private onOnline = (): void => {
    if (Object.values(this.failed).some(Boolean)) void this.retryProviders()
  }

  async setKeys(keys: ApiKeys): Promise<void> {
    const changed = {
      google: keys.googleApiKey !== this.keys.googleApiKey,
      ion: keys.cesiumIonToken !== this.keys.cesiumIonToken
    }
    this.keys = { ...keys }
    const { postBanner, dismissBanner, set, disable3dTiles } = appState()
    if (!keys.cesiumIonToken && !disable3dTiles) {
      postBanner({
        id: 'tiles',
        level: 'info',
        title: 'No Cesium ion access token',
        message: 'Add a Cesium ion token to see Photorealistic 3D Tiles and terrain.',
        actions: [{ label: 'Add token', command: 'open-settings' }]
      })
    }
    const jobs: Array<Promise<void>> = []
    if (changed.ion || this.failed.tiles) {
      if (keys.cesiumIonToken || disable3dTiles) dismissBanner('tiles')
      if (changed.ion) {
        this.tilesTokenLoaded = null
        if (!keys.cesiumIonToken) {
          this.tiles.unload()
          set({ tilesetReady: false })
        }
      }
      jobs.push(this.ensure3dTiles())
    }
    if (changed.google || this.failed.imagery) {
      this.failed.imagery = false
      dismissBanner('imagery')
      jobs.push(this.imagery.configure(keys.googleApiKey, appState().settings.imagery).then(() => this.applyMode()))
    }
    if (changed.google || this.failed.labels) {
      dismissBanner('labels')
      this.labels.configure(keys.googleApiKey, labelsOn(appState().settings), this.failed.labels)
      this.failed.labels = false
    }
    if (changed.ion || this.failed.terrain) {
      this.failed.terrain = false
      dismissBanner('terrain')
      set({ terrainReady: false })
      jobs.push(this.terrain.load(keys.cesiumIonToken).then(() => this.applyMode()))
    }
    await Promise.all(jobs)
  }

  /**
   * Loads Google Photorealistic 3D Tiles via Cesium ion, unless the dev toggle
   * `PHOTOEARTH_NO_3D_TILES=1` is active.
   */
  private async ensure3dTiles(): Promise<void> {
    const { disable3dTiles, set } = appState()
    if (disable3dTiles) return
    const token = this.keys.cesiumIonToken
    if (!token) return
    if (this.tilesTokenLoaded === token && !this.failed.tiles) return
    this.tilesTokenLoaded = token
    this.failed.tiles = false
    set({ tilesetReady: false })
    await this.tiles.load(token)
    this.applyMode()
  }

  retryProviders(): Promise<void> {
    this.failed = { tiles: true, terrain: true, imagery: true, labels: true }
    return this.setKeys(this.keys)
  }

  private reportFailure(key: ProviderKey, title: string, check: ApiCheck): void {
    this.failed[key] = true
    if (key === 'tiles') appState().set({ tilesetReady: false })
    appState().postBanner({
      id: key,
      level: check.status === 'offline' || check.status === 'quota' ? 'warning' : 'error',
      title,
      message: check.message,
      actions: [
        { label: 'Retry', command: 'retry-providers' },
        { label: 'Settings', command: 'open-settings' }
      ]
    })
    this.applyMode()
  }

  private reportReady(key: ProviderKey): void {
    this.failed[key] = false
    appState().dismissBanner(key)
  }

  // ───────────────────────────── store → scene ─────────────────────────────

  private subscribe(): void {
    const s = this.subs
    s.push(subscribeJson((st) => st.tilesetReady, () => this.applyMode()))
    s.push(subscribeJson((st) => st.terrainReady, () => this.applyMode()))
    s.push(subscribeJson((st) => st.settings.quality, () => this.applyQuality()))
    s.push(subscribeJson((st) => st.settings.navigation, (n) => this.camera.configure(n)))
    s.push(
      subscribeJson(
        (st) => st.settings.verticalExaggeration,
        (v) => {
          this.scene.verticalExaggeration = v
          this.requestRender()
        }
      )
    )
    s.push(subscribeJson((st) => [st.settings.lighting, st.settings.shadows, st.settings.detailShadows, st.settings.lightPreview], () => this.applyLighting()))
    s.push(subscribeJson((st) => st.settings.air, () => this.applyAir()))
    s.push(useAppStore.subscribe((st) => st.airForecast.series, () => this.applyAir()))
    s.push(subscribeJson((st) => st.panels.layers && st.settings.air.fog, (shown) => void (shown && this.surveyGround())))
    s.push(subscribeJson((st) => st.settings.nightSky, (ns) => this.nightSky.configure(ns)))
    s.push(subscribeJson((st) => st.settings.showSunIndicator, () => this.sun.update()))
    s.push(subscribeJson((st) => st.settings.showMoonIndicator, () => this.moon.updateIndicator()))
    s.push(subscribeJson((st) => st.settings.showMilkyWayIndicator, () => this.milkyWay.updateIndicator()))
    s.push(
      subscribeJson(
        (st) => st.settings.imagery,
        (type) => void this.imagery.configure(this.keys.googleApiKey, type).then(() => this.applyMode())
      )
    )
    s.push(
      subscribeJson(
        (st) => st.settings.lightPollution,
        (lp) => this.lightPollution.configure(lp, this.scene.globe.show)
      )
    )
    s.push(subscribeJson((st) => st.settings.hikingTrails, (ht) => this.hikingTrails.configure(ht, this.scene.globe.show)))
    s.push(
      subscribeJson(
        (st) => labelsOn(st.settings),
        (on) => this.labels.configure(this.keys.googleApiKey, on)
      )
    )
    s.push(
      subscribeJson(
        (st) => [st.settings.shadows, st.settings.lighting, st.terrainReady],
        () => this.applyTerrainShadows()
      )
    )
    s.push(useAppStore.subscribe((st) => st.sun, () => {
      this.updateTerrainSun()
      this.updateNightSky()
      if (appState().settings.air.source === 'forecast') this.applyAir()
    }))
    s.push(
      useAppStore.subscribe(
        (st) => st.camera?.heightAgl ?? null,
        (agl) => {
          this.sun.setCameraHeight(agl)
          this.camera.noteHeightAboveGround(agl)
        }
      )
    )
    s.push(useAppStore.subscribe((st) => st.profile.hoverIndex, () => this.requestRender()))
    s.push(
      subscribeJson(
        (st) => [st.settings.horizon.peakNames, st.settings.googleNames],
        () => void this.horizon.namePeaks()
      )
    )
    // A token added while the panorama or viewshed shows "needs terrain" retries it.
    s.push(
      useAppStore.subscribe(
        (st) => st.terrainReady,
        (ready) => {
          const h = appState().horizon
          if (ready && h.open && h.status === 'error' && this.horizon.spot) void this.horizon.open(this.horizon.spot)
          const v = appState().viewshed
          if (ready && v.open && v.status === 'error' && this.viewshed.targetSpot) {
            if (this.viewshed.targetArea) void this.viewshed.openArea(this.viewshed.targetArea)
            else void this.openViewshed(this.viewshed.targetSpot)
          }
        }
      )
    )
    s.push(
      subscribeJson(
        (st) => [st.settings.viewshed, st.settings.units] as const,
        ([vs, units]) => {
          this.viewshed.configure(vs, units)
          this.refreshInspectViewshed()
        }
      )
    )
    s.push(useAppStore.subscribe((st) => st.inspect, () => this.refreshInspectViewshed()))
    s.push(
      subscribeJson(
        (st) => [st.viewfinder, st.settings.viewfinder] as const,
        ([on, lens]) => this.viewfinder.update(on, lens)
      )
    )
    s.push(
      useAppStore.subscribe(
        (st) => [st.bookmarks, st.locationFilter, st.activeLocation, st.panels.bookmarks, st.settings.showLocationMarkers] as const,
        () => this.updateMarkers(),
        { equalityFn: (a, b) => a.every((v, i) => v === b[i]) }
      )
    )
    s.push(
      useAppStore.subscribe(
        (st) => [st.shots, st.viewfinder, st.settings.showLocationMarkers] as const,
        () => this.updateShotMarkers(),
        { equalityFn: (a, b) => a.every((v, i) => v === b[i]) }
      )
    )
    s.push(useAppStore.subscribe((st) => st.terrainReady, (ready) => ready && this.markers.resample()))
  }

  /** Pins for the locations the panel's filter shows, plus the one being edited. */
  private updateMarkers(): void {
    const { bookmarks, locationFilter, panels, settings } = appState()
    const activeLocation = panels.bookmarks ? appState().activeLocation : null
    this.markers.setVisible(settings.showLocationMarkers)
    this.markers.update(
      bookmarks.filter((b) => b.id === activeLocation || matchesFilter(b, locationFilter)).map(locationPin),
      activeLocation
    )
  }

  /** Pins where the saved compositions were captured. Not in the viewfinder, where they'd stand in the picture. */
  private updateShotMarkers(): void {
    const { shots, viewfinder, settings } = appState()
    this.shotMarkers.setVisible(settings.showLocationMarkers && !viewfinder)
    this.shotMarkers.update(shots.map(shotPin), null)
  }

  private applyMode(): void {
    if (this.destroyed) return
    const { tilesetReady, settings } = appState()
    void this.ensure3dTiles()
    const globe = this.scene.globe
    this.tiles.setVisible(true)
    // The globe is hidden under the 3D Tiles so it never z-fights with the mesh; it only
    // appears as a backdrop when the tileset is unavailable.
    globe.show = !tilesetReady
    const terrain = this.terrain.provider ?? this.terrain.ellipsoid
    if (this.terrainOnGlobe !== terrain) {
      this.terrainOnGlobe = terrain
      this.scene.terrainProvider = terrain
    }
    this.imagery.setVisible(globe.show)
    this.lightPollution.configure(settings.lightPollution, globe.show)
    this.hikingTrails.configure(settings.hikingTrails, globe.show)
    this.labels.refresh()
    this.sun.configure(settings.lighting, settings.shadows, settings.detailShadows, settings.lightPreview)
    this.applyGlobeOverlays()
    this.applyTerrainShadows()
    this.requestRender()
  }

  private applyGlobeOverlays(): void {
    // Called from the terrain-shadow status callback, which can fire during construction.
    if (!this.globeMaterial || !this.terrain) return
    // Neither the globe nor the 3D Tiles are shaded by day and night under a data overlay, so
    // its colors read as its legend says.
    this.sun.setUnlit(this.lightPollution.shown)
    this.applyAir()
    const { lighting, lightPreview } = appState().settings
    const clay = lightPreview === 'clay' && lighting === 'sun' && !this.lightPollution.shown
    this.globeMaterial.apply(this.scene.globe.show, this.terrainShadows.ready, this.viewshed.ready, clay)
  }

  private applyLighting(): void {
    const { settings } = appState()
    this.sun.configure(settings.lighting, settings.shadows, settings.detailShadows, settings.lightPreview)
    this.sun.update()
    this.updateNightSky()
    this.applyGlobeOverlays()
  }

  private updateNightSky(): void {
    const { sun, settings } = appState()
    if (sun) this.air?.setSun(sun.altitude, settings.lighting === 'flat')
    if (!sun || !this.nightSky) return
    this.nightSky.setState(sun.utc, sun.altitude, settings.lighting === 'flat')
  }

  private applyAir(): void {
    this.air?.configure(this.airNow(), this.lightPollution.shown)
  }

  /** The fog, low cloud and haze at the simulated time. */
  private airNow(): AirNow {
    const { settings, airForecast, sun } = appState()
    return airNow(settings.air, settings.forecast ? airForecast.series : null, sun?.utc ?? this.sun.utc)
  }

  /**
   * Where the air is judged: around the camera while it's near the ground, so looking around
   * doesn't change the weather, else at the view center.
   */
  private airPlace(): GeoPoint | null {
    const { target, camera } = appState()
    if (camera && (!target || (camera.heightAgl ?? camera.heightMsl) < AIR_AROUND_CAMERA)) return camera
    return target
  }

  /** The ground within about 8 km of there: its heights for the fog sliders, its lowest point for the forecast. */
  private surveyGround(): Promise<GroundSurvey | null> {
    const at = this.airPlace()
    if (!at) return Promise.resolve(null)
    if (this.survey && haversine(this.survey.at, at) < 2000) return this.survey.result
    const survey = { at: { longitude: at.longitude, latitude: at.latitude }, result: this.sampleSurvey(at) }
    this.survey = survey
    // Without terrain heights there's nothing to keep: ask again next time.
    void survey.result.then((r) => {
      if (this.survey !== survey) return
      if (r) appState().set({ terrainRange: r.range })
      else this.survey = null
    })
    return survey.result
  }

  private async sampleSurvey(at: GeoPoint): Promise<GroundSurvey | null> {
    const points: GeoPoint[] = []
    const reach = 0.075
    const widen = 1 / Math.max(0.2, Math.cos((at.latitude * Math.PI) / 180))
    for (let i = -4; i <= 4; i++) {
      for (let j = -4; j <= 4; j++) {
        points.push({ latitude: Math.max(-89.9, Math.min(89.9, at.latitude + (i / 4) * reach)), longitude: at.longitude + (j / 4) * reach * widen })
      }
    }
    const heights = await this.sampleTerrainHeights(points)
    const msl = heights.map((h, i) => (h === null ? null : toMsl(points[i].latitude, points[i].longitude, h)))
    const range = heightRange(msl)
    if (this.destroyed || !range) return null
    // The nearest of the low spots: on a lake or a plain, many are as low.
    const low = points.filter((_, i) => msl[i] !== null && msl[i]! < range.min + 15)
    const lowest = low.reduce((a, b) => (haversine(b, at) < haversine(a, at) ? b : a))
    return { range, lowest }
  }

  /** Switches the fog and low cloud on or off. A height set by hand that would do nothing here, or bury everything, is moved to one that suits the terrain. */
  async setFog(on: boolean): Promise<void> {
    const { patchSettings } = appState()
    const survey = on && appState().settings.air.source === 'manual' ? await withTimeout(this.surveyGround(), 2500, null) : null
    patchSettings((d) => {
      d.air.fog = on
      if (survey) fitFog(d.air, survey.range)
    })
  }

  /** Follows the forecast, or takes over what is drawn now as values to change by hand. */
  async setAirSource(source: AirSource): Promise<void> {
    const { settings, patchSettings } = appState()
    if (settings.air.source === source) return
    if (source === 'forecast') return patchSettings((d) => void (d.air.source = source))
    const now = this.airNow()
    const fixed = fixedAir(settings.air, now)
    // What was switched on stays on, also when the forecast had nothing to show.
    const air = { ...fixed, fog: settings.air.fog, haze: settings.air.haze }
    const survey = air.fog && !now.layer ? await withTimeout(this.surveyGround(), 2500, null) : null
    if (survey) fitFog(air, survey.range)
    patchSettings((d) => void (d.air = air))
  }

  private applyQuality(): void {
    const { quality } = appState().settings
    const q = resolveQuality(quality.preset, quality.overrides, {
      maxTextureSize: ContextLimits.maximumTextureSize || 4096,
      maxSamples: ContextLimits.maximumSamples || 1
    })
    this.tiles.setScreenSpaceError(q.maximumScreenSpaceError)
    this.terrainShadows.setResolution(q.terrainShadowResolution)
    this.viewshed.setResolution(q.terrainShadowResolution)
    this.scene.globe.maximumScreenSpaceError = q.terrainScreenSpaceError
    this.sun.applyQuality(q)
    if (this.scene.msaaSupported) this.scene.msaaSamples = q.msaaSamples
    this.scene.postProcessStages.fxaa.enabled = q.fxaa
    this.widget.useBrowserRecommendedResolution = !quality.devicePixelRatioAware
    this.widget.resolutionScale = q.resolutionScale
    this.requestRender()
  }

  private applyTerrainShadows(): void {
    const { settings, terrainReady } = appState()
    this.terrainShadows.setEnabled(settings.shadows && settings.lighting === 'sun' && terrainReady && this.terrain.available)
    this.updateTerrainSun()
  }

  private updateTerrainSun(): void {
    const { sun, target } = appState()
    if (sun && target) this.terrainShadows.setSun(sun.azimuth, sun.altitude, target.longitude, target.latitude)
  }

  // ───────────────────────────── mouse ─────────────────────────────

  private wireMouse(creditContainer: HTMLElement): void {
    const h = this.handler
    h.setInputAction((e: { position: Cartesian2 }) => this.onClick(e.position), ScreenSpaceEventType.LEFT_CLICK)
    h.setInputAction((e: { position: Cartesian2 }) => this.onDoubleClick(e.position), ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
    const move = (e: { endPosition: Cartesian2 }) => this.onMouseMove(e.endPosition)
    h.setInputAction(move, ScreenSpaceEventType.MOUSE_MOVE)
    for (const m of [KeyboardEventModifier.SHIFT, KeyboardEventModifier.CTRL, KeyboardEventModifier.ALT]) {
      h.setInputAction(move, ScreenSpaceEventType.MOUSE_MOVE, m)
    }
    h.setInputAction(() => {
      if (this.profile.drawing) this.profile.finish()
      else if (this.viewshed.picking === 'area') void this.finishViewshedArea()
      else if (this.faceLight.picking) void this.faceLight.finishArea()
    }, ScreenSpaceEventType.RIGHT_CLICK)
    const canvas = this.scene.canvas
    const onCanvasLeave = (e: MouseEvent) => {
      // Keep the cursor readout visible while moving onto the status bar to click its units/coords.
      if (e.relatedTarget instanceof Element && e.relatedTarget.closest('.statusbar')) return
      this.readouts.onMouseLeave()
    }
    canvas.addEventListener('mouseleave', onCanvasLeave)
    this.subs.push(() => canvas.removeEventListener('mouseleave', onCanvasLeave))
    const statusBar = creditContainer.closest('.statusbar')
    if (statusBar) {
      const onStatusBarLeave = (e: Event) => {
        if ((e as MouseEvent).relatedTarget === canvas) return
        this.readouts.onMouseLeave()
      }
      statusBar.addEventListener('mouseleave', onStatusBarLeave)
      this.subs.push(() => statusBar.removeEventListener('mouseleave', onStatusBarLeave))
    }
  }

  private onClick(position: Cartesian2): void {
    if (appState().flyMode) return
    if (this.profile.drawing) {
      const hit = pickSurface(this.scene, position.x, position.y)
      if (hit) this.profile.addPoint(hit)
      return
    }
    if (this.alignment.isOpen && this.alignment.pickMode !== null) {
      const hit = pickSurface(this.scene, position.x, position.y)
      if (!hit) return
      if (this.alignment.pickMode === 'camera') void this.alignment.setCamera(hit)
      else void this.alignment.setSubject(hit)
      return
    }
    if (this.viewshed.picking === 'area') {
      const hit = pickSurface(this.scene, position.x, position.y)
      if (hit && this.viewshed.addCorner(hit, position)) void this.finishViewshedArea()
      return
    }
    if (this.faceLight.picking) {
      const hit = pickSurface(this.scene, position.x, position.y)
      if (hit && this.faceLight.addCorner(hit, position)) void this.faceLight.finishArea()
      return
    }
    // Wait to see whether this is the first half of a double-click.
    if (this.clickTimer !== null) window.clearTimeout(this.clickTimer)
    const p = Cartesian2.clone(position)
    this.clickTimer = window.setTimeout(() => {
      this.clickTimer = null
      const stand = this.homeRange.picking || this.viewshed.picking ? null : this.standFinder.hitTest(p.x, p.y)
      if (stand) {
        this.useStandSpot(stand)
        return
      }
      // A saved location's pin: open it (CPU hit test against the drawn pins, no GPU pick).
      const location = this.homeRange.picking ? null : this.markers.hitTest(p.x, p.y)
      const b = location ? appState().bookmarks.find((x) => x.id === location) : undefined
      if (b) {
        appState().set({ activeLocation: b.id })
        appState().togglePanel('bookmarks', true)
        void this.flyToBookmark(b)
        return
      }
      const shot = this.homeRange.picking ? null : this.shotMarkers.hitTest(p.x, p.y)
      if (shot) {
        appState().set({ compositionsInspectId: shot, compositionsOpen: true })
        return
      }
      const hit = pickSurface(this.scene, p.x, p.y)
      if (!hit) return
      if (this.homeRange.picking) {
        this.homeRange.setHomeAt(hit)
        return
      }
      // One-shot target picking for viewshed analysis.
      if (this.viewshed.picking) {
        void this.openViewshed(hit)
        return
      }
      // With the horizon panorama open, a click moves its observer.
      if (this.horizon.isOpen) void this.openHorizon(hit)
      else {
        void this.inspector.inspect(hit)
        void this.spotSun.inspect(hit)
      }
    }, 260)
  }

  private onDoubleClick(position: Cartesian2): void {
    if (this.clickTimer !== null) window.clearTimeout(this.clickTimer)
    this.clickTimer = null
    if (appState().flyMode) return
    if (this.profile.drawing) {
      this.profile.finish()
      return
    }
    if (this.viewshed.picking === 'area') {
      void this.finishViewshedArea()
      return
    }
    if (this.faceLight.picking) {
      void this.faceLight.finishArea()
      return
    }
    this.camera.flyToPoint(position)
  }

  private onMouseMove(position: Cartesian2): void {
    this.readouts.onMouseMove(position)
    if (!this.profile.drawing && !this.profile.hasProfile && this.viewshed.picking !== 'area' && !this.faceLight.picking) return
    this.pendingMove = Cartesian2.clone(position)
    if (this.moveRaf !== null) return
    this.moveRaf = requestAnimationFrame(() => {
      this.moveRaf = null
      const p = this.pendingMove
      if (!p) return
      if (this.viewshed.picking === 'area' && !this.profile.drawing) {
        this.viewshed.moveCorner(pickSurface(this.scene, p.x, p.y))
        return
      }
      if (this.faceLight.picking && !this.profile.drawing) {
        this.faceLight.moveCorner(pickSurface(this.scene, p.x, p.y))
        return
      }
      const picked = this.profile.drawing ? pickSurface(this.scene, p.x, p.y) : undefined
      this.profile.onMouseMove(p, picked)
    })
  }

  // ───────────────────────────── camera events ─────────────────────────────

  private onTarget(target: Cartesian3): void {
    this.sun.setTargetPosition(target)
    this.moon.setTargetPosition(target)
    this.milkyWay.setTargetPosition(target)
    this.terrainShadows.setView(this.scene.camera.positionWC, target, appState().camera?.heightAgl ?? null)
  }

  /** The camera started moving: trade a little detail for steady frames until it stops. */
  private onMoveStart(): void {
    this.tiles.setMoving(true)
    this.terrainShadows.setMoving(true)
    this.air.setMoving(true)
    setUploadBudgets(this.scene, true)
  }

  private onMoveEnd(): void {
    if (appState().panels.layers && appState().settings.air.fog) void this.surveyGround()
    this.tiles.setMoving(false)
    this.terrainShadows.setMoving(false)
    this.air.setMoving(false)
    setUploadBudgets(this.scene, false)
    this.readouts.refresh()
    this.imagery.updateAttribution()
    this.labels.onMoveEnd()
    this.lightPollution.onViewSettled()
    this.hikingTrails.onViewSettled()
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => {
      const view = currentView(this.scene)
      appState().patchSettings((d) => {
        d.lastCamera = view
      })
    }, 1200)
  }

  /** Where the light pollution overlay on the 3D Tiles centers: the view center, else the camera. */
  private overlayView(): OverlayView | null {
    const { target, camera } = appState()
    if (camera) {
      const at = target ?? camera
      return { longitude: at.longitude, latitude: at.latitude, heightAgl: camera.heightAgl ?? camera.heightMsl }
    }
    const c = cartographicDeg(this.scene.camera.positionWC)
    return c ? { longitude: c.longitude, latitude: c.latitude, heightAgl: Math.max(0, c.height) } : null
  }

  /** Where the hiking trails on the 3D Tiles need detail: around the camera and the view center. */
  private trailView(): TrailView | null {
    const at = cartographicDeg(this.scene.camera.positionWC)
    if (!at) return null
    const { target, camera } = appState()
    const ground = camera?.heightAgl != null ? camera.height - camera.heightAgl : 0
    const { frustum } = this.scene.camera
    return {
      longitude: at.longitude,
      latitude: at.latitude,
      heightAgl: Math.max(0, at.height - ground),
      target: target && {
        ...target,
        distance: Cartesian3.distance(this.scene.camera.positionWC, Cartesian3.fromDegrees(target.longitude, target.latitude, ground))
      },
      halfFov: frustum instanceof PerspectiveFrustum ? (frustum.fov ?? Math.PI / 3) / 2 : Math.PI / 6
    }
  }

  /** Re-reads target and readouts once detail has streamed in after the camera stopped. */
  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer)
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null
      if (this.destroyed) return
      this.readouts.refresh()
      this.labels.refresh()
      this.homeRange.stopLabels.refresh()
    }, 300)
  }

  // ───────────────────────────── sampling ─────────────────────────────

  /** Ellipsoidal ground height from the active surface (3D tiles or terrain). */
  async preciseGround(longitude: number, latitude: number): Promise<number | undefined> {
    if (this.tiles.tileset && appState().tilesetReady) {
      try {
        const [c] = await withTimeout(this.scene.sampleHeightMostDetailed([Cartographic.fromDegrees(longitude, latitude)]), 8000, [])
        if (c && Number.isFinite(c.height)) return c.height
      } catch {
        /* fall through */
      }
    }
    if (this.terrain.available) {
      const [h] = await this.terrain.sample([{ longitude, latitude }])
      if (h !== null) return h
    }
    return surfaceHeight(this.scene, longitude, latitude)
  }

  /** Terrain heights (ellipsoidal) for marker placement; null without a terrain source. */
  private async sampleTerrainHeights(points: Array<{ longitude: number; latitude: number }>): Promise<Array<number | null>> {
    if (!this.terrain.available) return points.map(() => null)
    return withTimeout(this.terrain.sample(points), 10_000, points.map(() => null))
  }

  private async sampleProfile(points: GeoPoint[]): Promise<{ heights: Array<number | null>; source: 'terrain' | 'tiles' }> {
    if (this.terrain.available) return { heights: await this.terrain.sample(points), source: 'terrain' }
    if (this.tiles.tileset) {
      const cartos = points.map((p) => Cartographic.fromDegrees(p.longitude, p.latitude))
      const out = await this.scene.sampleHeightMostDetailed(cartos)
      return { heights: out.map((c) => (c && Number.isFinite(c.height) ? c.height : null)), source: 'tiles' }
    }
    throw new Error('no elevation source (add a Cesium ion token or Google key)')
  }

  /** Approximate ground height for flights; never blocks for long. */
  async groundHeight(longitude: number, latitude: number): Promise<number> {
    // Without terrain the globe is the bare ellipsoid, whose coarse tiles sag hundreds of meters
    // below it where nothing finer has loaded yet (e.g. a place just searched for).
    // Nothing real is below it but the odd depression, so the error of clamping is small.
    if (!this.terrain.available) return Math.max(0, surfaceHeight(this.scene, longitude, latitude) ?? 0)
    const [h] = await withTimeout(this.terrain.sample([{ longitude, latitude }]), 1500, [null])
    return h ?? 0
  }

  // ───────────────────────────── commands ─────────────────────────────

  currentView(): CameraView {
    return currentView(this.scene)
  }

  /** The current view as a location: camera, lens, optionally the simulated time, and the spot. */
  bookmarkFromView(name: string, includeTime: boolean): NewBookmark {
    const { sim, viewfinder, settings } = appState()
    return {
      name,
      camera: this.currentView(),
      time: includeTime ? { utc: new Date(this.sun.utc).toISOString(), timeZone: sim.timeZone } : undefined,
      viewfinder: viewfinder ? structuredClone(settings.viewfinder) : undefined,
      position: this.locationSpot()
    }
  }

  /** Where a new location is: a dropped pin (inspect marker, then search pin), else the view center. */
  locationSpot(): GeoPosition {
    const canvas = this.scene.canvas
    const spot = this.inspector.point ?? this.searchMarker.point ?? pickSurface(this.scene, canvas.clientWidth / 2, canvas.clientHeight / 2)
    const c = spot && cartographicDeg(spot)
    // Nothing loaded under the view center (or looking at the sky): estimate, measure on the next visit.
    return c ? { longitude: c.longitude, latitude: c.latitude, height: c.height } : estimateTarget(this.currentView())
  }

  /** Flies to a saved location and restores its lens and simulated time. */
  async flyToBookmark(b: Bookmark): Promise<void> {
    // An open editor follows, so it never shows another location than the one in view.
    appState().set({ visitedLocation: b.id, activeLocation: appState().activeLocation && b.id })
    if (b.time) this.sun.setInstant(Date.parse(b.time.utc), b.time.timeZone)
    // A shot saved in viewfinder mode reopens framed with the same lens.
    if (b.viewfinder) {
      const lens = b.viewfinder
      appState().patchSettings((d) => void (d.viewfinder = structuredClone(lens)))
      appState().set({ viewfinder: true })
    }
    await this.camera.flyToView(b.camera)
    if (b.position.height === null) void this.measureLocation(b)
  }

  /**
   * Captures the exact viewfinder crop rectangle from the WebGL canvas along with every
   * camera, lens, time, and scene parameter needed to reconstruct the exact view later.
   */
  async captureViewfinder(): Promise<{
    blob: Blob
    width: number
    height: number
    camera: CameraView
    viewfinder: ViewfinderSettings
    time: BookmarkTime
    scene: ShotSceneState
    meta: ShotMeta
  } | null> {
    if (this.destroyed) return null
    const wasActive = appState().viewfinder
    const vf = structuredClone(appState().settings.viewfinder)
    if (!wasActive) appState().set({ viewfinder: true })
    // Snap the exact lens FOV (no 300 ms ease) before rendering the captured frame.
    this.viewfinder.snap(vf)
    // With preserveDrawingBuffer: false and requestRenderMode: true, render synchronously
    // and read the canvas in the exact same turn before the browser composites it.
    this.scene.requestRender()
    this.widget.render()

    const src = this.scene.canvas
    const cssW = src.clientWidth
    const cssH = src.clientHeight
    if (cssW <= 0 || cssH <= 0 || src.width <= 0 || src.height <= 0) return null
    const frame = fitFrame(cssW, cssH, lensView(vf).ratio, FRAME_INSET)
    const scaleX = src.width / cssW
    const scaleY = src.height / cssH
    const sx = Math.max(0, Math.round(frame.x * scaleX))
    const sy = Math.max(0, Math.round(frame.y * scaleY))
    const sw = Math.max(1, Math.min(src.width - sx, Math.round(frame.width * scaleX)))
    const sh = Math.max(1, Math.min(src.height - sy, Math.round(frame.height * scaleY)))

    const out = document.createElement('canvas')
    out.width = sw
    out.height = sh
    const ctx = out.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh)
    const air = this.airNow()
    const credits = readCredits(this.widget.creditDisplay.container)
    if (appState().settings.air.source === 'forecast' && !this.lightPollution.shown && (air.layer || air.haze !== null)) credits.push('Weather data by Open-Meteo.com')
    // Nothing to click in a picture: what the app keeps under "Data sources" must be on it.
    if (this.hikingTrails.shown) credits.push(HIKING_TRAILS_CREDIT_TEXT)
    drawCredits(ctx, credits, sw, sh, scaleX)

    const s = appState()
    const camera = this.currentView()
    const time: BookmarkTime = { utc: new Date(this.sun.utc).toISOString(), timeZone: s.sim.timeZone }
    const scene = { ...shotSceneFromSettings(s.settings), air: fixedAir(s.settings.air, air) }
    const meta: ShotMeta = {
      heightMsl: s.camera?.heightMsl ?? null,
      heightAgl: s.camera?.heightAgl ?? null,
      eyeLevel: s.eyeLevel,
      target: s.target ? { latitude: s.target.latitude, longitude: s.target.longitude } : null,
      sun: s.sun ? { azimuth: s.sun.azimuth, altitude: s.sun.altitude } : null,
      moon: s.moon ? { azimuth: s.moon.azimuth, altitude: s.moon.altitude, illumination: s.moon.illumination } : null,
      milkyWay: s.milkyWay ? { azimuth: s.milkyWay.azimuth, altitude: s.milkyWay.altitude } : null
    }

    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
    if (!blob) return null
    return { blob, width: sw, height: sh, camera, viewfinder: vf, time, scene, meta }
  }

  /**
   * Reconstructs a saved composition's exact view: camera pose, eye-level state, lens/frame,
   * exact UTC instant & time zone, lighting, shadows, exaggeration, night sky & overlays.
   */
  restoreShot(shot: Pick<SavedShot, 'camera' | 'viewfinder' | 'time' | 'scene'> & { eyeLevel: boolean }): void {
    if (this.destroyed) return
    this.sun.pause()
    appState().patchSettings((d) => {
      d.viewfinder = structuredClone(shot.viewfinder)
      d.lighting = shot.scene.lighting
      d.shadows = shot.scene.shadows
      d.detailShadows = shot.scene.detailShadows
      d.lightPreview = shot.scene.lightPreview
      d.air = { ...shot.scene.air }
      d.verticalExaggeration = shot.scene.verticalExaggeration
      d.imagery = shot.scene.imagery
      d.placeLabels = shot.scene.placeLabels
      d.lightPollution = structuredClone(shot.scene.lightPollution)
      d.hikingTrails = { ...shot.scene.hikingTrails }
      d.nightSky = structuredClone(shot.scene.nightSky)
      d.showSunIndicator = shot.scene.showSunIndicator
      d.showMoonIndicator = shot.scene.showMoonIndicator
      d.showMilkyWayIndicator = shot.scene.showMilkyWayIndicator
    })
    appState().set({ viewfinder: true })
    this.viewfinder.snap(shot.viewfinder)
    this.camera.setView(shot.camera)
    this.camera.restoreEyeLevel(shot.eyeLevel)
    // Update target/timeZone first, then apply the exact saved UTC instant & time zone so
    // crossing into a different time zone cannot shift the simulated instant.
    this.readouts.refresh()
    const utc = Date.parse(shot.time.utc)
    if (Number.isFinite(utc)) this.sun.setInstant(utc, shot.time.timeZone)
    this.labels.onMoveEnd()
    this.lightPollution.onViewSettled()
    this.hikingTrails.onViewSettled()
    this.requestRender()
  }

  /**
   * Opens the exact view of a photoearth:// link. Its height is above the ground, so the ground
   * is measured on the surface being shown: the 3D Tiles and the terrain differ by meters.
   */
  async openViewLink(link: ViewLink): Promise<void> {
    const token = ++this.viewLinkToken
    const current = () => !this.destroyed && token === this.viewLinkToken
    const wait = async (done: () => boolean, ms: number) => {
      for (const end = Date.now() + ms; current() && !done() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100))
    }
    // Right after launch, the surface that will be shown is still on its way.
    await wait(() => {
      const { tilesetReady, disable3dTiles } = appState()
      if (tilesetReady || !this.keys.cesiumIonToken) return true
      return (disable3dTiles || this.failed.tiles) && this.terrain.available
    }, 20_000)
    if (!current()) return
    const { latitude, longitude, heading, pitch, eye } = link
    const view = async (): Promise<CameraView> => {
      const ground = (await this.preciseGround(longitude, latitude)) ?? 0
      return { longitude, latitude, height: ground + eye, heading: (heading + 360) % 360, pitch, roll: 0 }
    }
    const eyeLevel = eye <= EYE_LEVEL_MAX_AGL
    const camera = await view()
    if (!current()) return
    const { settings, sim } = appState()
    const timeZone = link.time ? lookupTimeZone(latitude, longitude) : sim.timeZone
    const utc = link.time ? zonedToUtc(link.time.date, link.time.minutes, timeZone) : this.sun.utc
    this.restoreShot({
      camera,
      viewfinder: { ...settings.viewfinder, sensor: link.sensor, focalLength: link.focal, portrait: link.portrait, aspect: link.aspect },
      time: { utc: new Date(utc).toISOString(), timeZone },
      scene: { ...shotSceneFromSettings(settings), lighting: 'sun', verticalExaggeration: 1 },
      eyeLevel
    })
    // Coarse tiles can stand well above or below the real ground until the fine ones load, which
    // lifts the camera or ends eye level. Put both back until they hold with the view loaded,
    // unless the user has moved on.
    let height: number | null = null
    let steady = 0
    for (const end = Date.now() + 30_000; steady < 5 && Date.now() < end; ) {
      await new Promise((r) => setTimeout(r, 200))
      if (!current()) return
      const now = this.currentView()
      if (Math.abs(now.longitude - longitude) > 1e-6 || Math.abs(now.latitude - latitude) > 1e-6) return
      if (appState().pendingTiles > 0) {
        steady = 0
        continue
      }
      height ??= (await view()).height
      if (!current()) return
      if (Math.abs(now.height - height) < 0.05 && appState().eyeLevel === eyeLevel) {
        steady++
        continue
      }
      steady = 0
      this.camera.restoreEyeLevel(eyeLevel)
      this.camera.setView({ ...camera, height })
      this.requestRender()
    }
  }

  /**
   * A location saved before locations had a position only has one estimated from its camera.
   * Standing in its view again, the view center on the loaded surface replaces the estimate.
   */
  private async measureLocation(b: Bookmark): Promise<void> {
    const started = Date.now()
    while (appState().pendingTiles > 0 && Date.now() - started < 8000) await new Promise((r) => setTimeout(r, 250))
    const v = this.currentView()
    const still = Math.abs(v.longitude - b.camera.longitude) < 1e-6 && Math.abs(v.latitude - b.camera.latitude) < 1e-6 && Math.abs(v.height - b.camera.height) < 1
    if (this.destroyed || !still) return
    const canvas = this.scene.canvas
    const hit = pickSurface(this.scene, canvas.clientWidth / 2, canvas.clientHeight / 2)
    const c = hit && cartographicDeg(hit)
    if (!c) return
    const updated = await window.photoearth.bookmarks.update(b.id, { position: { longitude: c.longitude, latitude: c.latitude, height: c.height } })
    if (updated) appState().set({ bookmarks: appState().bookmarks.map((x) => (x.id === updated.id ? updated : x)) })
  }

  /** Reopens a saved elevation profile and frames its path. */
  async openSavedProfile(profile: SavedProfile): Promise<void> {
    this.inspector.clear()
    const vertices = this.profile.load(profile.points, profile.id)
    if (vertices.length < 2) return
    const sphere = BoundingSphere.fromPoints(vertices)
    const c = cartographicDeg(sphere.center)
    if (!c) return
    const ground = profile.points.reduce((sum, p) => sum + (p.height ?? 0), 0) / profile.points.length
    await this.camera.flyToLocation(c.latitude, c.longitude, { range: Math.max(sphere.radius * 2.6, 1500), groundHeight: ground, pitch: -45 })
  }

  /** Flies to a searched place and pins it, labeled with the name the user picked. */
  async goToPlace(place: PlaceDetails, label: { name: string; detail: string }): Promise<void> {
    const { latitude, longitude } = place.location
    let range = 6000
    if (place.viewport) {
      const diag = haversine(
        { latitude: place.viewport.low.latitude, longitude: place.viewport.low.longitude },
        { latitude: place.viewport.high.latitude, longitude: place.viewport.high.longitude }
      )
      range = Math.min(4.0e6, Math.max(1200, diag * 1.1))
    }
    const groundHeight = await this.groundHeight(longitude, latitude)
    const marker = this.searchMarker.show(
      {
        name: label.name || formatLatLon(latitude, longitude, appState().settings.coordFormat),
        detail: label.detail,
        latitude,
        longitude
      },
      groundHeight
    )
    await this.camera.flyToLocation(latitude, longitude, { range, groundHeight })
    await this.searchMarker.refine(marker)
  }

  async goToCoordinates(loc: ParsedLocation, detail = 'Coordinates'): Promise<void> {
    const groundHeight = await this.groundHeight(loc.longitude, loc.latitude)
    const marker = this.searchMarker.show(
      {
        name: formatLatLon(loc.latitude, loc.longitude, appState().settings.coordFormat),
        detail,
        latitude: loc.latitude,
        longitude: loc.longitude
      },
      groundHeight
    )
    await this.camera.flyToLocation(loc.latitude, loc.longitude, {
      range: loc.range ?? 4000,
      altitude: loc.altitude,
      heading: loc.heading,
      pitch: loc.tilt !== undefined ? loc.tilt - 90 : undefined,
      groundHeight
    })
    await this.searchMarker.refine(marker)
  }

  /** Flies back to the current search destination pin without replacing it. */
  async flyToDestination(): Promise<void> {
    const d = appState().destination
    if (!d) return
    const groundHeight = await this.groundHeight(d.longitude, d.latitude)
    await this.camera.flyToLocation(d.latitude, d.longitude, { range: 4000, groundHeight })
  }

  /** Opens Home Range and waits for a map click that sets home. */
  async pickHome(): Promise<void> {
    if (!this.homeRange.isOpen) await this.homeRange.open()
    this.homeRange.setPicking(true)
  }

  /** Uses this device's location as home, and goes there. */
  async setHomeToDevice(): Promise<void> {
    const location = await this.goToDeviceLocation()
    if (location) this.homeRange.setHome(location)
  }

  /** Flies to where this device is, keeping the heading, and pins it. */
  async goToDeviceLocation(): Promise<DeviceLocation | null> {
    const { locating, set, showToast } = appState()
    if (locating) return null
    set({ locating: true })
    const res = await window.photoearth
      .deviceLocation()
      .catch(() => ({ ok: false as const, error: 'This device could not determine its location.' }))
      .finally(() => set({ locating: false }))
    if (this.destroyed) return null
    if (!res.ok) {
      showToast(res.error)
      return null
    }
    const { latitude, longitude, accuracy } = res.location
    const groundHeight = await this.groundHeight(longitude, latitude)
    const detail = `within ${formatDistance(accuracy, appState().settings.units)}`
    const marker = this.searchMarker.show({ name: 'Your location', detail, latitude, longitude }, groundHeight)
    await this.camera.flyToLocation(latitude, longitude, { range: locationRange(res.location), groundHeight })
    await this.searchMarker.refine(marker)
    return res.location
  }

  /** Where Eye level stands: a dropped pin (inspect marker, then search pin), if any. */
  get eyeLevelSpot(): Cartesian3 | null {
    return this.inspector.point ?? this.searchMarker.point
  }

  /** Eye level on/off: at the dropped pin if there is one, else under the cursor. */
  toggleEyeLevel(): Promise<void> {
    return this.camera.toggleEyeLevel(this.eyeLevelSpot ?? undefined)
  }

  /**
   * Horizon panorama for an observer at `position`, else at the inspected point, the search
   * pin or the view center.
   */
  async openHorizon(position?: Cartesian3): Promise<void> {
    // In front, if it was already open behind another tool.
    if (this.horizon.isOpen) appState().set({ sheetFront: 'horizon' })
    const spot = position ?? this.inspector.point ?? this.searchMarker.point ?? cameraTarget(this.scene)
    this.inspector.clear()
    // On the 3D tiles a roof or tower counts as the observer's footing (at full detail); on
    // the terrain, or with exaggerated heights, the panorama's own grids give the ground.
    const { tilesetReady } = appState()
    const c = Cartographic.fromCartesian(spot)
    const tiles = tilesetReady && this.scene.verticalExaggeration === 1
    await this.horizon.open(spot, tiles ? this.preciseGround(toDeg(c.longitude), toDeg(c.latitude)) : undefined)
  }

  /** Traces the panorama at the alignment Camera pin (for what stands behind the Subject). */
  openHorizonAtAlignment(): Promise<void> {
    const spot = this.alignment.cameraSpot
    return spot ? this.openHorizon(spot) : Promise.resolve()
  }

  /** H: opens the panorama, or closes it when it is open. */
  toggleHorizon(): void {
    if (this.horizon.isOpen) this.horizon.close()
    else void this.openHorizon()
  }

  /** Stands at the panorama's observer, looking at an azimuth and altitude (degrees). */
  lookFromHorizon(azimuth: number, altitude: number): Promise<void> {
    const spot = this.horizon.spot
    if (!spot) return Promise.resolve()
    return this.camera.goToEyeLevel(spot, { heading: azimuth, pitch: altitude })
  }

  /**
   * Points the camera toward a sky target (azimuth & altitude in degrees): if already at
   * eye level, rotates in place; otherwise drops to eye level at the active pin or view center.
   */
  lookAtSky(azimuth: number, altitude: number): Promise<void> {
    const pitch = Math.max(-10, Math.min(85, altitude))
    if (appState().eyeLevel) {
      this.camera.setView({ ...this.currentView(), heading: azimuth, pitch, roll: 0 })
      return Promise.resolve()
    }
    const spot = this.eyeLevelSpot ?? cameraTarget(this.scene)
    return this.camera.goToEyeLevel(spot, { heading: azimuth, pitch })
  }

  /** X: opens or closes the Camera → Subject shot alignment planner. */
  toggleAlignment(): void {
    if (this.alignment.isOpen) this.alignment.close()
    else this.alignment.open()
  }

  /** Stands at the alignment Camera pin (at its configured eye height), facing the Subject or manual direction. */
  lookAlongAlignment(opts?: { enableViewfinder?: boolean }): Promise<void> {
    const { camera, geometry, eyeHeight, manualDirection } = appState().alignment
    if (!camera) return Promise.resolve()
    const spot = this.alignment.cameraSpot ?? Cartesian3.fromDegrees(camera.longitude, camera.latitude, camera.groundHeight)
    const heading = geometry ? geometry.bearing : manualDirection?.azimuth
    const pitch = geometry ? geometry.geometricAngle : manualDirection?.altitude
    if (heading === undefined || pitch === undefined) return this.camera.goToEyeLevel(spot, { heading: toDeg(this.scene.camera.heading), pitch: 0, eyeHeight })
    if (opts?.enableViewfinder) appState().set({ viewfinder: true })
    const aim = this.coreAlignmentPitch(pitch) ?? pitch
    return this.camera.goToEyeLevel(spot, { heading, pitch: Math.max(-85, Math.min(85, aim)), eyeHeight })
  }

  /** With a Milky Way result selected, the pitch that frames the core at the current time along with the subject. */
  private coreAlignmentPitch(subjectPitch: number): number | null {
    const { alignment, sim, viewfinder, settings } = appState()
    const { camera, filters, selectedMatchId } = alignment
    if (!camera || filters.bodies !== 'core' || selectedMatchId === null) return null
    const core = galacticCorePosition(zonedToUtc(sim.date, sim.minutes, sim.timeZone), camera.latitude, camera.longitude)
    const { frustum } = this.scene.camera
    const fov = viewfinder ? lensView(settings.viewfinder).vertical : toDeg(frustum instanceof PerspectiveFrustum ? (frustum.fovy ?? 0.8) : 0.8)
    return pitchWithCore(subjectPitch, core.altitude, fov)
  }

  /** Frames both Camera and Subject alignment pins from an overview vantage. */
  frameAlignment(): Promise<void> {
    const a = this.alignment.cameraSpot
    const b = this.alignment.subjectSpot
    if (!a && !b) return Promise.resolve()
    if (a && !b) {
      const c = cartographicDeg(a)
      return c ? this.camera.flyToLocation(c.latitude, c.longitude, { range: 2000, groundHeight: c.height }) : Promise.resolve()
    }
    if (!a && b) {
      const c = cartographicDeg(b)
      return c ? this.camera.flyToLocation(c.latitude, c.longitude, { range: 2000, groundHeight: c.height }) : Promise.resolve()
    }
    const sphere = BoundingSphere.fromPoints([a!, b!])
    const c = cartographicDeg(sphere.center)
    if (!c) return Promise.resolve()
    const { camera, subject } = appState().alignment
    const ground = ((camera?.groundHeight ?? 0) + (subject?.groundHeight ?? 0)) / 2
    return this.camera.flyToLocation(c.latitude, c.longitude, { range: Math.max(sphere.radius * 2.6, 1200), groundHeight: ground, pitch: -42 })
  }

  /** Uses the current inspect marker or search pin as the alignment Camera or Subject pin. */
  useActivePinForAlignment(role: 'camera' | 'subject'): void {
    const s = appState()
    const spot = this.inspector.point ?? this.searchMarker.point
    if (!spot) {
      appState().showToast('No inspected point or search pin on the map.')
      return
    }
    const label = this.inspector.point ? undefined : s.destination?.name
    if (role === 'camera') void this.alignment.setCamera(spot, label)
    else void this.alignment.setSubject(spot, label)
  }

  /** Uses the camera's current ground footprint as the alignment Camera pin. */
  useCurrentCameraForAlignment(): void {
    const cam = this.scene.camera
    const c = Cartographic.fromCartesian(cam.positionWC)
    if (!c) return
    void this.alignment.setCameraFromCoords(toDeg(c.longitude), toDeg(c.latitude), surfaceHeight(this.scene, toDeg(c.longitude), toDeg(c.latitude)) ?? c.height)
  }

  /** Enforces mutual exclusion across map pick/draw modes so only one is active at a time. */
  private cancelOtherPickModes(except: 'profile' | 'alignment' | 'viewshed' | 'faceLight' | 'homeRange'): void {
    if (except !== 'profile' && this.profile?.drawing) this.profile.cancelOrFinish()
    if (except !== 'alignment' && this.alignment?.pickMode !== null) this.alignment.setPickMode(null)
    if (except !== 'viewshed' && this.viewshed?.picking !== null) this.viewshed.setPicking(null)
    if (except !== 'faceLight' && this.faceLight?.picking) this.faceLight.setPicking(false)
    if (except !== 'homeRange' && this.homeRange?.picking) this.homeRange.setPicking(false)
  }

  startProfile(): void {
    this.cancelOtherPickModes('profile')
    this.inspector.clear()
    this.profile.start()
    appState().set({ sheetFront: 'profile' })
  }

  /**
   * Opens or moves the viewshed analysis to `position`, else to the inspected point, the
   * search pin, or the view center.
   */
  async openViewshed(position?: Cartesian3): Promise<void> {
    if (this.viewshed.isOpen) appState().set({ sheetFront: 'viewshed' })
    const spot = position ?? this.inspector.point ?? this.searchMarker.point ?? cameraTarget(this.scene)
    const { tilesetReady, settings } = appState()
    this.viewshed.configure(settings.viewshed, settings.units)
    const c = Cartographic.fromCartesian(spot)
    const tiles = tilesetReady && this.scene.verticalExaggeration === 1
    await this.viewshed.open(spot, tiles ? this.preciseGround(toDeg(c.longitude), toDeg(c.latitude)) : undefined)
    this.refreshInspectViewshed()
  }

  /** Starts clicking a viewshed target on the map (a point or an area's corners); null stops. */
  pickViewshedTarget(picking: ViewshedPicking): void {
    if (picking) {
      this.cancelOtherPickModes('viewshed')
      if (picking === 'area') this.inspector.clear()
    }
    this.viewshed.setPicking(picking)
  }

  /** Opens Shot alignment with Camera = inspected vantage and Subject = active viewshed target. */
  async alignFromViewshed(): Promise<void> {
    const spot = this.inspector.point
    const target = appState().viewshed.target
    if (!spot || !target) return
    const { viewshed: vs } = appState().settings
    const c = Cartographic.fromCartesian(spot)
    if (!c) return
    const camLon = toDeg(c.longitude)
    const camLat = toDeg(c.latitude)
    const ground = (await this.preciseGround(camLon, camLat).catch(() => undefined)) ?? c.height
    this.cancelOtherPickModes('alignment')
    this.alignment.openFromPair(
      { longitude: camLon, latitude: camLat, groundHeight: ground, label: 'Inspected vantage' },
      {
        longitude: target.longitude,
        latitude: target.latitude,
        groundHeight: target.groundEllipsoidal + vs.targetOffset,
        label: target.area ? 'Viewshed area' : 'Viewshed target'
      },
      vs.viewerOffset
    )
  }

  /** Face light: outlines a (new) face on the map. */
  drawFace(): void {
    this.faceLight.start()
    this.faceLight.setPicking(true)
  }

  /** Face light for the area the visible-area tool has as its target. */
  async faceLightFromViewshed(): Promise<void> {
    if (this.viewshed.targetArea) await this.faceLight.open(this.viewshed.targetArea)
  }

  /** Flies to the face that Face light is about. */
  async flyToFace(): Promise<void> {
    const c = this.faceLight.center
    if (c) await this.camera.flyToLocation(toDeg(c.latitude), toDeg(c.longitude), { range: 4000, groundHeight: c.height })
  }

  /** Shot alignment with "Where to stand" on; asks for a subject first if there is none. */
  openStandFinder(): void {
    this.alignment.open(appState().alignment.subject ? null : 'subject')
    appState().patchStand({ on: true })
  }

  /** Takes a "Where to stand" spot as the camera, at its time. */
  useStandSpot(spot: StandSpot, look = false): void {
    this.sun.setInstant(spot.utc, appState().alignment.stand.timeZone)
    const placed = this.alignment.setCameraFromCoords(spot.longitude, spot.latitude, spot.ground)
    if (look) void placed.then(() => this.lookAlongAlignment())
  }

  /** Opens the viewshed for the area just outlined (unless the outline isn't usable yet). */
  async finishViewshedArea(): Promise<void> {
    await this.viewshed.finishArea()
    this.refreshInspectViewshed()
  }

  /** Shift+V: opens viewshed at the pin or view center, or clears it when already open. */
  toggleViewshed(): void {
    if (this.viewshed.isOpen) this.viewshed.clear()
    else void this.openViewshed()
  }

  /** Flies the camera back to frame the active viewshed target. */
  async flyToViewshedTarget(): Promise<void> {
    const target = appState().viewshed.target
    if (!target) return
    const range = Math.max(1500, Math.min(appState().settings.viewshed.radius * 0.45, 12000))
    await this.camera.flyToLocation(target.latitude, target.longitude, {
      range,
      groundHeight: target.groundEllipsoidal
    })
  }

  /**
   * Stands at the inspected point at eye level, looking back toward the viewshed target.
   * Optionally opens the viewfinder to preview focal-length framing of the target.
   */
  async lookAtViewshedTarget(openViewfinder = false): Promise<void> {
    const spot = this.inspector.point
    const check = appState().inspectViewshed
    if (!spot || !check) return
    if (openViewfinder) appState().set({ viewfinder: true })
    await this.camera.goToEyeLevel(spot, {
      heading: check.bearingToTarget,
      pitch: Math.max(-60, Math.min(60, check.pitchToTarget))
    })
  }

  /** Refreshes line-of-sight readout for the inspected point against the active viewshed. */
  refreshInspectViewshed(): void {
    const point = this.inspector?.point
    const next = point && this.viewshed?.isOpen ? this.viewshed.checkPoint(point) : null
    if (next === null && appState().inspectViewshed === null) return
    appState().set({ inspectViewshed: next })
  }
}
