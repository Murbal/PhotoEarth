import { describe, expect, it } from 'vitest'
import type { Bookmark } from '../../src/shared/types'
import { captureLocation } from '../../src/renderer/src/lib/captureLocation'

const bookmark = (id: string, spot: [number, number], camera: [number, number]): Bookmark =>
  ({
    id,
    name: id,
    position: { latitude: spot[0], longitude: spot[1], height: 0 },
    camera: { latitude: camera[0], longitude: camera[1], height: 2000, heading: 0, pitch: 0, roll: 0 }
  }) as Bookmark

const at = (latitude: number, longitude: number) => ({ latitude, longitude })
const zermatt = bookmark('zermatt', [45.976, 7.658], [46.02, 7.75])
const riffelsee = bookmark('riffelsee', [45.983, 7.763], [45.983, 7.763])
const all = [zermatt, riffelsee]

describe('captureLocation', () => {
  it('takes the location flown to while the view is still at its camera or its spot', () => {
    expect(captureLocation([null, 'zermatt'], all, at(46.021, 7.751), null)?.id).toBe('zermatt')
    expect(captureLocation([null, 'zermatt'], all, at(45.98, 7.66), null)?.id).toBe('zermatt')
    // Looking at the spot from far away.
    expect(captureLocation([null, 'zermatt'], all, at(46.2, 7.9), at(45.977, 7.659))?.id).toBe('zermatt')
  })

  it('leaves captures made elsewhere unlinked, even with a location still open', () => {
    expect(captureLocation(['zermatt', 'zermatt'], all, at(47.5, 9), at(47.5, 9.01))).toBeNull()
    expect(captureLocation([null, null], all, at(46.02, 7.75), null)).toBeNull()
    expect(captureLocation(['deleted'], all, at(46.02, 7.75), null)).toBeNull()
  })

  it('falls back to the location flown to when the open one is elsewhere', () => {
    expect(captureLocation(['zermatt', 'riffelsee'], all, at(45.983, 7.764), null)?.id).toBe('riffelsee')
  })
})
