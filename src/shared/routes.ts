// Imported GPX routes: the stored format and its sanitizers, shared by the main process (disk,
// IPC) and the renderer. Pure.
import { isoDate, sanitizeName } from './locations'
import type { RouteLine, RoutePatch, SavedRoute } from './types'

export const MAX_ROUTES = 200
/** Points in one route at most: a recording with a point every second for two days. */
export const MAX_ROUTE_POINTS = 200_000

/** Told apart from each other, from the orange and pale footpaths and from the blue elevation profile. */
export const ROUTE_COLORS = ['#ff3d9a', '#3f8cff', '#ff4f3d', '#b06bff', '#ffe14d', '#2fe0c2'] as const

/** The color used least so far. */
export function nextRouteColor(routes: ReadonlyArray<Pick<SavedRoute, 'color'>>): number {
  const used = ROUTE_COLORS.map((_, color) => routes.filter((r) => r.color === color).length)
  return used.indexOf(Math.min(...used))
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumbers = (v: unknown): v is number[] => Array.isArray(v) && v.every(Number.isFinite)

function sanitizeLine(raw: unknown): RouteLine | null {
  if (!isObject(raw) || !isNumbers(raw.points)) return null
  const { points, elevations } = raw
  if (points.length < 4 || points.length % 2 !== 0) return null
  if (points.some((v, i) => Math.abs(v) > (i % 2 === 0 ? 180 : 90))) return null
  return { points, elevations: isNumbers(elevations) && elevations.length === points.length / 2 ? elevations : null }
}

export function sanitizeRoute(raw: unknown, now = new Date().toISOString()): SavedRoute | null {
  if (!isObject(raw) || typeof raw.id !== 'string' || !raw.id || !Array.isArray(raw.lines)) return null
  const lines = raw.lines.map(sanitizeLine).filter((l) => l !== null)
  const points = lines.reduce((sum, l) => sum + l.points.length / 2, 0)
  if (points === 0 || points > MAX_ROUTE_POINTS) return null
  return {
    id: raw.id.slice(0, 100),
    name: sanitizeName(raw.name, 'Route'),
    createdAt: isoDate(raw.createdAt, now),
    lines,
    color: ROUTE_COLORS[raw.color as number] ? (raw.color as number) : 0,
    visible: raw.visible !== false
  }
}

export function applyRoutePatch(current: SavedRoute, patch: unknown): SavedRoute {
  const p: Partial<Record<keyof RoutePatch, unknown>> = isObject(patch) ? patch : {}
  return {
    ...current,
    name: p.name === undefined ? current.name : sanitizeName(p.name, current.name),
    visible: typeof p.visible === 'boolean' ? p.visible : current.visible
  }
}
