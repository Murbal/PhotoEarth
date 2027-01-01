import type { Cesium3DTileset, Scene } from 'cesium'
import { PATH_TILE_ZOOM } from '@shared/paths'
import type { PathTile, PlaceTileRequest, Result } from '@shared/types'
import {
  courseOf,
  joinLines,
  nearestLines,
  pathFocus,
  pathLevelAt,
  PATH_LEVELS,
  PATHS_MAX_AGL,
  pathsHeight,
  type PlanLine
} from '../../lib/paths'
import { RateLimiter, tileAt, tileKey, tilePosition, type TileCoord } from '../../lib/placeLabels'
import { appState } from '../../store/appStore'
import { yieldToMain, type LocalFrame } from '../shadows/HeightField'
import { GroundLines, SLICE_MS, type LineArea } from './GroundLines'

/** The lines are collected again when their focus has moved this share of their reach. */
const RECENTER = 0.25
const RETRY_MS = 30_000
/** Tiles for one place at most, nearest first: far north they are so small that the widest reach has over a thousand. */
const MAX_TILES = 200
const MAX_CACHED_TILES = 600
/** Requested at the same time, so the nearest arrive first on a slow connection and none time out waiting. */
const MAX_REQUESTS = 24
/** Tile requests per minute at most, a guard against runaway requests: from high up, one view takes over a hundred. */
const MAX_PER_MINUTE = 400
/** Points of lines at most, nearest lines first: cities have far more footpaths than anyone can read. */
const MAX_POINTS = 60_000

interface Area extends LineArea {
  /** Index in PATH_LEVELS. */
  level: number
  /** Tiles that couldn't be loaded. */
  missing: number
}

/** Footpaths and tracks from OpenStreetMap vector tiles, around what the camera looks at. */
export class PathLayer extends GroundLines<Area> {
  private enabled = false
  private source = ''
  /** What is being collected right now. */
  private loading: Pick<Area, 'x' | 'y' | 'level'> | null = null
  private retryAt = 0
  /** Nothing could be loaded: until the next try, nothing is asked for elsewhere either. */
  private blocked = false
  private readonly tiles = new Map<string, Promise<Result<PathTile>>>()
  private readonly limiter = new RateLimiter(MAX_PER_MINUTE, 60_000)
  private request = 0
  protected readonly frameReach = 30_000

  constructor(
    scene: Scene,
    private readonly fetch: (request: PlaceTileRequest) => Promise<Result<PathTile>>,
    daylight: () => number,
    tileset: () => Cesium3DTileset | null,
    private readonly onAttribution: (attribution: string) => void
  ) {
    super(scene, daylight, tileset)
  }

  configure(source: string, enabled: boolean): void {
    if (source !== this.source) {
      this.source = source
      this.tiles.clear()
      this.reset()
    }
    this.enabled = enabled
    if (!enabled) this.reset()
    this.scene.requestRender()
  }

  protected get visible(): boolean {
    const { camera, target } = appState()
    const agl = pathsHeight(camera, target)
    return this.enabled && !this.destroyed && this.scene.verticalExaggeration === 1 && (agl === null || agl <= PATHS_MAX_AGL)
  }

  /** Collects the lines in front of the camera when it has moved. */
  protected collect(x: number, y: number): void {
    const { area, loading } = this
    const view = this.viewed(x, y)
    const covers = (a: Pick<Area, 'x' | 'y' | 'level'>): boolean =>
      a.level === view.level && Math.hypot(view.x - a.x, view.y - a.y) <= PATH_LEVELS[a.level].reach * RECENTER
    if (loading && covers(loading)) return
    const moved = !area || !covers(area)
    if (performance.now() < this.retryAt && (this.blocked || !moved)) return
    if (moved) return void this.load(view.x, view.y, view.level)
    // Back where the lines are from already, before those for elsewhere arrived.
    if (loading) {
      this.request++
      this.loading = null
    }
    // Some of its tiles were missing.
    if (area.missing > 0) void this.load(area.x, area.y, area.level)
  }

  /** What the camera looks at from `x`, `y`, and the level for its height. */
  private viewed(x: number, y: number): Pick<Area, 'x' | 'y' | 'level'> {
    const { camera, target } = appState()
    const agl = pathsHeight(camera, target) ?? 0
    const level = pathLevelAt(agl, (this.loading ?? this.area)?.level ?? null)
    const { heading, pitch } = this.scene.camera
    const ahead = pathFocus(agl, pitch, PATH_LEVELS[level].reach)
    return { x: x + Math.sin(heading) * ahead, y: y + Math.cos(heading) * ahead, level }
  }

