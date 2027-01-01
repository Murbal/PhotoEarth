import { Cartesian3, Color } from 'cesium'
import { ROUTE_COLORS } from '@shared/routes'
import type { RouteLine, SavedRoute } from '@shared/types'
import { geoidUndulation, isGeoidReady } from '../../lib/geoid'
import { pathsHeight, type PlanLine } from '../../lib/paths'
import { fillGround, routeCourses, routeLevel, routeLevelAt, routePlan } from '../../lib/routes'
import { appState } from '../../store/appStore'
import { GroundLines, type LineArea, type LineLook } from './GroundLines'

/** The lines are collected again when the camera has moved this share of their reach. */
const RECENTER = 0.25

interface Area extends LineArea {
  level: number
}

const colors = ROUTE_COLORS.map((css) => {
  const { red, green, blue } = Color.fromCssColorString(css)
  return new Cartesian3(red, green, blue)
})

/**
 * The imported routes that are switched on, from any height. Where the ground hasn't been read yet,
 * off screen for example, they lie at the elevations from their files.
 */
export class RouteLayer extends GroundLines<Area> {
  private routes: readonly SavedRoute[] = []
  /** Per course, its route's color. */
  private courseColors: number[] = []
  /** Kept, as looking up the geoid is about half the work of collecting a long recording. */
  private readonly heightsAbove = new WeakMap<RouteLine, number[]>()
  protected override readonly look: LineLook = { defines: ['PATH_ROUTE'], uniforms: { u_routeColors: () => colors } }
  protected override readonly mark = (_: unknown, index: number): number => this.courseColors[index]

  setRoutes(routes: readonly SavedRoute[]): void {
    this.routes = routes.filter((r) => r.visible)
    this.refresh()
  }

  /** Collects the lines again. Those drawn stay until the new ones are ready. */
  refresh(): void {
    this.forget()
    if (this.routes.length === 0) this.dispose()
    this.scene.requestRender()
  }

  protected get visible(): boolean {
    return this.routes.length > 0 && !this.destroyed && this.scene.verticalExaggeration === 1
  }

  protected get frameReach(): number {
    // The frame is flat and the earth isn't: what is far from its middle is a little off.
    return this.area ? Math.max(30_000, this.area.reach / 4) : 30_000
  }

  protected leaveFrame(): void {
    this.forget()
  }

  protected collect(x: number, y: number): void {
    const { camera, target } = appState()
    const { area } = this
    const level = routeLevelAt(pathsHeight(camera, target) ?? 0, area?.level ?? null)
    if (area && area.level === level && Math.hypot(x - area.x, y - area.y) <= area.reach * RECENTER) return
    const frame = this.frame!
    const rad = Math.PI / 180
    const lines: PlanLine[] = []
    const colorOf: number[] = []
    for (const route of this.routes) {
      for (const line of route.lines) {
        lines.push(routePlan(line, (lon, lat) => frame.toLocal(lon * rad, lat * rad), this.heightsOf(line)))
        colorOf.push(route.color)
      }
    }
    const { reach, step: least } = routeLevel(level)
    const { courses, lineOf, step } = routeCourses(lines, x, y, reach, least)
    this.courseColors = lineOf.map((k) => colorOf[k])
    this.area = { x, y, level, reach, step, fine: level === 0 }
    this.setCourses(courses)
    if (courses.length === 0) {
      this.pending = null
      this.dispose()
    }
    this.scene.requestRender()
  }

  /** A line's elevations above the ellipsoid. */
  private heightsOf(line: RouteLine): number[] | undefined {
    const { points, elevations } = line
    const known = this.heightsAbove.get(line)
    if (known || !elevations) return known
    const heights = elevations.map((h, i) => h + geoidUndulation(points[2 * i + 1], points[2 * i]))
    if (isGeoidReady()) this.heightsAbove.set(line, heights)
    return heights
  }

  protected override complete(ground: Float64Array[], step: number): void {
    this.courses.forEach(({ heights }, k) => heights && fillGround(ground[k], heights, step))
  }
}
