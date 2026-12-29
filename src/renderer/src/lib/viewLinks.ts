// Opening and copying photoearth:// links, from the search box, UI actions or the OS.

import type { Bookmark, SavedShot, ViewfinderSettings } from '@shared/types'
import { formatViewLink, parseViewLink, VIEW_LINK_EYE_MAX, VIEW_LINK_EYE_MIN } from '@shared/viewLink'
import { getEngine } from '../engine/instance'
import { appState } from '../store/appStore'
import { utcToZoned, zonedToUtc } from './time'
import { lookupTimeZone } from './timezone'

export const BAD_VIEW_LINK = 'This PhotoEarth link is incomplete or has invalid values.'

export async function openViewLink(text: string): Promise<void> {
  const link = parseViewLink(text)
  if (!link) return appState().showToast(BAD_VIEW_LINK)
  // A link that starts the app arrives before the map exists.
  for (let i = 0; !getEngine() && i < 300; i++) await new Promise((r) => setTimeout(r, 100))
  const engine = getEngine()
  if (!engine) return
  appState().set({ paletteOpen: false, compositionsOpen: false })
  await engine.openViewLink(link)
}

async function copyFormattedLink(url: string, opts: { customSensor: boolean; rawEye: number | null }): Promise<void> {
  try {
    await navigator.clipboard.writeText(url)
    const notes: string[] = []
    if (opts.customSensor) notes.push('custom sensor converted to 35 mm eq.')
    if (opts.rawEye !== null && opts.rawEye > VIEW_LINK_EYE_MAX) notes.push('altitude clamped to 100 km')
    appState().showToast(notes.length ? `View link copied (${notes.join('; ')})` : 'View link copied')
  } catch {
    appState().showToast('Could not copy to clipboard')
  }
}

function localTimeAt(utcMs: number, latitude: number, longitude: number): { date: string; minutes: number } | null {
  if (!Number.isFinite(utcMs)) return null
  return utcToZoned(utcMs, lookupTimeZone(latitude, longitude))
}

/** Copies a `photoearth://view?...` link for the current camera, viewfinder lens and simulated time. */
export async function copyCurrentViewLink(): Promise<void> {
  const s = appState()
  const cam = s.camera ?? getEngine()?.currentView()
  if (!cam) {
    s.showToast('Camera position is not ready yet')
    return
  }
  const vf: ViewfinderSettings = s.settings.viewfinder
  const rawEye = s.eyeLevel
    ? VIEW_LINK_EYE_MIN
    : 'heightAgl' in cam && cam.heightAgl !== null
      ? cam.heightAgl
      : 'heightMsl' in cam
        ? cam.heightMsl
        : cam.height
  const utc = s.sun?.utc ?? zonedToUtc(s.sim.date, s.sim.minutes, s.sim.timeZone)
  const url = formatViewLink({
    latitude: cam.latitude,
    longitude: cam.longitude,
    eye: rawEye,
    heading: cam.heading,
    pitch: cam.pitch,
    focal: vf.focalLength,
    sensor: vf.sensor,
    customSensor: vf.customSensor,
    aspect: vf.aspect,
    portrait: vf.portrait,
    time: localTimeAt(utc, cam.latitude, cam.longitude)
  })
  await copyFormattedLink(url, { customSensor: vf.sensor === 'custom', rawEye })
}

/** Copies a `photoearth://view?...` link for a saved composition. */
export async function copyShotViewLink(shot: SavedShot): Promise<void> {
  const rawEye = shot.meta.eyeLevel ? VIEW_LINK_EYE_MIN : (shot.meta.heightAgl ?? VIEW_LINK_EYE_MIN)
  const url = formatViewLink({
    latitude: shot.camera.latitude,
    longitude: shot.camera.longitude,
    eye: rawEye,
    heading: shot.camera.heading,
    pitch: shot.camera.pitch,
    focal: shot.viewfinder.focalLength,
    sensor: shot.viewfinder.sensor,
    customSensor: shot.viewfinder.customSensor,
    aspect: shot.viewfinder.aspect,
    portrait: shot.viewfinder.portrait,
    time: localTimeAt(Date.parse(shot.time.utc), shot.camera.latitude, shot.camera.longitude)
  })
  await copyFormattedLink(url, { customSensor: shot.viewfinder.sensor === 'custom', rawEye })
}

/** Copies a `photoearth://view?...` link for a saved location. */
export async function copyBookmarkViewLink(bookmark: Bookmark): Promise<void> {
  const engine = getEngine()
  const ground = engine
    ? await engine.groundHeight(bookmark.camera.longitude, bookmark.camera.latitude).catch(() => bookmark.position.height ?? 0)
    : (bookmark.position.height ?? 0)
  const rawEye = Math.max(VIEW_LINK_EYE_MIN, bookmark.camera.height - ground)
  const vf = bookmark.viewfinder ?? appState().settings.viewfinder
  const time = bookmark.time ? localTimeAt(Date.parse(bookmark.time.utc), bookmark.camera.latitude, bookmark.camera.longitude) : null
  const url = formatViewLink({
    latitude: bookmark.camera.latitude,
    longitude: bookmark.camera.longitude,
    eye: rawEye,
    heading: bookmark.camera.heading,
    pitch: bookmark.camera.pitch,
    focal: vf.focalLength,
    sensor: vf.sensor,
    customSensor: vf.customSensor,
    aspect: vf.aspect,
    portrait: vf.portrait,
    time
  })
  await copyFormattedLink(url, { customSensor: vf.sensor === 'custom', rawEye })
}
