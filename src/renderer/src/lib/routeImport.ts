// Imported GPX routes: renderer-side actions (IPC + store).
import { nextRouteColor } from '@shared/routes'
import type { RoutePatch, SavedRoute } from '@shared/types'
import { getEngine } from '../engine/instance'
import { appState } from '../store/appStore'
import { GpxError, parseGpx } from './gpx'

const MAX_GPX_BYTES = 50 * 1024 * 1024

/** Opens the file picker. Has to be called from a click or key press. */
export function pickGpxFiles(): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.gpx'
  input.multiple = true
  input.addEventListener('change', () => void importGpxFiles(input.files ?? []))
  input.click()
}

async function importFile(file: File): Promise<SavedRoute[]> {
  if (!/\.gpx$/i.test(file.name)) throw new GpxError('Only GPX files can be imported.')
  if (file.size > MAX_GPX_BYTES) throw new GpxError(`GPX files can be at most ${MAX_GPX_BYTES / 1048576} MB.`)
  const found = parseGpx(new Uint8Array(await file.arrayBuffer()))
  const fileName = file.name.replace(/\.gpx$/i, '')
  const added: SavedRoute[] = []
  for (const [i, { name, lines }] of found.entries()) {
    const res = await window.photoearth.routes.create({
      name: name ?? (found.length > 1 ? `${fileName} (${i + 1})` : fileName),
      lines,
      color: nextRouteColor(appState().routes)
    })
    if (!res.ok) throw new GpxError(res.error)
    added.push(res.route)
    appState().set({ routes: [...appState().routes, res.route] })
  }
  return added
}

/** Adds the routes and tracks in GPX files, and flies to the first. */
export async function importGpxFiles(files: Iterable<File>): Promise<void> {
  const before = appState().routes.length
  const problems: string[] = []
  // A copy: the browser empties the list of dropped files once the event is over.
  for (const file of Array.from(files)) {
    try {
      await importFile(file)
    } catch (err) {
      if (!(err instanceof GpxError)) console.error('[photoearth] Could not import a GPX file:', err)
      problems.push(`${file.name}: ${err instanceof GpxError ? err.message : 'The file could not be read.'}`)
    }
  }
  const { routes, set, togglePanel, showToast } = appState()
  const added = routes.slice(before)
  if (added.length > 0) {
    // The list, not a location's details left open from before.
    set({ activeLocation: null })
    togglePanel('bookmarks', true)
    void getEngine()?.flyToRoute(added[0])
  }
  if (problems.length > 0) showToast(problems.length === 1 ? problems[0] : `${problems[0]} (+${problems.length - 1} more)`)
  else if (added.length > 0) showToast(added.length === 1 ? 'Route imported' : `${added.length} routes imported`)
}

/** Shows a route and flies to it. */
export async function openRoute(route: SavedRoute): Promise<void> {
  void getEngine()?.flyToRoute(route)
  if (!route.visible) await updateRoute(route.id, { visible: true })
}

export async function updateRoute(id: string, patch: RoutePatch): Promise<void> {
  try {
    const updated = await window.photoearth.routes.update(id, patch)
    if (updated) appState().set({ routes: appState().routes.map((r) => (r.id === id ? updated : r)) })
  } catch {
    appState().showToast('The change could not be saved.')
  }
}

export async function deleteRoute(id: string): Promise<void> {
  try {
    await window.photoearth.routes.remove(id)
    appState().set({ routes: appState().routes.filter((r) => r.id !== id) })
  } catch {
    appState().showToast('The route could not be deleted.')
  }
}
