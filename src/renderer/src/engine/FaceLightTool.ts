import { Cartesian2, Cartesian3, Cartographic, Color, type CesiumWidget, type Entity, type TerrainProvider } from 'cesium'
import {
  aspectOf,
  emptyFaceGrid,
  FACE_LEVEL_CELLS,
  FACE_LEVEL_HALF,
  FACE_SKYLINE_BINS,
  fillFaceDay,
  meanNormal,
  outlineNormal,
  prefersOutline,
  slopeOf,
  terrainNormal,
  type FacePoint
} from '../lib/faceLight'
import { horizonProfile, receiverHeight } from '../lib/horizon'
import { sunPosition } from '../lib/sun'
import { heightAt, type ShadowLevel } from '../lib/terrainShadow'
import { parseDate } from '../lib/time'
import { lookupTimeZone } from '../lib/timezone'
import { formatDistance } from '../lib/units'
import { VIEWSHED_AREA_MAX_REACH } from '../lib/viewshed'
import { appState, useAppStore } from '../store/appStore'
import { HeightField, LocalFrame, yieldToMain } from './shadows/HeightField'
import { toDeg } from './util'
import { AreaDrawing, cornersIn, layOutArea, outlineEntity } from './viewshed/AreaDrawing'

const COLOR = Color.fromCssColorString('#ffc94d')
/** Days of the year grid filled between yields to the UI. */
const DAYS_PER_SLICE = 6

/**
 * Face light: when direct sun reaches an outlined mountain face or wall through the year, and at
 * what angle. Skylines and slopes come from Cesium World Terrain; for a wall the terrain doesn't
 * have, the slope comes from the outline itself.
 */
export class FaceLightTool {
  private readonly drawing: AreaDrawing
  private corners: Cartesian3[] | null = null
  private frame: LocalFrame | null = null
  private points: FacePoint[] = []
  private entities: Entity[] = []
  private request = 0
  private readonly unsubscribe: Array<() => void>

  constructor(
    private readonly widget: CesiumWidget,
    private readonly getProvider: () => TerrainProvider | null,
    private readonly onPickStart: () => void
  ) {
    this.drawing = new AreaDrawing(widget, COLOR)
    this.unsubscribe = [
      // The grid is for one calendar year.
      useAppStore.subscribe(
        (s) => parseDate(s.sim.date).year,
        () => {
          if (this.points.length) void this.computeYear(++this.request)
        }
      ),
      useAppStore.subscribe(
        (s) => s.terrainReady,
        (ready) => {
          if (ready && this.corners && appState().faceLight.status === 'error') void this.open(this.corners)
        }
      )
    ]
  }

  get isOpen(): boolean {
    return appState().faceLight.open
  }

  get picking(): boolean {
    return appState().faceLight.picking
  }

  destroy(): void {
    this.request++
    this.unsubscribe.forEach((u) => u())
    this.removeEntities()
    this.drawing.clear()
  }

  /** Opens the panel; with no face yet, drawing one starts right away. */
  start(): void {
    appState().patchFaceLight({ open: true })
    appState().set({ sheetFront: 'faceLight' })
    if (!this.corners) this.setPicking(true)
  }

  setPicking(picking: boolean): void {
    if (picking === this.picking) return
    if (picking) {
      this.onPickStart()
      this.drawing.start()
    } else this.drawing.clear()
    appState().patchFaceLight({ picking, corners: 0 })
  }

  addCorner(position: Cartesian3, window: Cartesian2): boolean {
    const result = this.drawing.add(position, window)
    appState().patchFaceLight({ corners: this.drawing.count })
    return result === 'closed'
  }

  undoCorner(): void {
    this.drawing.undo()
    appState().patchFaceLight({ corners: this.drawing.count })
  }

  moveCorner(position: Cartesian3 | undefined): void {
    this.drawing.setRubber(position)
  }

  async finishArea(): Promise<void> {
    if (!this.picking) return
    const corners = this.drawing.positions()
    const { showToast, settings } = appState()
    if (corners.length < 3) return showToast('Add at least three corners around the face.')
    const { frame, samples } = layOutArea(corners)
    if (samples.length === 0) return showToast('These corners are in a line. Add one to the side.')
    if (Math.max(...cornersIn(frame, corners).map((p) => Math.hypot(p.x, p.y))) > VIEWSHED_AREA_MAX_REACH) {
      return showToast(`That face is too large: keep it within ${formatDistance(2 * VIEWSHED_AREA_MAX_REACH, settings.units)} across. Undo a corner or start again.`)
    }
    await this.open(corners)
  }

