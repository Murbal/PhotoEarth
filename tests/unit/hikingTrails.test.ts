import { Cartesian3, Matrix4, Transforms } from 'cesium'
import { describe, expect, it } from 'vitest'
import { contentSecurityPolicy } from '../../src/host/csp'
import { HIKING_TRAILS_ORIGIN, sanitizeSettings } from '@shared/settings'
import { sanitizeShotScene } from '@shared/shots'
import {
  HIKING_TRAILS,
  levelTransform,
  mercatorOffset,
  planTrails,
  TRAIL_MAX_REACH_M,
  TRAIL_TILES_ACROSS,
  worldMercator,
  type TrailView
} from '@renderer/lib/hikingTrails'

const EQUATOR = 40_075_016.686
const view = (v: Partial<TrailView> = {}): TrailView => ({ longitude: 11.4, latitude: 47.2, heightAgl: 2, target: null, halfFov: Math.PI / 6, ...v })

describe('hiking trail settings', () => {
  it('are off by default, for old compositions too, and clamp the opacity', () => {
    expect(sanitizeSettings({}).hikingTrails).toEqual({ enabled: false, opacity: 0.9 })
    expect(sanitizeSettings({ hikingTrails: { enabled: true, opacity: 7 } }).hikingTrails).toEqual({ enabled: true, opacity: 1 })
    expect(sanitizeShotScene({}).hikingTrails.enabled).toBe(false)
    expect(sanitizeShotScene({ hikingTrails: { enabled: true, opacity: 0.4 } }).hikingTrails).toEqual({ enabled: true, opacity: 0.4 })
  })

  it('may load the tiles under the content security policy', () => {
    expect(new URL(HIKING_TRAILS.imagery.url).origin).toBe(HIKING_TRAILS_ORIGIN)
    expect(contentSecurityPolicy().match(new RegExp(HIKING_TRAILS_ORIGIN, 'g'))).toHaveLength(2)
  })

  it('credits both the renderer and OpenStreetMap', () => {
    expect(HIKING_TRAILS.imagery.credit).toMatch(/Waymarked Trails.*CC BY-SA.*© .*OpenStreetMap/)
  })
})

describe('planTrails', () => {
  it('gets coarser away from a camera on the ground', () => {
    const [focus, near, mid, far] = planTrails(view())
    expect(focus).toBeNull()
    expect([near!.z, mid!.z, far!.z]).toEqual([16, 14, 12])
    expect([near!.nx, near!.ny]).toEqual([TRAIL_TILES_ACROSS, TRAIL_TILES_ACROSS])
  })

  it('sharpens a distant target, more so through a long lens', () => {
    const target = { longitude: 11.5, latitude: 47.25, distance: 9000 }
    const wide = planTrails(view({ target }))
    const tele = planTrails(view({ target, halfFov: 0.05 }))
    expect(wide[0]).not.toBeNull()
    expect(tele[0]!.z).toBeGreaterThan(wide[0]!.z)
    expect(tele[0]!.z).toBeLessThanOrEqual(HIKING_TRAILS.imagery.maximumLevel)
  })

  it("needs no extra level where the camera's own are as detailed", () => {
    expect(planTrails(view({ halfFov: 1, target: { longitude: 11.4, latitude: 47.2, distance: 450 } }))[0]).toBeNull()
  })

  it('leaves out levels too coarse to follow a trail', () => {
    expect(planTrails(view({ heightAgl: 20_000 })).filter(Boolean)).toHaveLength(2)
    expect(planTrails(view({ heightAgl: TRAIL_MAX_REACH_M })).every((p) => p === null)).toBe(true)
  })
})

describe('placing trails', () => {
  // The true offset, by way of Cesium's local frame.
  function check(lon: number, lat: number, dLon: number, dLat: number, height: number): number {
    const frame = Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(lon, lat))
    const inverse = Matrix4.inverseTransformation(frame, new Matrix4())
    const p = Matrix4.multiplyByPoint(inverse, Cartesian3.fromDegrees(lon + dLon, lat + dLat, height), new Cartesian3())
    const a = worldMercator(lon, lat)
    const b = worldMercator(lon + dLon, lat + dLat)
    const m = mercatorOffset(lat, p.x, p.y, p.z)
    return Math.hypot(m.x - (b.x - a.x), m.y - (b.y - a.y)) * EQUATOR * Math.cos((lat * Math.PI) / 180)
  }

  it.each([[11.4, 47.2], [-122.4, 37.8], [170.1, -43.6], [18.9, 69.6], [0, 0]])('is right at %f, %f', (lon, lat) => {
    for (const height of [0, 3000]) {
      // Within centimeters up close, and far below a pixel (over 20 m there) 50 km away.
      expect(check(lon, lat, 0.01, 0.01, height)).toBeLessThan(0.05)
      expect(check(lon, lat, -0.3, -0.45, height)).toBeLessThan(5)
    }
  })

  it('maps the anchor into its level, also across the antimeridian', () => {
    const [u, v, su, sv] = levelTransform([0.25, 0.5, 0.5, 0.25], { x: 0.375, y: 0.625 })
    expect([u, v, su, sv]).toEqual([0.25, 0.5, 2, 4])
    // A block starting just west of the antimeridian, seen from just east of it.
    expect(levelTransform([0.96875, 0.5, 0.0625, 0.0625], { x: 0.015625, y: 0.5 })[0]).toBeCloseTo(0.75)
  })
})
