import {
  CallbackProperty,
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClassificationType,
  Color,
  SceneTransforms,
  type CesiumWidget,
  type Entity
} from 'cesium'
import { viewshedAreaSamples, type ViewshedPoint } from '../../lib/viewshed'
import { LocalFrame } from '../shadows/HeightField'

/** A click this close to the first corner closes the outline, pixels. */
const CLOSE_PX = 12
/** The second click of a double-click lands this close to the first, in pixels and ms. */
const REPEAT_PX = 6
const REPEAT_MS = 500

/** Tells the second click of a double-click, which must not add a point, from a click of its own. */
export class RepeatGuard {
  private last: { x: number; y: number; time: number } | null = null

  isRepeat(window: Cartesian2): boolean {
    const now = performance.now()
    const { last } = this
    this.last = { x: window.x, y: window.y, time: now }
    return !!last && now - last.time < REPEAT_MS && Math.hypot(window.x - last.x, window.y - last.y) <= REPEAT_PX
  }

  reset(): void {
    this.last = null
  }
}

/** Outline of an area on the ground, from its corners. */
export function outlineEntity(positions: Cartesian3[] | CallbackProperty, color: Color): Entity.ConstructorOptions {
  return {
    polyline: {
      positions,
      width: 3,
      material: color,
      clampToGround: true,
      classificationType: ClassificationType.BOTH
    }
  }
}

/** Points on the map as meters east and north in a frame, with their ellipsoidal heights. */
export function cornersIn(frame: LocalFrame, corners: Cartesian3[]): ViewshedPoint[] {
  return corners.map((p) => {
    const c = Cartographic.fromCartesian(p)
    const { x, y } = frame.toLocal(c.longitude, c.latitude)
    return { x, y, height: c.height }
  })
}

/** Spreads sample points over an area and centers a frame on them. */
export function layOutArea(corners: Cartesian3[]): { frame: LocalFrame; samples: ViewshedPoint[] } {
  const first = Cartographic.fromCartesian(corners[0])
  let frame = new LocalFrame(first.longitude, first.latitude)
  let samples = viewshedAreaSamples(cornersIn(frame, corners))
  if (samples.length > 0) {
    const x = samples.reduce((sum, p) => sum + p.x, 0) / samples.length
    const y = samples.reduce((sum, p) => sum + p.y, 0) / samples.length
    const center = frame.toCartographic(x, y)
    frame = new LocalFrame(center.longitude, center.latitude)
    samples = viewshedAreaSamples(cornersIn(frame, corners))
  }
  return { frame, samples }
}

/** The outline of an area target while its corners are being clicked. */
export class AreaDrawing {
  private corners: Cartesian3[] = []
  private rubber: Cartesian3 | null = null
  private line: Entity | null = null
  private dots: Entity[] = []
  private readonly clicks = new RepeatGuard()

  constructor(
    private readonly widget: CesiumWidget,
    private readonly color: Color
  ) {}

  get count(): number {
    return this.corners.length
  }

  start(): void {
    this.clear()
    this.line = this.widget.entities.add(
      outlineEntity(
        new CallbackProperty(() => {
          const path = this.rubber ? [...this.corners, this.rubber] : this.corners
          return path.length > 2 ? [...path, path[0]] : path
        }, false),
        this.color
      )
    )
  }

  /** Adds a corner. Returns 'closed' instead when the click was on the first one. */
  add(position: Cartesian3, window: Cartesian2): 'added' | 'closed' | 'ignored' {
    if (this.clicks.isRepeat(window)) return 'ignored'
    if (this.corners.length >= 3) {
      const first = SceneTransforms.worldToWindowCoordinates(this.widget.scene, this.corners[0], new Cartesian2())
      if (first && Cartesian2.distance(first, window) <= CLOSE_PX) return 'closed'
    }
    this.corners.push(position)
    this.dots.push(
      this.widget.entities.add({
        position,
        point: { pixelSize: 8, color: Color.WHITE, outlineColor: this.color, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY }
      })
    )
    this.widget.scene.requestRender()
    return 'added'
  }

  undo(): void {
    this.corners.pop()
    this.clicks.reset()
    const dot = this.dots.pop()
    if (dot) this.widget.entities.remove(dot)
    this.widget.scene.requestRender()
  }

  /** The outline follows the cursor to the corner that a click would add. */
  setRubber(position: Cartesian3 | undefined): void {
    this.rubber = position ?? null
    if (this.corners.length > 0) this.widget.scene.requestRender()
  }

  positions(): Cartesian3[] {
    return [...this.corners]
  }

  clear(): void {
    if (this.line) this.widget.entities.remove(this.line)
    for (const d of this.dots) this.widget.entities.remove(d)
    this.line = null
    this.dots = []
    this.corners = []
    this.rubber = null
    this.clicks.reset()
    this.widget.scene.requestRender()
  }
}
