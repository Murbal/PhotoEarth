// photoearth:// links that open one exact view: position, direction, lens and time, e.g.
// photoearth://view?at=46.5775,7.9853&eye=1.7&heading=152&pitch=4&focal=35&sensor=apsc&time=2027-06-21T05:30
// They come from outside the app, so anything malformed or out of range is refused.

import { FOCAL_RANGE, SENSOR_IDS } from './settings'
import type { SensorId } from './types'

export const VIEW_LINK_SCHEME = 'photoearth'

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
  portrait: boolean
  /** Wall-clock time at the camera; absent leaves the simulated time alone. */
  time: { date: string; minutes: number } | null
}

const NUMBER = /^[+-]?\d+(?:\.\d+)?$/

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
  const time = params.get('time')
  const link: ViewLink = {
    latitude: at.length === 2 ? number(at[0], -90, 90) : NaN,
    longitude: number(at[1], -180, 180),
    eye: number(params.get('eye') ?? '1.7', 1.7, 100_000),
    heading: number(params.get('heading'), -360, 360),
    pitch: number(params.get('pitch'), -90, 90),
    focal: number(params.get('focal'), FOCAL_RANGE.min, FOCAL_RANGE.max),
    sensor,
    portrait: params.get('portrait') === '1',
    time: time === null ? null : parseTime(time)
  }
  const numbers = [link.latitude, link.longitude, link.eye, link.heading, link.pitch, link.focal]
  // A custom sensor's size isn't in the link.
  if (numbers.some(Number.isNaN) || !SENSOR_IDS.includes(sensor) || sensor === 'custom' || (time !== null && !link.time)) return null
  return link
}
