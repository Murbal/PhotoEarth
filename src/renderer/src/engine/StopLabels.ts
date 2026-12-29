import {
  Cartesian2,
  Cartesian3,
  Color,
  HorizontalOrigin,
  LabelCollection,
  LabelStyle,
  PointPrimitiveCollection,
  Ray,
  SceneTransforms,
  VerticalOrigin,
  type Label,
  type PointPrimitive,
  type Scene
} from 'cesium'
import { reachColor } from '../lib/homeRange/raster'
import type { ReachStop } from '../lib/homeRange/stops'
import { minutesLabel } from '../lib/time'
import type { ScreenBox } from '../lib/placeLabels'
import { appState } from '../store/appStore'
import { raycastSurface } from './util'

const MAX_LABELS = 60
/** Stops without room for their name still get a dot this close to the camera, meters. */
const DOT_RANGE = 6_000
/** Look again at most this often while the view moves. */
const UPDATE_MS = 90
/** Ray-cast time per update, spent only while the camera rests. */
const RAY_BUDGET_MS = 6
/** No frame rendered for this long: the camera is at rest. */
const REST_AFTER_MS = 100
const CLAMP_FROM_M = 10_000
/** Above this camera height a stop may stand at an estimated height. */
const UNCLAMPED_OK_M = 20_000
/** Air around a name, CSS pixels. */
const PADDING = 6
/** Bottom of a name above its stop. */
const LIFT = 8
/** Letters are drawn into Cesium's atlas in the background: frames are asked for this long. */
const GLYPHS_MS = 3_000
const FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif'

interface Entry {
  stop: ReachStop
  text: string
  font: string
  width: number
  height: number
  color: Color
  /** Created when first shown: most of the thousands of stops never are. */
  label: Label | null
  dot: PointPrimitive | null
  /** On the loaded surface, once found. */
  anchor: Cartesian3 | null
  anchorStale: boolean
  /** Whether terrain or buildings hid it from `seenFrom`. */
  occluded: boolean | null
  seenFrom: Cartesian3
}

const scratchPosition = new Cartesian3()
const scratchToStop = new Cartesian3()
const scratchScreen = new Cartesian2()
const scratchRay = new Ray()
const FAR = new Cartesian3(1e12, 0, 0)

const overlaps = (a: ScreenBox, b: ScreenBox): boolean =>
  a.x < b.x + b.width + PADDING && b.x < a.x + a.width + PADDING && a.y < b.y + b.height + PADDING && b.y < a.y + a.height + PADDING

/**
 * Names and travel times of the stops in range. Like the place names they stand upright on the
 * surface and hide behind ridges; where they would overlap, the stop with more service wins, so
 * zooming in brings up the smaller ones. Rays are cast only for stops that have room to show.
 */
export class StopLabels {
  /** Where names are drawn now (CSS pixels), for other labels to keep clear of. */
  boxes: ScreenBox[] = []
  /** The home pin, whose place on screen stays free. */
  home: Cartesian3 | null = null

  private readonly labels: LabelCollection
  private readonly dots: PointPrimitiveCollection
  private entries: Entry[] = []
  private timer: number | null = null
  private lastUpdate = 0
  private lastFrameAt = 0
  private moving = false
  private dirty = false
  private glyphsUntil = 0
  private readonly framePos = new Cartesian3()
  private readonly frameDir = new Cartesian3()
  private readonly measure = document.createElement('canvas').getContext('2d')
  private readonly removePostRender: () => void

  constructor(
    private readonly scene: Scene,
    private readonly onChange: () => void
  ) {
    this.dots = scene.primitives.add(new PointPrimitiveCollection()) as PointPrimitiveCollection
    this.labels = scene.primitives.add(new LabelCollection({ scene })) as LabelCollection
    this.removePostRender = scene.postRender.addEventListener(() => this.onPostRender())
  }

