import { applyRoutePatch, MAX_ROUTES, sanitizeRoute } from '@shared/routes'
import type { RouteResult, SavedRoute } from '@shared/types'
import { joinPath, type HostFs } from './fs'

const ROUTE_FILE = /^[0-9a-f-]{36}\.json$/

/**
 * Imported routes, each in a file of its own (`<id>.json`): a recording can have tens of
 * thousands of points, too much to write again whenever something else changes.
 */
export class RouteStore {
  private readonly routes: SavedRoute[] = []

  constructor(
    private readonly fs: HostFs,
    private readonly dir: string
  ) {
    for (const file of fs.list(dir)) {
      if (!ROUTE_FILE.test(file)) continue
      try {
        const route = sanitizeRoute(JSON.parse(fs.readText(joinPath(dir, file))))
        // A file that can't be used stays where it is.
        if (route && this.file(route.id) === joinPath(dir, file)) this.routes.push(route)
        else console.error(`[photoearth] ${file} isn't a route`)
      } catch (err) {
        console.error(`[photoearth] Could not read the route ${file}:`, err)
      }
    }
    this.routes.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  list(): SavedRoute[] {
    return this.routes
  }

  create(input: unknown): RouteResult {
    if (this.routes.length >= MAX_ROUTES) return { ok: false, error: `You can keep at most ${MAX_ROUTES} routes.` }
    const now = new Date().toISOString()
    const fields = typeof input === 'object' && input !== null ? input : {}
    const route = sanitizeRoute({ ...fields, id: crypto.randomUUID(), createdAt: now, visible: true }, now)
    if (!route) return { ok: false, error: 'The route has no usable points, or too many.' }
    try {
      this.write(route)
    } catch (err) {
      console.error('[photoearth] Could not store a route:', err)
      return { ok: false, error: 'The route could not be saved.' }
    }
    this.routes.push(route)
    return { ok: true, route }
  }

  update(id: string, patch: unknown): SavedRoute | null {
    const index = this.routes.findIndex((r) => r.id === id)
    if (index < 0) return null
    const route = applyRoutePatch(this.routes[index], patch)
    this.write(route)
    this.routes[index] = route
    return route
  }

  remove(id: string): boolean {
    const index = this.routes.findIndex((r) => r.id === id)
    if (index < 0) return false
    this.fs.remove(this.file(id))
    this.routes.splice(index, 1)
    return true
  }

  private file(id: string): string {
    return joinPath(this.dir, `${id}.json`)
  }

  private write(route: SavedRoute): void {
    this.fs.writeText(this.file(route.id), JSON.stringify(route))
  }
}
