import {
  BillboardCollection,
  BlendOption,
  Cartesian2,
  Cartesian3,
  Ellipsoid,
  HorizontalOrigin,
  IntersectionTests,
  NearFarScalar,
  Ray,
  SceneTransforms,
  VerticalOrigin,
  type Billboard,
  type Scene
} from 'cesium'
import type { ApiCheck, LatLng, PlaceTile, Result } from '@shared/types'
import {
  classOf,
  comparePriority,
  KnownPlaces,
  minRangeOf,
  overlaps,
  RateLimiter,
  rangeOf,
  tileKey,
  tilesForView,
  type KnownPlace,
  type ScreenBox,
  type TileCoord
} from '../lib/placeLabels'
import { appState } from '../store/appStore'
import { drawTextImage, TEXT_PAD, textImageHeight, textImageScale } from './textImage'
import { cartographicDeg, MIN_SURFACE_M, raycastSurface, surfaceHeight, toDeg } from './util'

/**
 * Tile requests per minute at most. Tiles are kept, so normal exploring stays far below this;
 * it stops a bug from re-requesting endlessly.
 */
const MAX_PER_MINUTE = 120
const MAX_CONCURRENT = 4
const MAX_VISIBLE = 60
/** Air between two labels, CSS pixels. */
const PADDING = 6
/** Labels fade out from this share of their range on. */
const FADE_FROM = 0.88
/**
 * Wait this long after the camera stops before querying the new view. Cesium reports the stop
 * only after half a second at rest, so this just keeps quick stops in a row from adding up.
 */
const SETTLE_MS = 100
/** Re-declutter at most this often while the view moves. */
const UPDATE_MS = 90
/**
 * Ray-cast time per update at rest (surface anchors and line of sight; each cast walks tile
 * geometry on the CPU). None while the camera moves: those frames have no time to spare.
 */
const RAY_BUDGET_MS = 6
/** No frame rendered for this long: the camera is at rest. */
const REST_AFTER_MS = 100
/** Surface anchors are found by casting down from this height above the ellipsoid. */
const CLAMP_FROM_M = 10000
/** Above this camera height, labels not yet clamped to the surface use sea level instead. */
const UNCLAMPED_OK_M = 20000

const FAMILY = "'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, Inter, Roboto, sans-serif"

const WHITE = '#ffffff'
const AREA_FILL = '#dde5ee'
const PEAK_FILL = '#f4e3c3'
const TOWN_FILL = '#f2f4f7'

/** Bottom of a name above its place, CSS pixels. */
const LIFT = 4
/** Images are drawn into Cesium's atlas in the background: frames are asked for this long. */
const IMAGES_MS = 3_000
/** Images of names shown before are kept up to this much memory, then drawn again when needed. */
const MAX_IMAGE_BYTES = 16 * 1024 * 1024

interface Style {
  font: string
  size: number
  fill: string
  prefix: string
  upper: boolean
}

function styleFor(place: KnownPlace): Style {
  const style = (size: number, weight: number, fill: string, prefix = '', upper = false): Style => ({
    font: `${weight} ${size}px ${FAMILY}`,
    size,
    fill,
    prefix,
    upper
  })
  switch (place.kind) {
    case 'country':
      return style(15, 600, WHITE, '', true)
    case 'state':
      return style(12, 500, AREA_FILL, '', true)
    case 'peak':
      return style(12, 500, PEAK_FILL, '▲ ')
    case 'suburb':
    case 'hamlet':
      return style(12, 500, TOWN_FILL)
    case 'village':
      return style(13, 600, TOWN_FILL)
    default: {
      const level = classOf(place)
      return style(level <= 1 ? 16 : level <= 4 ? 15 : 14, 600, WHITE)
    }
  }
}

interface Entry {
  place: KnownPlace
  text: string
  style: Style
  range: number
  minRange: number
  width: number
  height: number
  /** Made when the label first shows: most places known never find room on screen. */
  label: Billboard | null
  /** Where the place is at sea level. */
  base: Cartesian3
  /** Line of sight from `seenFrom`: whether terrain or buildings hide the anchor. */
  occluded: boolean | null
  seenFrom: Cartesian3
  /** Zoom `base` is from (see KnownPlace.zoom). */
  zoom: number
  /** Where the label stands on the loaded surface (3D tiles or terrain), once found. */
  anchor: Cartesian3 | null
  /** The surface below may have changed (new detail loaded): find the anchor again. */
  anchorStale: boolean
}

