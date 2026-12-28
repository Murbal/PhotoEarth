import type { DeviceLocation, DeviceLocationResult } from './types'

/** How long to wait for a position. */
export const LOCATION_TIMEOUT_MS = 15_000
/** A position the system found this recently is good enough. */
export const LOCATION_MAX_AGE_MS = 60_000

export type LocationFailure = 'denied' | 'unavailable' | 'timeout'

const WHERE_TO_ALLOW: Record<string, string> = {
  win32: 'Windows Settings → Privacy & security → Location',
  darwin: 'System Settings → Privacy & Security → Location Services',
  ios: 'Settings → Privacy & Security → Location Services'
}

/** What to tell the user when the system gave no position; `platform` as in AppInfo. */
export function locationFailure(reason: LocationFailure, platform: string): DeviceLocationResult {
  const where = WHERE_TO_ALLOW[platform]
  if (reason === 'denied') return { ok: false, error: where ? `Location access is off. Allow it in ${where}.` : 'Location access is off.' }
  if (reason === 'timeout') return { ok: false, error: 'Finding your location took too long. Try again.' }
  return { ok: false, error: 'This device could not determine its location.' }
}

/** Camera distance that shows the ground around the position, and all of its error circle. */
export function locationRange({ accuracy }: DeviceLocation): number {
  return Math.min(200_000, Math.max(1500, accuracy * 4))
}