  async open(corners: Cartesian3[]): Promise<void> {
    const { frame, samples } = layOutArea(corners)
    if (samples.length === 0) return
    const id = ++this.request
    const cancelled = () => id !== this.request
    this.setPicking(false)
    this.corners = corners
    this.frame = frame
    this.points = []
    this.removeEntities()
    this.entities.push(this.widget.entities.add(outlineEntity([...corners, corners[0]], COLOR)))
    this.widget.scene.requestRender()
    appState().patchFaceLight({ open: true, status: 'loading', progress: 0, error: null, face: null, grid: null, viewBearing: null })
    appState().set({ sheetFront: 'faceLight' })

    const outline = outlineNormal(cornersIn(frame, corners), this.viewer(frame))
    const provider = this.getProvider()
    const fail = (error: string) => appState().patchFaceLight({ status: 'error', error })
    if (!provider) return fail('Face light uses Cesium World Terrain: add a Cesium ion access token in Settings.')
    const field = HeightField.for(provider)
    const levels: Array<ShadowLevel | null> = FACE_LEVEL_HALF.map(() => null)
    for (let k = levels.length - 1; k >= 0; k--) {
      levels[k] = await field.loadLevel(frame, 0, 0, FACE_LEVEL_HALF[k], FACE_LEVEL_CELLS[k], levels[k + 1] ?? null, cancelled).catch(() => null)
      if (cancelled()) return
    }
    const loaded = levels.filter((l): l is ShadowLevel => l !== null)
    if (!levels[0] || !levels[1]) return fail('Could not load the terrain around the face. Check your connection and try again.')

    const terrain = samples.map((p) => terrainNormal(levels, p.x, p.y))
    const wall = prefersOutline(outline, meanNormal(terrain))
    const horizon = {
      radius: frame.radius,
      farHeight: loaded[loaded.length - 1].minHeight,
      maxHeight: Math.max(...loaded.map((l) => l.maxHeight))
    }
    const points: FacePoint[] = []
    for (const [i, p] of samples.entries()) {
      const ground = heightAt(levels, p.x, p.y)
      if (!ground) continue
      const height = receiverHeight(wall ? Math.max(ground.height, p.height) : ground.height, ground.cell)
      points.push({ normal: wall ? outline! : terrain[i], skyline: horizonProfile(levels, p.x, p.y, height, horizon, FACE_SKYLINE_BINS) })
      appState().patchFaceLight({ progress: (0.8 * (i + 1)) / samples.length })
      await yieldToMain()
      if (cancelled()) return
    }
    if (points.length === 0) return fail('There is no terrain data for this face.')
    this.points = points
    const mean = meanNormal(points.map((p) => p.normal))
    const latitude = toDeg(frame.latitude)
    const longitude = toDeg(frame.longitude)
    appState().patchFaceLight({
      face: { latitude, longitude, slope: slopeOf(mean), aspect: aspectOf(mean), fromOutline: wall }
    })
    await this.computeYear(id)
  }

  private async computeYear(id: number): Promise<void> {
    const { face } = appState().faceLight
    if (!face) return
    const grid = emptyFaceGrid(parseDate(appState().sim.date).year, lookupTimeZone(face.latitude, face.longitude))
    for (let d = 0; d < grid.days; d++) {
      fillFaceDay(grid, d, this.points, (utc) => sunPosition(utc, face.latitude, face.longitude))
      if (d % DAYS_PER_SLICE === 0) {
        await yieldToMain()
        if (id !== this.request) return
      }
    }
    appState().patchFaceLight({ status: 'ready', progress: 1, grid })
  }

  /** Judges side light from where the camera is now, or from straight in front of the face. */
  setViewer(fromCamera: boolean): void {
    if (!this.frame) return
    const v = this.viewer(this.frame)
    appState().patchFaceLight({ viewBearing: fromCamera ? ((Math.atan2(v.x, v.y) * 180) / Math.PI + 360) % 360 : null })
  }

  private viewer(frame: LocalFrame) {
    return cornersIn(frame, [this.widget.scene.camera.positionWC])[0]
  }

  close(): void {
    this.request++
    this.setPicking(false)
    this.corners = null
    this.frame = null
    this.points = []
    this.removeEntities()
    appState().resetFaceLight()
    this.widget.scene.requestRender()
  }

  /** Middle of the face, for flying to it. */
  get center(): Cartographic | null {
    if (!this.frame || !this.corners) return null
    const heights = this.corners.map((p) => Cartographic.fromCartesian(p).height)
    return new Cartographic(this.frame.longitude, this.frame.latitude, heights.reduce((a, b) => a + b, 0) / heights.length)
  }

  private removeEntities(): void {
    for (const e of this.entities) this.widget.entities.remove(e)
    this.entities = []
  }
}
