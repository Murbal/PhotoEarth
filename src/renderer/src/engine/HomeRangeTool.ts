import {
  Cartesian2,
  Cartesian3,
  ClassificationType,
  Color,
  EllipsoidSurfaceAppearance,
  GeometryInstance,
  GroundPrimitive,
  HorizontalOrigin,
  LabelStyle,
  Material,
  Rectangle,
  RectangleGeometry,
  VerticalOrigin,
  type CesiumWidget,
  type Entity
} from 'cesium'
import type { HomeRangeSettings } from '@shared/types'
import { HomeRangeClient } from '../lib/homeRange/client'
import type { LonLat } from '../lib/homeRange/geo'
import { planTrips } from '../lib/homeRange/plan'
import { onFootTimes } from '../lib/homeRange/stops'
import { paintReach, type ReachGrid } from '../lib/homeRange/raster'
import { lookupTimeZone } from '../lib/timezone'
import { appState, useAppStore } from '../store/appStore'
import { StopLabels } from './StopLabels'
import { cartographicDeg } from './util'

const HOME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="44" viewBox="0 0 34 44">
<path d="M17 42.5S3 27.8 3 16.5a14 14 0 0 1 28 0C31 27.8 17 42.5 17 42.5z" fill="#5452c8" stroke="#ffffff" stroke-width="2.5"/>
<path d="M10 16.5 17 10l7 6.5M12 15.5V22h10v-6.5" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const HOME_IMAGE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(HOME_SVG)}`

/** Slider drags change settings many times a second; search once they pause. */
const SEARCH_DELAY = 120

/**
 * Home Range: how far public transport reaches from home and back within a time limit, from
 * timetables the user imported. The timetables and the search live in a worker; this drapes the
 * result on the map and keeps it current while the tool is open.
 */
export class HomeRangeTool {
  private readonly client = new HomeRangeClient()
  readonly stopLabels: StopLabels
  private primitive: GroundPrimitive | null = null
  private marker: Entity | null = null
  private markerRequest = 0
  private timer: number | null = null
  private searching = false
  /** The next search waits for the running one. */
  private queued = false
  /** Changes with everything a search depends on, so a result for older settings is dropped. */
  private generation = 0
  private destroyed = false
  private readonly unsubscribe: Array<() => void>

  constructor(
    private readonly widget: CesiumWidget,
    private readonly sampleGround: (longitude: number, latitude: number) => Promise<number | undefined>,
    private readonly onPickStart: () => void,
    onLabelsChange: () => void
  ) {
    this.stopLabels = new StopLabels(widget.scene, onLabelsChange)
    this.unsubscribe = [
      useAppStore.subscribe(
        (s) => {
          const { opacity: _, stopNames: __, ...search } = s.settings.homeRange
          return JSON.stringify([search, s.sim.date])
        },
        () => this.isOpen && this.refresh()
      ),
      useAppStore.subscribe(
        (s) => s.settings.homeRange.opacity,
        (opacity) => this.setOpacity(opacity)
      ),
      useAppStore.subscribe(
        (s) => (s.settings.homeRange.stopNames ? s.homeRange.stops : null),
        (stops) => {
          const { homeRange, settings } = appState()
          this.stopLabels.set(stops && homeRange.grid ? onFootTimes(stops, homeRange.grid) : [], settings.homeRange.maxMinutes)
        }
      )
    ]
  }

  get isOpen(): boolean {
    return appState().homeRange.open
  }

  get picking(): boolean {
    return appState().homeRange.picking
  }

  async open(): Promise<void> {
    appState().patchHomeRange({ open: true })
    this.refresh()
    if (appState().homeRange.timetables) return
    try {
      appState().patchHomeRange({ timetables: await this.client.list() })
      this.refresh()
    } catch (error) {
      this.fail(error)
    }
  }

  close(): void {
    this.generation++
    this.queued = false
    // Imports go on, and the list is still right the next time.
    const { timetables, importing } = appState().homeRange
    appState().resetHomeRange()
    appState().patchHomeRange({ timetables, importing })
    this.showMarker(null)
    this.showGrid(null)
  }

  /** Waits for a map click that sets home. */
  setPicking(picking: boolean): void {
    if (picking) this.onPickStart()
    if (picking !== this.picking) appState().patchHomeRange({ picking })
  }

  setHome({ longitude, latitude }: LonLat): void {
    this.setPicking(false)
    appState().patchSettings((d) => void (d.homeRange.home = { longitude, latitude }))
  }

  setHomeAt(position: Cartesian3): void {
    const c = cartographicDeg(position)
    if (c) this.setHome(c)
  }

  async import(files: File[]): Promise<void> {
    const { home } = appState().settings.homeRange
    if (!home || appState().homeRange.importing) return
    appState().patchHomeRange({ error: null })
    const failures: string[] = []
    for (const [i, file] of files.entries()) {
      const show = (fraction: number) => appState().patchHomeRange({ importing: { name: file.name, fraction, index: i, count: files.length } })
      show(0)
      try {
        appState().patchHomeRange({ timetables: await this.client.import(file, home, show) })
      } catch (error) {
        failures.push(`${file.name}: ${(error as Error).message}`)
      }
      if (this.destroyed) return
    }
    appState().patchHomeRange({ importing: null })
    if (this.isOpen) this.refresh(failures.join(' ') || null)
    else if (failures.length) appState().showToast(failures[0])
  }

  async remove(id: string): Promise<void> {
    try {
      appState().patchHomeRange({ timetables: await this.client.remove(id) })
      if (this.isOpen) this.refresh()
    } catch (error) {
      this.fail(error)
    }
  }

  destroy(): void {
    this.destroyed = true
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.unsubscribe.forEach((u) => u())
    this.client.destroy()
    this.stopLabels.destroy()
    this.showGrid(null)
  }

  // ───────────────────────────── search ─────────────────────────────

  private refresh(error: string | null = null): void {
    this.generation++
    this.queued = false
    const { homeRange } = appState().settings
    this.showMarker(homeRange.home)
    const ready = !!homeRange.home && !!appState().homeRange.timetables?.length
    appState().patchHomeRange({ error, status: ready ? 'searching' : 'idle', ...(!ready && { grid: null, stops: [] }) })
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
    if (!ready) this.showGrid(null)
    else this.timer = window.setTimeout(() => void this.search(), SEARCH_DELAY)
  }

  private async search(): Promise<void> {
    this.timer = null
    if (this.searching) {
      this.queued = true
      return
    }
    const { settings, sim } = appState()
    const { home, maxMinutes, walkMinutes } = settings.homeRange
    if (!home || !this.isOpen) return
    this.searching = true
    this.queued = false
    const generation = this.generation
    try {
      const trips = planTrips(settings.homeRange, sim.date, lookupTimeZone(home.latitude, home.longitude))
      const { grid, stops } = await this.client.search(home, trips, { maxMinutes, walkMinutes })
      // Closed, or the settings, home or the timetables changed meanwhile.
      if (this.destroyed || generation !== this.generation) return
      appState().patchHomeRange({ grid, stops, status: 'ready' })
      this.showGrid(grid, settings.homeRange)
    } catch (error) {
      if (generation === this.generation) this.fail(error)
    } finally {
      this.searching = false
      if (this.queued && !this.destroyed) void this.search()
    }
  }

  private fail(error: unknown): void {
    if (this.destroyed || !this.isOpen) return
    appState().patchHomeRange({ status: 'error', grid: null, stops: [], error: (error as Error).message })
    this.showGrid(null)
  }

  // ───────────────────────────── map ─────────────────────────────

  private showGrid(grid: ReachGrid | null, settings?: HomeRangeSettings): void {
    const { scene } = this.widget
    const previous = this.primitive
    this.primitive = null
    if (!grid || !settings) {
      if (previous) scene.primitives.remove(previous)
      scene.requestRender()
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = grid.width
    canvas.height = grid.height
    canvas.getContext('2d')!.putImageData(new ImageData(paintReach(grid, settings.maxMinutes), grid.width, grid.height), 0, 0)
    const wrap = (longitude: number) => ((((longitude + 180) % 360) + 360) % 360) - 180
    const material = Material.fromType('Image', { image: canvas, color: Color.WHITE.withAlpha(settings.opacity) })
    const primitive = new GroundPrimitive({
      geometryInstances: new GeometryInstance({
        geometry: new RectangleGeometry({
          rectangle: Rectangle.fromDegrees(wrap(grid.west), grid.south, wrap(grid.east), grid.north),
          vertexFormat: EllipsoidSurfaceAppearance.VERTEX_FORMAT
        })
      }),
      appearance: new EllipsoidSurfaceAppearance({ material, flat: true, translucent: true }),
      // On the 3D Tiles and on the terrain globe standing in for them.
      classificationType: ClassificationType.BOTH,
      allowPicking: false
    })
    this.primitive = primitive
    scene.primitives.add(primitive)
    // It's built over several frames, which have to be asked for; the old one stays up until then.
    const remove = scene.postRender.addEventListener(() => {
      if (this.primitive === primitive && !primitive.ready) return scene.requestRender()
      remove()
      if (previous) scene.primitives.remove(previous)
      scene.requestRender()
    })
    scene.requestRender()
  }

  private setOpacity(opacity: number): void {
    const uniforms = (this.primitive?.appearance.material as Material | undefined)?.uniforms as { color: Color } | undefined
    if (!uniforms) return
    uniforms.color = Color.WHITE.withAlpha(opacity)
    this.widget.scene.requestRender()
  }

  private showMarker(home: LonLat | null): void {
    const request = ++this.markerRequest
    const { entities, scene } = this.widget
    if (!home) {
      if (this.marker) entities.remove(this.marker)
      this.marker = null
      this.stopLabels.home = null
      scene.requestRender()
      return
    }
    const place = (height: number) => {
      const position = Cartesian3.fromDegrees(home.longitude, home.latitude, height)
      this.stopLabels.home = position
      if (this.marker) this.marker.position = position as never
      else {
        this.marker = entities.add({
          position,
          billboard: { image: HOME_IMAGE, width: 28, height: 36, verticalOrigin: VerticalOrigin.BOTTOM, disableDepthTestDistance: Number.POSITIVE_INFINITY },
          label: {
            text: 'Home',
            font: '600 13px system-ui, -apple-system, "Segoe UI", sans-serif',
            fillColor: Color.WHITE,
            outlineColor: Color.BLACK.withAlpha(0.75),
            outlineWidth: 3,
            style: LabelStyle.FILL_AND_OUTLINE,
            horizontalOrigin: HorizontalOrigin.CENTER,
            verticalOrigin: VerticalOrigin.BOTTOM,
            pixelOffset: new Cartesian2(0, -40),
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
      }
      scene.requestRender()
    }
    const at = `${home.longitude},${home.latitude}`
    if (this.marker?.name === at) return
    place(0)
    this.marker!.name = at
    void this.sampleGround(home.longitude, home.latitude)
      .then((height) => {
        if (height !== undefined && request === this.markerRequest && !this.destroyed) place(height)
      })
      .catch(() => undefined)
  }
}