/** What decides which tiles a view needs; `agl` is the camera's height above the ground, `pitch` in degrees. */
interface QueryView {
  target: LatLng
  agl: number
  pitch: number
}

export interface PlaceLabelEvents {
  onError: (check: ApiCheck) => void
  onReady: () => void
}

/** Device pixels per CSS pixel the scene renders at (Cesium marks it private but keeps it stable). */
const pixelRatioOf = (scene: Scene): number => (scene as unknown as { pixelRatio?: number }).pixelRatio ?? 1

const scratchScreen = new Cartesian2()
const scratchToLabel = new Cartesian3()
const scratchRay = new Ray()
const scratchTop = new Cartesian3()
/** A `seenFrom` that makes the next update re-check the line of sight. */
const FAR = new Cartesian3(1e12, 0, 0)

/**
 * Place names in the 3D view, in the style of Google Earth: upright text anchored on
 * the ground at each place (clamped to the 3D tiles or terrain), hidden as a whole when a
 * ridge or building blocks the line of sight to it, fading out with distance and decluttered
 * on screen.
 *
 * Names and positions come from OpenStreetMap vector tiles, loaded around the view after the
 * camera settles: small zooms hold the main places of a wide area, bigger ones local detail.
 * A flight loads them for its destination when it starts.
 */
export class PlaceLabels {
  /** Screen areas other labels take (CSS pixels); names keep clear of them. */
  avoid: () => ScreenBox[] = () => []
  private collection: BillboardCollection
  /** Image pixels per CSS pixel of the names' images. */
  private imageScale: number
  private imagesUntil = 0
  private readonly known = new KnownPlaces()
  private readonly entries = new Map<string, Entry>()
  private sorted: Entry[] = []
  private readonly requested = new Set<string>()
  private queue: TileCoord[] = []
  private inflight = 0
  private readonly limiter = new RateLimiter(MAX_PER_MINUTE, 60_000)
  private limitTimer: number | null = null
  private blocked = false
  private generation = 0
  /** TileJSON address the known places are from. */
  private source: string | null = null
  private enabled = false
  private settleTimer: number | null = null
  private trailingTimer: number | null = null
  private lastUpdate = 0
  private dirty = true
  private readonly lastPos = new Cartesian3()
  private readonly lastDir = new Cartesian3()
  /** Camera of the previous rendered frame: whether the view is moving right now. */
  private readonly framePos = new Cartesian3()
  private readonly frameDir = new Cartesian3()
  private moving = false
  private lastFrameAt = 0
  /** The flight (`flyTo`) whose destination was queried last. */
  private flight: unknown
  private readonly measure = document.createElement('canvas').getContext('2d')
  private readonly removePostRender: () => void

  constructor(
    private readonly scene: Scene,
    private readonly events: PlaceLabelEvents,
    private readonly load: (tile: TileCoord) => Promise<Result<PlaceTile>>,
    /** Ellipsoidal ground height where the current flight ends, if known. */
    private readonly flightGround: () => number | null = () => null
  ) {
    this.imageScale = textImageScale(pixelRatioOf(scene))
    this.collection = this.addCollection()
    this.removePostRender = scene.postRender.addEventListener(() => this.onPostRender())
  }

  private addCollection(): BillboardCollection {
    const collection = new BillboardCollection({ scene: this.scene, blendOption: BlendOption.TRANSLUCENT })
    collection.show = this.enabled
    this.scene.primitives.add(collection)
    return collection
  }

  /** Starts over with empty image memory: every name showing is drawn again. */
  private renewImages(): void {
    this.scene.primitives.remove(this.collection)
    this.collection = this.addCollection()
    for (const entry of this.entries.values()) entry.label = null
    this.poke()
  }

  private get active(): boolean {
    return this.enabled
  }

  /** Turns the labels on or off for this tile source. `retry` clears a previous error. */
  configure(source: string, enabled: boolean, retry = false): void {
    if (source !== this.source) {
      this.source = source
      this.reset()
    } else if (retry) {
      this.blocked = false
    }
    this.enabled = enabled
    this.collection.show = this.active
    this.dirty = true
    if (this.active) this.plan()
    else this.stopQueries()
    this.scene.requestRender()
  }

  /** Mountain peaks found so far (the horizon panorama names its skyline with them too). */
  knownPeaks(): KnownPlace[] {
    return [...this.known.byId.values()].filter((p) => p.kind === 'peak')
  }

