import {
  ArcType,
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClassificationType,
  Color,
  DistanceDisplayCondition,
  LabelStyle,
  SceneTransforms,
  VerticalOrigin,
  type CesiumWidget,
  type Entity,
  type TerrainProvider
} from 'cesium'
import { moonPosition } from '../lib/moon'
import { STAND_LEVEL_CELLS, STAND_LEVEL_HALF, standPicks, standRuns, standSpotsAt, type StandOptions, type StandSpot } from '../lib/standFinder'
import { sunPosition } from '../lib/sun'
import type { ShadowLevel } from '../lib/terrainShadow'
import { addDays, formatClock, localMinutesOf, zonedToUtc } from '../lib/time'
import { lookupTimeZone } from '../lib/timezone'
import { appState, useAppStore } from '../store/appStore'
import { HeightField, LocalFrame, yieldToMain } from './shadows/HeightField'
import { toDeg } from './util'

const STEP_MS = 60_000
const PICK_MS = 5 * STEP_MS
/** Minutes of the day solved between yields to the UI. */
const SLICE = 20
/** A changed date (played or dragged) settles this long before the search starts. */
const DEBOUNCE_MS = 200
const HIT_PX = 10
/** Time labels show while the camera is within this many times a spot's distance; farther out they overlap. */
const LABEL_RANGE = 6

const COLORS = { sun: Color.fromCssColorString('#ffc94d'), moon: Color.fromCssColorString('#b8c8ff') }

/**
 * "Where to stand" in Shot alignment: with a subject pinned and a date set, draws the spots on the
 * ground from which the sun or moon is right behind it, minute by minute. Works on Cesium World
 * Terrain only: Google's tiles may not be measured this way.
 */
export class StandFinder {
  private levels: Array<ShadowLevel | null> = []
  private frame: LocalFrame | null = null
  private levelsKey = ''
  private request = 0
  private timer: number | null = null
  private entities: Entity[] = []
  private readonly unsubscribe: Array<() => void>

  constructor(
    private readonly widget: CesiumWidget,
    private readonly getProvider: () => TerrainProvider | null
  ) {
    this.unsubscribe = [
      useAppStore.subscribe(
        (s) => {
          const { open, stand, subject, eyeHeight } = s.alignment
          if (!open || !stand.on || !subject) return ''
          return JSON.stringify([stand.body, stand.minDistance, subject.longitude, subject.latitude, subject.groundHeight, eyeHeight, s.sim.date, s.terrainReady])
        },
        (key) => this.schedule(key)
      ),
      useAppStore.subscribe(
        (s) => s.alignment.stand.spots,
        (spots) => {
          if (spots.length === 0) this.removeEntities()
        }
      )
    ]
  }

  destroy(): void {
    this.request++
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.unsubscribe.forEach((u) => u())
    this.removeEntities()
  }

  /** The spot whose dot is drawn at a canvas position, if any. */
  hitTest(x: number, y: number): StandSpot | null {
    let best: StandSpot | null = null
    let bestD = HIT_PX
    for (const spot of appState().alignment.stand.spots) {
      const p = SceneTransforms.worldToWindowCoordinates(this.widget.scene, position(spot), new Cartesian2())
      const d = p ? Math.hypot(p.x - x, p.y - y) : Infinity
      if (d < bestD) {
        best = spot
        bestD = d
      }
    }
    return best
  }

  private schedule(key: string): void {
    this.request++
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
    if (!key) {
      this.removeEntities()
      const { stand } = appState().alignment
      if (stand.spots.length || stand.status !== 'idle') appState().patchStand({ status: 'idle', spots: [] })
      return
    }
    // The old spots belong to another date or subject: clicking one would bring those back.
    appState().patchStand({ status: 'loading', spots: [] })
    this.timer = window.setTimeout(() => {
      this.timer = null
      void this.search()
    }, DEBOUNCE_MS)
  }

