// photoearth:// links that open one exact view: position, direction, lens and time, e.g.
// photoearth://view?at=46.5775,7.9853&eye=1.7&heading=152&pitch=4&focal=35&sensor=apsc&time=2027-06-21T05:30
// They come from outside the app, so anything malformed or out of range is refused.

import { FOCAL_RANGE, FRAME_ASPECTS, SENSOR_IDS } from './settings'
import type { FrameAspect, SensorId } from './types'

export const VIEW_LINK_SCHEME = 'photoearth'
export const VIEW_LINK_EYE_MIN = 1.7
export const VIEW_LINK_EYE_MAX = 100_000

const FULL_FRAME_DIAGONAL = Math.hypot(36, 24)

export interface ViewLink {
  latitude: number
  longitude: number
  /** Camera height above the ground, meters. */
  eye: number
  /** Degrees clockwise from true north. */
  heading: number
  /** Degrees above (+) or below (−) the horizon. */
  pitch: number
  /** Real focal length, mm. */
  focal: number
  sensor: SensorId
  /** Shape of the frame; `native` is the sensor's own. */
  aspect: FrameAspect
  portrait: boolean
  /** Wall-clock time at the camera; absent leaves the simulated time alone. */
  time: { date: string; minutes: number } | null
}

export interface FormatViewLinkInput {
  latitude: number
  longitude: number
  /** Camera height above the ground, meters (clamped to [1.7, 100_000]; defaults to 1.7). */
  eye?: number | null
  /** Degrees clockwise from true north. */
  heading: number
  /** Degrees above (+) or below (−) the horizon. */
  pitch: number
  /** Focal length, mm. */
  focal: number
  sensor?: SensorId
  /** Used when `sensor === 'custom'` to convert `focal` into a 35 mm full-frame equivalent. */
  customSensor?: { width: number; height: number }
  aspect?: FrameAspect
  portrait?: boolean
  /** Wall-clock time at the camera; absent/null omits `time`. */
  time?: { date: string; minutes: number } | null
}

const NUMBER = /^[+-]?\d+(?:\.\d+)?$/
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

function trimFixed(value: number, digits: number): string {
  const s = value.toFixed(digits)
  const trimmed = digits > 0 ? s.replace(/\.?0+$/, '') : s
  return trimmed === '-0' ? '0' : trimmed
}

/** Whether the text is meant as a PhotoEarth link, valid or not. */
export function isViewLink(input: string): boolean {
  return input.trim().toLowerCase().startsWith(`${VIEW_LINK_SCHEME}:`)
}

function parseTime(text: string): ViewLink['time'] {
  const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(text)
  if (!m) return null
  // Date.parse rolls 31 February over into March.
  const day = Date.parse(`${m[1]}T00:00:00Z`)
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== m[1]) return null
  return { date: m[1], minutes: Number(m[2]) * 60 + Number(m[3]) }
}

function formatTimeParam(time: { date: string; minutes: number }): string | null {
  if (!Number.isFinite(time.minutes)) return null
  const total = Math.min(1439, Math.max(0, Math.floor(time.minutes + 1e-6)))
  const hh = String(Math.floor(total / 60)).padStart(2, '0')
  const mm = String(total % 60).padStart(2, '0')
  const formatted = `${time.date}T${hh}:${mm}`
  return parseTime(formatted) ? formatted : null
}

/**
 * Formats a `photoearth://view?...` link that mirrors `parseViewLink`.
 * Custom sensors cannot be encoded directly in the link format, so `sensor: 'custom'` falls back
 * to `'ff'` (converting `focal` to 35 mm equivalent when `customSensor` dimensions are supplied).
 */
export function formatViewLink(input: FormatViewLinkInput): string {
  const lat = clamp(Number.isFinite(input.latitude) ? input.latitude : 0, -90, 90)
  const lon = clamp(Number.isFinite(input.longitude) ? input.longitude : 0, -180, 180)
  const eye = clamp(input.eye != null && Number.isFinite(input.eye) ? input.eye : VIEW_LINK_EYE_MIN, VIEW_LINK_EYE_MIN, VIEW_LINK_EYE_MAX)
  const rawHeading = Number.isFinite(input.heading) ? ((input.heading % 360) + 360) % 360 : 0
  const roundedHeading = Math.round(rawHeading * 10) / 10
  const heading = roundedHeading >= 360 ? 0 : roundedHeading
  const pitch = clamp(Number.isFinite(input.pitch) ? input.pitch : 0, -90, 90)

  let sensor: SensorId = input.sensor && SENSOR_IDS.includes(input.sensor) ? input.sensor : 'ff'
  let focal = Number.isFinite(input.focal) ? input.focal : 35
  if (sensor === 'custom') {
    const cs = input.customSensor
    if (cs && Number.isFinite(cs.width) && Number.isFinite(cs.height) && cs.width > 0 && cs.height > 0) {
      focal = focal * (FULL_FRAME_DIAGONAL / Math.hypot(cs.width, cs.height))
    }
    sensor = 'ff'
  }
  focal = clamp(focal, FOCAL_RANGE.min, FOCAL_RANGE.max)

  const parts = [
    `at=${trimFixed(lat, 5)},${trimFixed(lon, 5)}`,
    `eye=${trimFixed(eye, 1)}`,
    `heading=${trimFixed(heading, 1)}`,
    `pitch=${trimFixed(pitch, 1)}`,
    `focal=${trimFixed(focal, 1)}`
  ]
  if (sensor !== 'ff') parts.push(`sensor=${sensor}`)
  if (input.aspect && input.aspect !== 'native' && FRAME_ASPECTS.includes(input.aspect)) parts.push(`frame=${input.aspect}`)
  if (input.portrait) parts.push('portrait=1')
  if (input.time) {
    const t = formatTimeParam(input.time)
    if (t) parts.push(`time=${t}`)
  }
  return `${VIEW_LINK_SCHEME}://view?${parts.join('&')}`
}

export function parseViewLink(input: string): ViewLink | null {
  const query = /^photoearth:\/\/view\/?\?([^#]*)$/i.exec(input.trim())?.[1]
  if (query === undefined) return null
  const params = new URLSearchParams(query)
  const number = (text: string | null | undefined, min: number, max: number): number => {
    const v = text && NUMBER.test(text.trim()) ? Number(text) : NaN
    return v >= min && v <= max ? v : NaN
  }
  const at = (params.get('at') ?? '').split(',')
  const sensor = (params.get('sensor') ?? 'ff') as SensorId
  const aspect = (params.get('frame') ?? 'native') as FrameAspect
  const time = params.get('time')
  const link: ViewLink = {
    latitude: at.length === 2 ? number(at[0], -90, 90) : NaN,
    longitude: number(at[1], -180, 180),
    eye: number(params.get('eye') ?? String(VIEW_LINK_EYE_MIN), VIEW_LINK_EYE_MIN, VIEW_LINK_EYE_MAX),
    heading: number(params.get('heading'), -360, 360),
    pitch: number(params.get('pitch'), -90, 90),
    focal: number(params.get('focal'), FOCAL_RANGE.min, FOCAL_RANGE.max),
    sensor,
    aspect,
    portrait: params.get('portrait') === '1',
    time: time === null ? null : parseTime(time)
  }
  const numbers = [link.latitude, link.longitude, link.eye, link.heading, link.pitch, link.focal]
  // A custom sensor's size isn't in the link.
  if (numbers.some(Number.isNaN) || !SENSOR_IDS.includes(sensor) || sensor === 'custom' || !FRAME_ASPECTS.includes(aspect) || (time !== null && !link.time)) return null
  return link
}