  /** Stops in order of importance; an empty list clears them. */
  set(stops: ReachStop[], maxMinutes: number): void {
    const key = (s: ReachStop) => `${s.name}|${s.longitude}|${s.latitude}`
    const previous = new Map(this.entries.map((e) => [key(e.stop), e]))
    this.entries = stops.map((stop) => {
      const minutes = Math.max(stop.out ?? 0, stop.back ?? 0)
      const text = `${stop.name} · ${minutesLabel(minutes)}`
      const size = stop.rail ? 13 : 12
      const font = `${stop.rail ? 700 : 500} ${size}px ${FAMILY}`
      const [r, g, b] = reachColor(minutes / maxMinutes)
      const color = Color.fromBytes(r, g, b)
      const old = previous.get(key(stop))
      previous.delete(key(stop))
      const entry: Entry = old ?? {
        stop, text, font, color, width: 0, height: size + 6,
        label: null, dot: null, anchor: null, anchorStale: true, occluded: null, seenFrom: new Cartesian3()
      }
      if (!old || old.text !== text || old.font !== font) entry.width = this.textWidth(text, font)
      Object.assign(entry, { stop, text, font, color, height: size + 6 })
      if (entry.label) {
        entry.label.text = text
        entry.label.font = font
        this.glyphsUntil = performance.now() + GLYPHS_MS
      }
      if (entry.dot) entry.dot.color = color
      return entry
    })
    for (const { label, dot } of previous.values()) {
      if (label) this.labels.remove(label)
      if (dot) this.dots.remove(dot)
    }
    if (stops.length === 0) this.setBoxes([])
    this.poke()
    this.scene.requestRender()
  }

  /** Finer tiles have loaded: stand the stops on them, and check what hides them, again. */
  refresh(): void {
    for (const entry of this.entries) {
      entry.anchorStale = true
      Cartesian3.clone(FAR, entry.seenFrom)
    }
    this.poke()
  }

  destroy(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.entries = []
    this.removePostRender()
    this.scene.primitives.remove(this.labels)
    this.scene.primitives.remove(this.dots)
  }

  private textWidth(text: string, font: string): number {
    if (!this.measure) return text.length * 7
    this.measure.font = font
    return this.measure.measureText(text).width + 6
  }

  private setBoxes(boxes: ScreenBox[]): void {
    if (boxes.length === 0 && this.boxes.length === 0) return
    this.boxes = boxes
    this.onChange()
  }

  private poke(): void {
    this.dirty = true
    this.requestUpdate()
  }

  private onPostRender(): void {
    if (this.entries.length === 0) return
    // Without another frame, a new name would keep gaps where its letters weren't ready yet.
    if (performance.now() < this.glyphsUntil && !(this.labels as unknown as { ready: boolean }).ready) this.scene.requestRender()
    const { positionWC, directionWC } = this.scene.camera
    this.moving = !Cartesian3.equalsEpsilon(positionWC, this.framePos, 0, 0.05) || !Cartesian3.equalsEpsilon(directionWC, this.frameDir, 1e-6)
    Cartesian3.clone(positionWC, this.framePos)
    Cartesian3.clone(directionWC, this.frameDir)
    this.lastFrameAt = performance.now()
    if (this.moving) this.dirty = true
    if (this.dirty) this.requestUpdate()
  }

  private requestUpdate(): void {
    if (this.timer !== null || this.entries.length === 0) return
    const wait = Math.max(0, UPDATE_MS - (performance.now() - this.lastUpdate))
    this.timer = window.setTimeout(() => {
      this.timer = null
      this.lastUpdate = performance.now()
      this.dirty = false
      // Work left over goes on without rendering frames just for it.
      if (this.update()) this.poke()
    }, wait)
  }

  /** Picks which stops show; true when some couldn't be checked yet. */
  private update(): boolean {
    const { scene } = this
    const { camera } = scene
    const [width, height] = [scene.canvas.clientWidth, scene.canvas.clientHeight]
    const moving = this.moving && performance.now() - this.lastFrameAt < REST_AFTER_MS
    const deadline = moving ? 0 : performance.now() + RAY_BUDGET_MS
    const canCast = () => performance.now() < deadline
    const high = camera.positionCartographic.height > UNCLAMPED_OK_M
    const info = appState().camera
    const ground = info?.heightAgl != null ? info.height - info.heightAgl : 0
    let pending = false
    let changed = false
    const boxes: ScreenBox[] = []
    const taken: ScreenBox[] = []
    const home = this.home && this.project(this.home)
    if (home) taken.push({ x: home.x - 24, y: home.y - 60, width: 48, height: 60 })

    for (const entry of this.entries) {
      let named = false
      let dotted = false
      const check = (): void => {
        let position = entry.anchor ?? this.estimate(entry, ground)
        let at = this.project(position)
        if (!at) return
        // The estimated height can be off: look a little past the edges until it's known.
        const margin = entry.anchor ? 0 : Math.max(width, height) * 0.25
        if (at.x < -margin || at.y < -margin || at.x > width + margin || at.y > height + margin) return
        const near = Cartesian3.distance(position, camera.positionWC) < DOT_RANGE
        const hasRoom = (p: Cartesian2, slack: number) => {
          const box = this.box(entry, p)
          return (
            boxes.length < MAX_LABELS &&
            box.x >= -slack && box.y >= -slack && box.x + box.width <= width + slack && p.y <= height + slack &&
            !taken.some((b) => overlaps(box, b))
          )
        }
        if (!near && !hasRoom(at, margin)) return
        if (entry.anchorStale) {
          if (canCast()) this.clamp(entry)
          else pending = true
        }
        if (entry.anchor) position = entry.anchor
        else if (high) position = this.estimate(entry, ground)
        else return
        const distance = Cartesian3.distance(position, camera.positionWC)
        if (entry.occluded === null || Cartesian3.distance(entry.seenFrom, camera.positionWC) > Math.max(5, distance * 0.02)) {
          if (canCast()) {
            entry.occluded = this.isOccluded(position, distance)
            Cartesian3.clone(camera.positionWC, entry.seenFrom)
          } else pending = true
        }
        if (entry.occluded !== false) return
        at = this.project(position)
        if (!at) return
        named = hasRoom(at, 0)
        dotted = named || near
        if (!named) return
        const box = this.box(entry, at)
        boxes.push(box)
        taken.push(box)
      }
      check()
      if (this.show(entry, named, dotted, entry.anchor ?? this.estimate(entry, ground))) changed = true
    }
    this.setBoxes(boxes)
    if (changed) scene.requestRender()
    return pending
  }