  /** Collects the lines around a place; takes over from a load still under way for another. */
  private async load(x: number, y: number, level: number): Promise<void> {
    const frame = this.frame!
    const { step } = PATH_LEVELS[level]
    const { wanted, reach } = this.tilesOver(frame, x, y, PATH_LEVELS[level].reach)
    const wait = this.limiter.wait(wanted.filter((t) => !this.tiles.has(tileKey(t))).length, performance.now())
    if (wait > 0) {
      this.blocked = true
      return this.retryIn(wait)
    }
    const id = ++this.request
    this.loading = { x, y, level }
    try {
      const tiles = await this.fetchAll(wanted, id)
      if (!tiles) return
      const missing = tiles.filter((t) => !t.ok).length
      this.blocked = missing === tiles.length
      if (missing > 0) this.retryIn(RETRY_MS)
      if (this.blocked) return
      const { area } = this
      // Trying again for missing tiles brought nothing new.
      if (area && area.x === x && area.y === y && area.level === level && area.missing === missing) return
      const lines: PlanLine[] = []
      let sliceStart = performance.now()
      for (const tile of tiles) {
        if (!tile.ok) continue
        for (const { kind, bridge, points } of tile.data.lines) {
          const line: PlanLine = { kind, points: [], bridge: [] }
          for (let i = 0; i < points.length; i += 2) {
            const p = frame.toLocal((points[i] * Math.PI) / 180, (points[i + 1] * Math.PI) / 180)
            line.points.push(p.x, p.y)
            line.bridge.push(bridge)
          }
          lines.push(line)
        }
        if (performance.now() - sliceStart < SLICE_MS) continue
        await yieldToMain()
        if (id !== this.request) return
        sliceStart = performance.now()
      }
      const near = nearestLines(lines, x, y, reach, step, MAX_POINTS)
      await yieldToMain()
      if (id !== this.request) return
      const joined = joinLines(near.lines)
      await yieldToMain()
      if (id !== this.request) return
      const courses = joined.map((line) => courseOf(line, step)).filter((c) => c !== null)
      this.area = { x, y, level, reach: near.reach, step, fine: level === 0, missing }
      this.setCourses(courses)
      // The lines drawn so far stay until the new ones have heights.
      if (courses.length === 0) {
        this.pending = null
        this.dispose()
      }
      this.scene.requestRender()
    } finally {
      if (id === this.request) this.loading = null
    }
  }

  /** The tiles in this order, a few at a time; null once another load has taken over. */
  private async fetchAll(wanted: TileCoord[], id: number): Promise<Array<Result<PathTile>> | null> {
    const out: Array<Result<PathTile>> = new Array(wanted.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < wanted.length && id === this.request) {
        const k = next++
        out[k] = await this.tile(wanted[k])
      }
    }
    await Promise.all(Array.from({ length: MAX_REQUESTS }, worker))
    return id === this.request ? out : null
  }

  /** Asks for the lines again after this long (ms), even if nothing else draws a frame by then. */
  private retryIn(ms: number): void {
    this.retryAt = performance.now() + ms
    const id = this.request
    window.setTimeout(() => {
      if (id === this.request) this.scene.requestRender()
    }, ms + 50)
  }

  /** The tiles within `half` of a place, nearest first, and how far out they cover everything. */
  private tilesOver(frame: LocalFrame, cx: number, cy: number, half: number): { wanted: TileCoord[]; reach: number } {
    const deg = (x: number, y: number): TileCoord => {
      const c = frame.toCartographic(x, y)
      return tileAt(PATH_TILE_ZOOM, { latitude: (c.latitude * 180) / Math.PI, longitude: (c.longitude * 180) / Math.PI })
    }
    const corners = [deg(cx - half, cy - half), deg(cx + half, cy - half), deg(cx - half, cy + half), deg(cx + half, cy + half)]
    const across = 2 ** PATH_TILE_ZOOM
    const x0 = corners[0].x
    // Around the antimeridian the columns start over.
    const xs = corners.map((c) => ((c.x - x0 + across * 1.5) % across) - across / 2)
    const ys = corners.map((c) => c.y)
    const columns = Math.max(...xs) - Math.min(...xs) + 1
    // Half a tile's diagonal; they are about square on the ground.
    const centre = frame.toCartographic(cx, cy)
    const size = (2 * Math.PI * frame.radius * Math.cos(centre.latitude)) / across
    const corner = size * Math.SQRT1_2
    const at = tilePosition(PATH_TILE_ZOOM, { latitude: (centre.latitude * 180) / Math.PI, longitude: (centre.longitude * 180) / Math.PI })
    const found: Array<{ tile: TileCoord; distance: number }> = []
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
      for (let i = 0; i < columns; i++) {
        const x = (x0 + Math.min(...xs) + i + across) % across
        const dx = ((x + 0.5 - at.x + across * 1.5) % across) - across / 2
        const distance = Math.hypot(dx, y + 0.5 - at.y) * size - corner
        if (distance < half) found.push({ tile: { z: PATH_TILE_ZOOM, x, y }, distance })
      }
    }
    found.sort((a, b) => a.distance - b.distance)
    return { wanted: found.slice(0, MAX_TILES).map((t) => t.tile), reach: found[MAX_TILES]?.distance ?? half }
  }

  private tile(t: TileCoord): Promise<Result<PathTile>> {
    const key = tileKey(t)
    const known = this.tiles.get(key)
    if (known) return known
    const { source } = this
    this.limiter.record(1, performance.now())
    const job = this.fetch({ source, ...t }).catch((): Result<PathTile> => ({ ok: false, error: { status: 'error', message: 'Paths could not be loaded.' } }))
    this.tiles.set(key, job)
    if (this.tiles.size > MAX_CACHED_TILES) this.tiles.delete(this.tiles.keys().next().value!)
    void job.then((res) => {
      if (source !== this.source) return
      if (res.ok) this.onAttribution(res.data.attribution)
      else if (this.tiles.get(key) === job) this.tiles.delete(key)
    })
    return job
  }

  protected leaveFrame(): void {
    this.reset()
  }

  private reset(): void {
    this.request++
    this.loading = null
    this.retryAt = 0
    this.blocked = false
    this.forget()
    this.dispose()
  }
}