  private async search(): Promise<void> {
    const id = ++this.request
    const cancelled = () => id !== this.request
    const { alignment, sim } = appState()
    const { subject, eyeHeight, stand } = alignment
    if (!subject) return
    const fail = (error: string) => appState().patchStand({ status: 'error', error, spots: [] })
    const provider = this.getProvider()
    if (!provider) return fail('This uses Cesium World Terrain: add a Cesium ion access token in Settings.')

    const key = `${subject.longitude},${subject.latitude}`
    if (key !== this.levelsKey || !this.frame) {
      const c = Cartographic.fromDegrees(subject.longitude, subject.latitude)
      const frame = new LocalFrame(c.longitude, c.latitude)
      const levels: Array<ShadowLevel | null> = STAND_LEVEL_HALF.map(() => null)
      const field = HeightField.for(provider)
      for (let k = levels.length - 1; k >= 0; k--) {
        levels[k] = await field.loadLevel(frame, 0, 0, STAND_LEVEL_HALF[k], STAND_LEVEL_CELLS[k], levels[k + 1] ?? null, cancelled).catch(() => null)
        if (cancelled()) return
      }
      if (!levels[0] || !levels[1] || !levels[2]) return fail('Could not load the terrain around the subject. Check your connection and try again.')
      this.frame = frame
      this.levels = levels
      this.levelsKey = key
    }
    const frame = this.frame
    const opts: StandOptions = {
      levels: this.levels,
      radius: frame.radius,
      subject: { longitude: subject.longitude, latitude: subject.latitude, height: subject.groundHeight },
      eyeHeight,
      minDistance: stand.minDistance,
      toGeo: (x, y) => {
        const c = frame.toCartographic(x, y)
        return { longitude: toDeg(c.longitude), latitude: toDeg(c.latitude) }
      },
      position: stand.body === 'sun' ? sunPosition : moonPosition
    }
    const timeZone = lookupTimeZone(subject.latitude, subject.longitude)
    const end = zonedToUtc(addDays(sim.date, 1), 0, timeZone)
    const steps: StandSpot[][] = []
    for (let t = zonedToUtc(sim.date, 0, timeZone), i = 1; t < end; t += STEP_MS, i++) {
      steps.push(standSpotsAt(t, opts))
      if (i % SLICE === 0) {
        await yieldToMain()
        if (cancelled()) return
      }
    }
    const runs = standRuns(steps, STEP_MS)
    const spots = standPicks(runs, PICK_MS)
    appState().patchStand({ status: 'ready', error: null, spots, timeZone })
    this.draw(runs, spots, COLORS[stand.body], timeZone)
  }

  private draw(runs: StandSpot[][], spots: StandSpot[], color: Color, timeZone: string): void {
    this.removeEntities()
    const { entities } = this.widget
    for (const run of runs) {
      if (run.length < 2) continue
      this.entities.push(
        entities.add({
          polyline: {
            positions: run.map(position),
            width: 4,
            material: color.withAlpha(0.8),
            clampToGround: true,
            arcType: ArcType.GEODESIC,
            classificationType: ClassificationType.BOTH
          }
        })
      )
    }
    for (const spot of spots) {
      this.entities.push(
        entities.add({
          position: position(spot),
          point: { pixelSize: 9, color, outlineColor: Color.BLACK.withAlpha(0.7), outlineWidth: 1.5, disableDepthTestDistance: Number.POSITIVE_INFINITY },
          label: {
            text: formatClock(localMinutesOf(spot.utc, timeZone)),
            font: '600 11px "Segoe UI", system-ui, sans-serif',
            style: LabelStyle.FILL_AND_OUTLINE,
            fillColor: Color.WHITE,
            outlineColor: Color.BLACK.withAlpha(0.85),
            outlineWidth: 3,
            verticalOrigin: VerticalOrigin.BOTTOM,
            pixelOffset: new Cartesian2(0, -9),
            distanceDisplayCondition: new DistanceDisplayCondition(0, spot.distance * LABEL_RANGE),
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
      )
    }
    this.widget.scene.requestRender()
  }

  private removeEntities(): void {
    if (this.entities.length === 0) return
    for (const e of this.entities) this.widget.entities.remove(e)
    this.entities = []
    this.widget.scene.requestRender()
  }
}

const position = (s: StandSpot): Cartesian3 => Cartesian3.fromDegrees(s.longitude, s.latitude, s.ground)