  /** Call when the camera stops: queries the new view once it has settled. */
  onMoveEnd(): void {
    if (!this.active) return
    if (this.settleTimer !== null) window.clearTimeout(this.settleTimer)
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = null
      if ((this.collection as unknown as { sizeInBytes: number }).sizeInBytes > MAX_IMAGE_BYTES) this.renewImages()
      this.plan()
    }, SETTLE_MS)
  }

  /**
   * Re-runs decluttering and the line-of-sight checks (call when tiles finish loading: labels
   * re-clamp to the finer surface and new geometry may hide them). Labels keep their current
   * visibility until they are re-checked.
   */
  refresh(): void {
    for (const entry of this.entries.values()) {
      Cartesian3.clone(FAR, entry.seenFrom)
      entry.anchorStale = true
    }
    // The loaded ground can move the view's center, and with it the tiles the view needs.
    if (this.active) this.plan()
    this.poke()
  }

  /** Declutters again (call when `avoid` changed). */
  poke(): void {
    this.dirty = true
    this.requestUpdate()
  }

  private reset(): void {
    this.generation++
    this.known.clear()
    this.entries.clear()
    this.sorted = []
    this.collection.removeAll()
    this.requested.clear()
    this.queue = []
    this.inflight = 0
    this.blocked = false
  }

  // ───────────────────────────── queries ─────────────────────────────

  private stopQueries(): void {
    this.queue = []
    if (this.limitTimer !== null) window.clearTimeout(this.limitTimer)
    this.limitTimer = null
  }

  /** Queues what the current view needs; tiles of views already left are dropped. */
  private plan(): void {
    this.queue = []
    if (!this.active) return
    const view = this.scene.camera._currentFlight ? this.flightView() : this.currentView()
    if (!view) return
    // Distance to the view's center, from the height above ground and the pitch.
    const down = Math.sin((Math.min(-10, view.pitch) * -Math.PI) / 180)
    const distance = Math.max(50, view.agl) / down
    this.queue = tilesForView(view.target, distance).filter((t) => !this.requested.has(tileKey(t)))
    this.pump()
  }

  private currentView(): QueryView | null {
    const { target, camera } = appState()
    return target && camera ? { target, agl: camera.heightAgl ?? camera.heightMsl, pitch: camera.pitch } : null
  }

  /** The view a flight ends in, which Cesium works out when the flight starts. */
  private flightView(): QueryView | null {
    const { positionWC, directionWC, pitch } = this.scene.preloadFlightCamera
    const eye = cartographicDeg(positionWC)
    if (!eye) return null
    const ground = this.flightGround() ?? surfaceHeight(this.scene, eye.longitude, eye.latitude) ?? 0
    const r = this.scene.ellipsoid.radii
    const ray = new Ray(positionWC, directionWC)
    const hit = IntersectionTests.rayEllipsoid(ray, new Ellipsoid(r.x + ground, r.y + ground, r.z + ground))
    // Looking at the sky: the surroundings of the camera, as at rest.
    const target = (hit && hit.start > 0 && cartographicDeg(Ray.getPoint(ray, hit.start))) || eye
    return { target, agl: eye.height - ground, pitch: toDeg(pitch) }
  }

  private pump(): void {
    while (this.active && this.inflight < MAX_CONCURRENT && this.queue.length && !this.blocked) {
      const wait = this.limiter.wait(1, performance.now())
      if (wait > 0) {
        // Over the per-minute limit: carry on once older requests age out.
        if (this.limitTimer === null) {
          this.limitTimer = window.setTimeout(() => {
            this.limitTimer = null
            this.pump()
          }, wait + 50)
        }
        return
      }
      const tile = this.queue.shift()!
      const key = tileKey(tile)
      this.requested.add(key)
      this.inflight++
      this.limiter.record(1, performance.now())
      const generation = this.generation
      void this.load(tile)
        .catch((): Result<PlaceTile> => ({ ok: false, error: { status: 'error', message: 'Place names could not be loaded.' } }))
        .then((res) => {
          if (generation !== this.generation) return
          this.inflight--
          if (res.ok) {
            if (this.known.merge(tile.z, res.data.places)) this.sync()
            this.events.onReady()
          } else {
            // Offline or a transient error: allow this tile again later. Anything else (a
            // wrong address, a used-up quota) stops requests until the user retries.
            this.requested.delete(key)
            if (res.error.status !== 'offline' && res.error.status !== 'error') this.blocked = true
            if (res.error.status !== 'error') this.events.onError(res.error)
          }
          this.pump()
        })
    }
  }

  // ───────────────────────────── labels ─────────────────────────────

  /** Takes in new places and ones whose importance or position changed. */
  private sync(): void {
    for (const place of this.known.byId.values()) {
      const entry = this.entries.get(place.id)
      const style = styleFor(place)
      const range = rangeOf(place)
      if (entry) {
        if (entry.zoom !== place.zoom) {
          entry.zoom = place.zoom
          Cartesian3.fromDegrees(place.longitude, place.latitude, 0, this.scene.ellipsoid, entry.base)
          if (entry.label && !entry.anchor) entry.label.position = entry.base
          entry.anchorStale = true
        }
        if (entry.range === range && entry.style.font === style.font) continue
      }
      const text = style.prefix + (style.upper ? place.name.toLocaleUpperCase('en') : place.name)
      const looks = { text, style, range, minRange: minRangeOf(place), width: Math.ceil(this.textWidth(text, style.font)), height: style.size + 6 }
      if (entry) {
        Object.assign(entry, looks)
        if (entry.label) this.restyle(entry, entry.label)
        continue
      }
      this.entries.set(place.id, {
        place,
        ...looks,
        zoom: place.zoom,
        label: null,
        base: Cartesian3.fromDegrees(place.longitude, place.latitude, 0, this.scene.ellipsoid),
        occluded: null,
        seenFrom: new Cartesian3(),
        anchor: null,
        anchorStale: true
      })
    }
    this.sorted = [...this.entries.values()].sort((a, b) => comparePriority(a.place, b.place))
    this.poke()
  }

  private restyle(entry: Entry, label: Billboard): void {
    const { text, style, width, range, minRange: min } = entry
    const height = textImageHeight(style.size)
    const image = { text, font: style.font, size: style.size, fill: style.fill, width, height }
    label.width = width
    label.height = height
    label.setImage(`${style.font}|${style.fill}|${text}`, () => drawTextImage(image, this.imageScale))
    this.imagesUntil = performance.now() + IMAGES_MS
    // Areas fade in as the camera rises; everything else fades out toward its range.
    // Only over the last stretch: a half-faded name reads as clutter and still takes up room.
    label.translucencyByDistance = min > 0 ? new NearFarScalar(min, 0, min * 1.6, 1) : new NearFarScalar(range * FADE_FROM, 1, range, 0)
  }

  private createLabel(entry: Entry): Billboard {
    const label = this.collection.add({
      position: entry.anchor ?? entry.base,
      horizontalOrigin: HorizontalOrigin.CENTER,
      verticalOrigin: VerticalOrigin.BOTTOM,
      pixelOffset: new Cartesian2(0, TEXT_PAD - LIFT),
      // Placed on the surface by update() (not CLAMP_TO_GROUND: Cesium re-clamps every
      // label on every newly loaded tile, ray casting each one, which stalls camera motion).
      // Never clipped by the ground; occlusion is decided per label below.
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: false
    })
    this.restyle(entry, label)
    return label
  }

  private textWidth(text: string, font: string): number {
    if (!this.measure) return text.length * 7
    this.measure.font = font
    return this.measure.measureText(text).width + 2 * TEXT_PAD
  }

  private onPostRender(): void {
    if (!this.active) return
    const flight = this.scene.camera._currentFlight
    if (flight !== this.flight) {
      this.flight = flight
      if (flight) this.plan()
    }
    if (this.sorted.length === 0) return
    // Without another frame, a new name would stay invisible until the next one.
    if (performance.now() < this.imagesUntil) {
      if ((this.collection as unknown as { ready: boolean }).ready) this.imagesUntil = 0
      this.scene.requestRender()
    }
    const scale = textImageScale(pixelRatioOf(this.scene))
    if (scale !== this.imageScale) {
      this.imageScale = scale
      this.renewImages()
    }
    const camera = this.scene.camera
    this.moving =
      !Cartesian3.equalsEpsilon(camera.positionWC, this.framePos, 0, 0.05) ||
      !Cartesian3.equalsEpsilon(camera.directionWC, this.frameDir, 1e-6)
    Cartesian3.clone(camera.positionWC, this.framePos)
    Cartesian3.clone(camera.directionWC, this.frameDir)
    this.lastFrameAt = performance.now()
    const moved =
      !Cartesian3.equalsEpsilon(camera.positionWC, this.lastPos, 0, 0.05) ||
      !Cartesian3.equalsEpsilon(camera.directionWC, this.lastDir, 1e-6)
    if (!moved && !this.dirty) return
    this.requestUpdate()
  }

  /**
   * Runs update() now, or once UPDATE_MS have passed since the last one. Work left over (ray
   * casts waiting for the camera to rest or for budget) continues on a timer, without
   * rendering frames just for it; the scene renders only when a label's visibility changes.
   */
  private requestUpdate(): void {
    if (!this.active) return
    const wait = UPDATE_MS - (performance.now() - this.lastUpdate)
    if (wait > 0) {
      if (this.trailingTimer === null) {
        this.trailingTimer = window.setTimeout(() => {
          this.trailingTimer = null
          this.runUpdate()
        }, wait)
      }
      return
    }
    this.runUpdate()
  }

  private runUpdate(): void {
    if (!this.active || this.sorted.length === 0) return
    const camera = this.scene.camera
    this.lastUpdate = performance.now()
    this.dirty = false
    Cartesian3.clone(camera.positionWC, this.lastPos)
    Cartesian3.clone(camera.directionWC, this.lastDir)
    const { changed, pending } = this.update()
    if (changed) this.scene.requestRender()
    if (pending) {
      this.dirty = true
      this.requestUpdate()
    }
  }

  /** Picks which labels show. */
  private update(): { changed: boolean; pending: boolean } {
    const scene = this.scene
    const camera = scene.camera
    const width = scene.canvas.clientWidth
    const height = scene.canvas.clientHeight
    const shown = new Set<Entry>()
    // Best first: a label only has to keep clear of the ones already placed.
    const placed: ScreenBox[] = [...this.avoid()]
    let pending = false
    // A moving camera renders every frame; no frame for a while means it has come to rest.
    const moving = this.moving && performance.now() - this.lastFrameAt < REST_AFTER_MS
    const deadline = moving ? 0 : performance.now() + RAY_BUDGET_MS
    const canCast = () => performance.now() < deadline
    const high = camera.positionCartographic.height > UNCLAMPED_OK_M
    for (const entry of this.sorted) {
      if (shown.size >= MAX_VISIBLE) break
      // Until the label stands on the surface its position is on the ellipsoid, which can be
      // deep under the terrain. From high up the difference doesn't matter, and far-away
      // surface may never load in detail.
      if (!entry.anchor && !high) {
        if (!entry.anchorStale || !this.roughlyInView(entry)) continue
        if (!canCast()) {
          pending = true
          continue
        }
        this.clamp(entry)
        if (!entry.anchor) continue
      }
      let box = this.place(entry, placed, width, height)
      if (!box) continue
      // It has room: only now is it worth the ray casts below.
      if (!high && entry.anchorStale) {
        if (canCast()) {
          this.clamp(entry)
          box = this.place(entry, placed, width, height)
          if (!box) continue
        } else pending = true
      }
      const position = entry.anchor ?? entry.base
      const toLabel = Cartesian3.subtract(position, camera.positionWC, scratchToLabel)
      const distance = Cartesian3.magnitude(toLabel)
      // Line of sight, re-checked once the camera has moved a little relative to the distance.
      const stale =
        entry.occluded === null || Cartesian3.distance(entry.seenFrom, camera.positionWC) > Math.max(5, distance * 0.02)
      if (stale) {
        if (canCast()) {
          entry.occluded = this.isOccluded(position, toLabel, distance)
          Cartesian3.clone(camera.positionWC, entry.seenFrom)
        } else {
          pending = true
        }
      }
      if (entry.occluded !== false) continue
      shown.add(entry)
      placed.push(box)
    }
    // An anchor from a coarser surface can be far enough off to put its label outside the view,
    // where the loop above never corrects it: use the time left on those.
    if (!high) {
      for (const entry of this.sorted) {
        if (!entry.anchor || !entry.anchorStale || shown.has(entry) || !this.baseInView(entry, width, height)) continue
        pending = true
        if (!canCast()) break
        this.clamp(entry)
      }
    }
    let changed = false
    for (const entry of this.sorted) {
      const show = shown.has(entry)
      if (show) entry.label ??= this.createLabel(entry)
      if (entry.label && entry.label.show !== show) {
        entry.label.show = show
        changed = true
      }
    }
    return { changed, pending }
  }

  /** The label's box on screen, or null when it is out of range or view or has no room. */
  private place(entry: Entry, placed: readonly ScreenBox[], width: number, height: number): ScreenBox | null {
    const camera = this.scene.camera
    const position = entry.anchor ?? entry.base
    const toLabel = Cartesian3.subtract(position, camera.positionWC, scratchToLabel)
    const distance = Cartesian3.magnitude(toLabel)
    if (distance > entry.range || distance < entry.minRange * 0.9) return null
    if (Cartesian3.dot(toLabel, camera.directionWC) <= 0) return null
    const screen = SceneTransforms.worldToWindowCoordinates(this.scene, position, scratchScreen)
    if (!screen) return null
    const box = { x: screen.x - entry.width / 2, y: screen.y - LIFT - entry.height, width: entry.width, height: entry.height }
    // Whole label on screen: one cut off at the edge only adds clutter.
    if (box.x < 0 || box.x + box.width > width || box.y < 0 || screen.y > height) return null
    return placed.some((b) => overlaps(box, b, PADDING)) ? null : box
  }

  /** In range and in front of the camera, judged from the sea-level position (cheap). */
  private roughlyInView(entry: Entry): boolean {
    const camera = this.scene.camera
    const toLabel = Cartesian3.subtract(entry.anchor ?? entry.base, camera.positionWC, scratchToLabel)
    const distance = Cartesian3.magnitude(toLabel)
    // Generous: the surface can stand kilometres above sea level.
    if (distance > entry.range + 9000 || distance < entry.minRange * 0.5) return false
    return Cartesian3.dot(toLabel, camera.directionWC) > -distance * 0.2
  }

  /** In range, with its sea-level position on or just around the screen (the ground stands above that). */
  private baseInView(entry: Entry, width: number, height: number): boolean {
    const camera = this.scene.camera
    const toBase = Cartesian3.subtract(entry.base, camera.positionWC, scratchToLabel)
    if (Cartesian3.magnitude(toBase) > entry.range + 9000 || Cartesian3.dot(toBase, camera.directionWC) <= 0) return false
    const screen = SceneTransforms.worldToWindowCoordinates(this.scene, entry.base, scratchScreen)
    return !!screen && screen.x > -width / 2 && screen.x < width * 1.5 && screen.y > 0 && screen.y < height * 2
  }

  /** Stands the label on the loaded surface below its place (tries again after the next refresh). */
  private clamp(entry: Entry): void {
    entry.anchorStale = false
    const { longitude, latitude } = entry.place
    const top = Cartesian3.fromDegrees(longitude, latitude, CLAMP_FROM_M, this.scene.ellipsoid, scratchTop)
    Cartesian3.clone(top, scratchRay.origin)
    Cartesian3.negate(this.scene.ellipsoid.geodeticSurfaceNormal(top, scratchRay.direction), scratchRay.direction)
    const hit = raycastSurface(this.scene, scratchRay)
    // Names often arrive before the ground does: the coarsest 3D tiles cut kilometres deep.
    if (!hit || (this.scene.ellipsoid.cartesianToCartographic(hit)?.height ?? 0) < MIN_SURFACE_M) return
    entry.anchor = Cartesian3.clone(hit, entry.anchor ?? new Cartesian3())
    if (entry.label) entry.label.position = entry.anchor
    // A new anchor means a new line of sight.
    Cartesian3.clone(FAR, entry.seenFrom)
  }

  /** Whether terrain or buildings sit between the camera and the label's anchor. */
  private isOccluded(position: Cartesian3, toLabel: Cartesian3, distance: number): boolean {
    Cartesian3.clone(this.scene.camera.positionWC, scratchRay.origin)
    Cartesian3.divideByScalar(toLabel, distance, scratchRay.direction)
    const hit = raycastSurface(this.scene, scratchRay)
    if (!hit) return false
    // The anchor sits on the surface itself: only hits clearly in front of it count.
    return Cartesian3.distance(hit, scratchRay.origin) < distance - Math.max(40, distance * 0.03)
  }

  destroy(): void {
    this.generation++
    if (this.settleTimer !== null) window.clearTimeout(this.settleTimer)
    if (this.trailingTimer !== null) window.clearTimeout(this.trailingTimer)
    if (this.limitTimer !== null) window.clearTimeout(this.limitTimer)
    this.removePostRender()
    this.scene.primitives.remove(this.collection)
  }
}