  /** Shows or hides an entry; whether anything changed. */
  private show(entry: Entry, named: boolean, dotted: boolean, position: Cartesian3): boolean {
    let changed = false
    if (named && !entry.label) {
      this.glyphsUntil = performance.now() + GLYPHS_MS
      entry.label = this.labels.add({
        position,
        text: entry.text,
        font: entry.font,
        fillColor: Color.WHITE,
        outlineColor: Color.BLACK.withAlpha(0.85),
        outlineWidth: 4,
        style: LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: HorizontalOrigin.CENTER,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -LIFT),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        show: false
      })
    }
    if (dotted && !entry.dot) {
      entry.dot = this.dots.add({
        position,
        color: entry.color,
        outlineColor: Color.BLACK.withAlpha(0.8),
        outlineWidth: 1.5,
        pixelSize: entry.stop.rail ? 9 : 6,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        show: false
      })
    }
    for (const [item, on] of [[entry.label, named], [entry.dot, dotted]] as const) {
      if (!item) continue
      if (on && !Cartesian3.equals(item.position, position)) {
        item.position = position
        changed = true
      }
      if (item.show !== on) {
        item.show = on
        changed = true
      }
    }
    return changed
  }

  private box(entry: Entry, at: Cartesian2): ScreenBox {
    return { x: at.x - entry.width / 2, y: at.y - LIFT - entry.height, width: entry.width, height: entry.height }
  }

  /** On screen (CSS pixels); null behind the camera. The result is overwritten by the next call. */
  private project(position: Cartesian3): Cartesian2 | null {
    const { camera } = this.scene
    if (Cartesian3.dot(Cartesian3.subtract(position, camera.positionWC, scratchToStop), camera.directionWC) <= 0) return null
    return SceneTransforms.worldToWindowCoordinates(this.scene, position, scratchScreen) ?? null
  }

  private estimate({ stop }: Entry, ground: number): Cartesian3 {
    return Cartesian3.fromDegrees(stop.longitude, stop.latitude, ground, this.scene.ellipsoid, scratchPosition)
  }

  /** Stands a stop on the loaded surface (tries again after the next refresh). */
  private clamp(entry: Entry): void {
    entry.anchorStale = false
    const { ellipsoid } = this.scene
    Cartesian3.fromDegrees(entry.stop.longitude, entry.stop.latitude, CLAMP_FROM_M, ellipsoid, scratchRay.origin)
    Cartesian3.negate(ellipsoid.geodeticSurfaceNormal(scratchRay.origin, scratchRay.direction), scratchRay.direction)
    const hit = raycastSurface(this.scene, scratchRay)
    if (!hit) return
    entry.anchor = Cartesian3.clone(hit)
    Cartesian3.clone(FAR, entry.seenFrom)
  }

  private isOccluded(position: Cartesian3, distance: number): boolean {
    Cartesian3.clone(this.scene.camera.positionWC, scratchRay.origin)
    Cartesian3.normalize(Cartesian3.subtract(position, scratchRay.origin, scratchRay.direction), scratchRay.direction)
    const hit = raycastSurface(this.scene, scratchRay)
    // The stop is on the surface itself: only hits clearly in front of it count.
    return !!hit && Cartesian3.distance(hit, scratchRay.origin) < distance - Math.max(40, distance * 0.03)
  }
}
