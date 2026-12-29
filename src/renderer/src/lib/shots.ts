// Viewfinder composition captures: capture, embed exact view metadata in PNG, restore, export, and import.

import { formatLatLon } from '@shared/coords'
import { embedPngText, extractPngText, isPng, PHOTOEARTH_PNG_KEYWORD } from '@shared/pngMetadata'
import { buildShotRecipe, parseShotRecipe } from '@shared/shots'
import type { SavedShot, ShotPatch, ShotRecipe, ViewfinderSettings } from '@shared/types'
import { getEngine } from '../engine/instance'
import { captureLocation } from './captureLocation'
import { appState } from '../store/appStore'
import { formatFocal } from './lens'
import { makeThumbnail } from './photos'
import { isTouchOnly, shortcutLabel } from './platform'

export function defaultShotName(
  viewfinder: Pick<ViewfinderSettings, 'focalLength'>,
  destination: { name: string } | null,
  target: { latitude: number; longitude: number } | null,
  count: number
): string {
  const focal = formatFocal(viewfinder.focalLength)
  if (destination?.name) return `${destination.name} · ${focal}`
  if (target) return `${formatLatLon(target.latitude, target.longitude, 'decimal')} · ${focal}`
  return `Composition ${count + 1} · ${focal}`
}

let capturing = false

/**
 * Captures the current viewfinder frame as a PNG with embedded exact-view metadata, saves it
 * to the composition library, and flashes the viewfinder frame.
 */
export async function captureViewfinderShot(opts: { name?: string } = {}): Promise<SavedShot | null> {
  if (capturing) return null
  const engine = getEngine()
  if (!engine) return null
  capturing = true
  try {
    const captured = await engine.captureViewfinder()
    if (!captured) {
      appState().showToast('Could not capture the viewfinder')
      return null
    }
    appState().set({ shutterFlash: appState().shutterFlash + 1 })

    const s = appState()
    const location = captureLocation(
      [s.panels.bookmarks ? s.activeLocation : null, s.visitedLocation],
      s.bookmarks,
      captured.camera,
      captured.meta.target
    )
    const name = opts.name?.trim() || defaultShotName(captured.viewfinder, s.destination, captured.meta.target ?? s.target, s.shots.length)
    const now = new Date().toISOString()
    const recipe = buildShotRecipe({
      name,
      notes: '',
      createdAt: now,
      camera: captured.camera,
      viewfinder: captured.viewfinder,
      time: captured.time,
      scene: captured.scene,
      meta: captured.meta
    })
    const rawPng = new Uint8Array(await captured.blob.arrayBuffer())
    const pngWithMeta = embedPngText(rawPng, PHOTOEARTH_PNG_KEYWORD, JSON.stringify(recipe))
    const { thumb, width, height } = await makeThumbnail(new Blob([pngWithMeta as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
    const res = await window.photoearth.shots.create({
      name,
      notes: '',
      camera: captured.camera,
      viewfinder: captured.viewfinder,
      time: captured.time,
      scene: captured.scene,
      meta: captured.meta,
      locationId: location?.id ?? null,
      data: pngWithMeta,
      thumb,
      width,
      height
    })
    if (!res.ok) {
      appState().showToast(res.error)
      return null
    }
    appState().set({ shots: [...appState().shots, res.shot] })
    const saved = location ? `Composition saved with “${location.name}”` : 'Composition saved'
    appState().showToast(isTouchOnly ? saved : `${saved} — ${shortcutLabel('Shift+C')} to compare`)
    return res.shot
  } catch (err) {
    console.error('[photoearth] captureViewfinderShot failed:', err)
    appState().showToast('Could not save the composition')
    return null
  } finally {
    capturing = false
  }
}

/** Reconstructs a saved composition (or imported recipe) in the 3D viewfinder immediately. */
export function restoreShot(
  shot: Pick<SavedShot, 'name' | 'camera' | 'viewfinder' | 'time' | 'scene' | 'meta'> & Partial<Pick<SavedShot, 'locationId'>>
): void {
  const engine = getEngine()
  if (!engine) return
  engine.restoreShot({ ...shot, eyeLevel: shot.meta.eyeLevel })
  // Variations captured from here belong to the same location.
  appState().set({ compositionsOpen: false, visitedLocation: shot.locationId ?? null })
  appState().showToast(`Restored “${shot.name}”`)
}

/** Opens a saved composition's image and details. */
export function openShot(id: string): void {
  appState().set({ compositionsInspectId: id, compositionsOpen: true })
}

export async function updateShot(id: string, patch: ShotPatch): Promise<SavedShot | null> {
  const updated = await window.photoearth.shots.update(id, patch)
  if (updated) {
    appState().set({ shots: appState().shots.map((s) => (s.id === updated.id ? updated : s)) })
  }
  return updated
}

export async function deleteShot(id: string): Promise<void> {
  const ok = await window.photoearth.shots.remove(id)
  if (ok) appState().set({ shots: appState().shots.filter((s) => s.id !== id) })
}

export async function exportShotImage(id: string): Promise<void> {
  const res = await window.photoearth.shots.exportImage(id)
  if (!res.ok) {
    appState().showToast(res.error)
  } else if (!res.cancelled) {
    appState().showToast(res.fileName ? `Saved ${res.fileName}` : 'Image exported')
  }
}

export async function copyShotRecipe(shot: SavedShot): Promise<void> {
  const json = JSON.stringify(buildShotRecipe(shot), null, 2)
  try {
    await navigator.clipboard.writeText(json)
    appState().showToast('Exact view details copied as JSON')
  } catch {
    appState().showToast('Could not copy to clipboard')
  }
}

export type ImportShotOutcome =
  | { kind: 'saved'; shot: SavedShot }
  | { kind: 'restored'; recipe: ShotRecipe }
  | { kind: 'error'; message: string }

/**
 * Imports a previously exported PhotoEarth PNG (reading its embedded `PhotoEarth` iTXt chunk)
 * into the composition library, or restores a JSON recipe directly.
 */
export async function importShotFile(file: File): Promise<ImportShotOutcome> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (isPng(bytes)) {
    const metaText = extractPngText(bytes, PHOTOEARTH_PNG_KEYWORD)
    if (!metaText) {
      return { kind: 'error', message: `${file.name} does not contain PhotoEarth view metadata.` }
    }
    const recipe = parseShotRecipe(metaText)
    if (!recipe) {
      return { kind: 'error', message: `${file.name} has unreadable PhotoEarth metadata.` }
    }
    try {
      const { thumb, width, height } = await makeThumbnail(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
      const res = await window.photoearth.shots.create({
        name: recipe.name,
        notes: recipe.notes,
        camera: recipe.camera,
        viewfinder: recipe.viewfinder,
        time: recipe.time,
        scene: recipe.scene,
        meta: recipe.meta,
        locationId: null,
        data: bytes,
        thumb,
        width,
        height
      })
      if (!res.ok) return { kind: 'error', message: res.error }
      appState().set({ shots: [...appState().shots, res.shot] })
      return { kind: 'saved', shot: res.shot }
    } catch {
      return { kind: 'error', message: `Could not read ${file.name} as a PNG image.` }
    }
  }

  // Fallback: JSON recipe file.
  const text = new TextDecoder().decode(bytes)
  const recipe = parseShotRecipe(text)
  if (!recipe) {
    return { kind: 'error', message: `${file.name} is not a PhotoEarth PNG or view JSON file.` }
  }
  restoreShot(recipe)
  return { kind: 'restored', recipe }
}
