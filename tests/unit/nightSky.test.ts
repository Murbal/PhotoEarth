import { describe, expect, it } from 'vitest'
import {
  bvToRgb,
  directionToEcefPoint,
  eqjToFixedMatrix,
  eqjToHorizon,
  fixedToGalacticMatrix,
  milkyWayNeeded,
  mulMat3,
  mulMat3Vec,
  nakedEyePlanets,
  nextTargetTransit,
  nightSkyVisibility,
  raDecToEqj,
  SKY_TARGETS,
  skyTargetReadings,
  transposeMat3
} from '@renderer/lib/nightSky'
import { moonEarthFixed, moonPosition } from '@renderer/lib/moon'
import {
  BRIGHT_STARS,
  CONSTELLATION_SEGMENT_COUNT,
  CONSTELLATIONS,
  DEEP_SKY_OBJECTS,
  getConstellationSegments,
  getStarCatalog,
  STAR_COUNT
} from '@renderer/lib/starCatalog'
import { GALACTIC_CENTER_DEC_DEG, GALACTIC_CENTER_RA_HOURS, galacticCorePosition } from '@renderer/lib/milkyWay'
import { defaultSettings, NIGHT_SKY_BRIGHTNESS_RANGE, sanitizeSettings } from '@shared/settings'

const DEG = Math.PI / 180
const RAD2DEG = 180 / Math.PI

/** Projects an ECEF unit direction vector to geometric (no-refraction) azimuth & altitude at (lat, lon). */
function ecefToLocalAzAlt(ecef: readonly [number, number, number], latDeg: number, lonDeg: number): { azimuth: number; altitude: number } {
  const lat = latDeg * DEG
  const lon = lonDeg * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  // ENU basis in ECEF
  const east = -sinLon * ecef[0] + cosLon * ecef[1]
  const north = -sinLat * cosLon * ecef[0] - sinLat * sinLon * ecef[1] + cosLat * ecef[2]
  const up = cosLat * cosLon * ecef[0] + cosLat * sinLon * ecef[1] + sinLat * ecef[2]
  const azimuth = ((Math.atan2(east, north) * RAD2DEG) % 360 + 360) % 360
  const altitude = Math.asin(Math.max(-1, Math.min(1, up))) * RAD2DEG
  return { azimuth, altitude }
}

describe('star catalog & constellations', () => {
  it('decodes all Hipparcos stars as normalized J2000 vectors sorted brightest first', () => {
    const stars = getStarCatalog()
    expect(stars.count).toBe(STAR_COUNT)
    expect(stars.count).toBeGreaterThan(5000)
    // Brightest star is Sirius (Vmag ≈ -1.45)
    expect(stars.mag[0]).toBeLessThan(-1.3)
    expect(stars.mag[0]).toBeGreaterThan(-1.6)
    // Sorted non-decreasing by magnitude
    for (let i = 1; i < stars.count; i++) {
      expect(stars.mag[i]).toBeGreaterThanOrEqual(stars.mag[i - 1] - 1e-6)
    }
    // Sample unit vector lengths
    for (const idx of [0, 10, 100, 1000, stars.count - 1]) {
      const len = Math.hypot(stars.dirEqj[idx * 3], stars.dirEqj[idx * 3 + 1], stars.dirEqj[idx * 3 + 2])
      expect(len).toBeCloseTo(1, 5)
    }
  })

  it('includes Orion, Scorpius, Sagittarius, Cassiopeia, Crux and iconic stars/DSOs', () => {
    const segs = getConstellationSegments()
    expect(segs.length).toBe(CONSTELLATION_SEGMENT_COUNT)
    expect(segs.length).toBeGreaterThan(700)

    const ids = new Set(CONSTELLATIONS.map((c) => c.id))
    for (const id of ['Ori', 'Sco', 'Sgr', 'Cas', 'UMa', 'Cyg', 'Cru', 'Tau', 'And']) {
      expect(ids.has(id)).toBe(true)
    }

    const starNames = new Set(BRIGHT_STARS.map((s) => s.name))
    for (const name of ['Sirius', 'Betelgeuse', 'Rigel', 'Alnilam', 'Polaris', 'Antares', 'Vega', 'Deneb']) {
      expect(starNames.has(name)).toBe(true)
    }

    const dsoIds = new Set(DEEP_SKY_OBJECTS.map((d) => d.id))
    for (const id of ['sgr-a', 'm42', 'm31', 'm45', 'lmc', 'smc', 'carina']) {
      expect(dsoIds.has(id)).toBe(true)
    }
  })
})

describe('night sky coordinate frames', () => {
  const utc = Date.UTC(2026, 6, 15, 22, 30, 0) // Mid-July 2026, prime Northern Milky Way core evening

  it('eqjToFixedMatrix is a proper right-handed rotation (orthonormal, det = +1)', () => {
    const m = eqjToFixedMatrix(utc)
    const prod = mulMat3(m, transposeMat3(m))
    expect(prod[0]).toBeCloseTo(1, 10)
    expect(prod[4]).toBeCloseTo(1, 10)
    expect(prod[8]).toBeCloseTo(1, 10)
    expect(prod[1]).toBeCloseTo(0, 10)
    expect(prod[2]).toBeCloseTo(0, 10)
    expect(prod[5]).toBeCloseTo(0, 10)
    const det =
      m[0] * (m[4] * m[8] - m[5] * m[7]) -
      m[1] * (m[3] * m[8] - m[5] * m[6]) +
      m[2] * (m[3] * m[7] - m[4] * m[6])
    expect(det).toBeCloseTo(1, 10)
  })

  it('maps Sagittarius A* (Galactic Core) to Galactic (+1, 0, 0) after EQJ -> ECEF -> GAL roundtrip', () => {
    const eqjToFixed = eqjToFixedMatrix(utc)
    const fixedToGal = fixedToGalacticMatrix(utc)
    const sgrEqj = raDecToEqj(GALACTIC_CENTER_RA_HOURS * 15, GALACTIC_CENTER_DEC_DEG)
    const sgrFixed = mulMat3Vec(eqjToFixed, sgrEqj)
    const sgrGal = mulMat3Vec(fixedToGal, sgrFixed)
    // Sagittarius A* is within ~0.07° of IAU (l=0, b=0)
    expect(sgrGal[0]).toBeGreaterThan(0.99999)
    expect(Math.abs(sgrGal[1])).toBeLessThan(0.002)
    expect(Math.abs(sgrGal[2])).toBeLessThan(0.002)
  })

  it('aligns ECEF sky directions with topocentric Milky Way Core & Orion positions in both hemispheres', () => {
    const cases = [
      // Bernese Oberland (Northern summer evening — Galactic Core high in South)
      { utc: Date.UTC(2026, 6, 15, 22, 0, 0), lat: 46.5, lon: 7.9, ra: GALACTIC_CENTER_RA_HOURS * 15, dec: GALACTIC_CENTER_DEC_DEG },
      // Bernese Oberland (Winter night — Orion high in South)
      { utc: Date.UTC(2026, 0, 15, 21, 30, 0), lat: 46.5, lon: 7.9, ra: 84.0534, dec: -1.2019 },
      // Patagonia (Southern hemisphere — Crux & Core high overhead)
      { utc: Date.UTC(2026, 5, 15, 4, 0, 0), lat: -49.3, lon: -72.9, ra: 186.65, dec: -63.099 }
    ]
    for (const c of cases) {
      const m = eqjToFixedMatrix(c.utc)
      const ecef = mulMat3Vec(m, raDecToEqj(c.ra, c.dec))
      const geom = ecefToLocalAzAlt(ecef, c.lat, c.lon)
      const apparent = eqjToHorizon(c.ra, c.dec, c.utc, c.lat, c.lon)
      const dAz = Math.abs(((geom.azimuth - apparent.azimuth + 540) % 360) - 180)
      // Above 10° altitude, refraction is < 0.1° and azimuth matches to < 0.05°.
      expect(apparent.altitude).toBeGreaterThan(10)
      expect(dAz).toBeLessThan(0.05)
      expect(Math.abs(geom.altitude - apparent.altitude)).toBeLessThan(0.15)
    }

    // Core readout matches galacticCorePosition identically
    const coreA = eqjToHorizon(GALACTIC_CENTER_RA_HOURS * 15, GALACTIC_CENTER_DEC_DEG, utc, 46.5, 7.9)
    const coreB = galacticCorePosition(utc, 46.5, 7.9)
    expect(coreA.azimuth).toBeCloseTo(coreB.azimuth, 5)
    expect(coreA.altitude).toBeCloseTo(coreB.altitude, 5)
  })
})

describe('planets, star colors, visibility & sky targets', () => {
  it('computes all five naked-eye planets with valid unit vectors and realistic magnitudes', () => {
    const planets = nakedEyePlanets(Date.UTC(2026, 11, 20, 0, 0, 0))
    expect(planets.map((p) => p.id)).toEqual(['venus', 'jupiter', 'mars', 'saturn', 'mercury'])
    for (const p of planets) {
      expect(Math.hypot(p.dirEqj[0], p.dirEqj[1], p.dirEqj[2])).toBeCloseTo(1, 5)
      expect(Number.isFinite(p.mag)).toBe(true)
    }
    const venus = planets.find((p) => p.id === 'venus')!
    const jupiter = planets.find((p) => p.id === 'jupiter')!
    expect(venus.mag).toBeLessThan(-3)
    expect(jupiter.mag).toBeLessThan(-1.5)
  })

  it('produces blue-white colors for hot B-type stars and warm orange-red for cool M-type stars', () => {
    const rigel = bvToRgb(-0.03)
    const betelgeuse = bvToRgb(1.85)
    expect(rigel[2]).toBeGreaterThan(rigel[0])
    expect(betelgeuse[0]).toBeGreaterThan(betelgeuse[2])
  })

  it('fades night sky smoothly from daylight through twilight to astronomical night, and hides in flat lighting', () => {
    expect(nightSkyVisibility(10, false)).toEqual({ milkyWay: 0, stars: 0, guides: 0 })
    expect(nightSkyVisibility(-25, true)).toEqual({ milkyWay: 0, stars: 0, guides: 0 })

    const twilight = nightSkyVisibility(-8, false)
    expect(twilight.stars).toBeGreaterThan(0.5)
    expect(twilight.milkyWay).toBeGreaterThan(0.1)
    expect(twilight.milkyWay).toBeLessThan(0.9)

    expect(nightSkyVisibility(-18, false)).toEqual({ milkyWay: 1, stars: 1, guides: 1 })
  })

  it('computes live sky targets and finds upper culmination transit for Orion', () => {
    const startUtc = Date.UTC(2026, 0, 15, 16, 0, 0)
    const lat = 46.5
    const lon = 7.9
    const readings = skyTargetReadings(startUtc, lat, lon)
    expect(readings.length).toBe(SKY_TARGETS.length)

    const orion = SKY_TARGETS.find((t) => t.id === 'orion')!
    const transitUtc = nextTargetTransit(orion, startUtc, lat, lon)!
    expect(transitUtc).toBeGreaterThan(startUtc)
    expect(transitUtc - startUtc).toBeLessThan(86_400_000)

    const atTransit = eqjToHorizon(orion.ra!, orion.dec!, transitUtc, lat, lon)
    // Upper transit of Orion (Dec -1.2°) from 46.5°N is due South (180°) at ~42.3° altitude.
    expect(Math.abs(atTransit.azimuth - 180)).toBeLessThan(2)
    expect(atTransit.altitude).toBeCloseTo(90 - (lat - orion.dec!), 0)
  })

  it('goes on to the following transit when called again from one', () => {
    const lat = 46.5
    const lon = 7.9
    for (const target of SKY_TARGETS) {
      let t = nextTargetTransit(target, Date.UTC(2026, 0, 15, 16, 0, 0), lat, lon)!
      for (let i = 0; i < 40; i++) {
        // The clock can come back a little early or late from local minutes of the day.
        const next = nextTargetTransit(target, t + ((i % 3) - 1) * 500, lat, lon)!
        expect((next - t) / 3_600_000, `${target.id} #${i}`).toBeGreaterThan(23.8)
        expect((next - t) / 3_600_000, `${target.id} #${i}`).toBeLessThan(24.2)
        t = next
      }
    }
  })

  it('aligns topocentric Moon ECEF direction from camera with moonPosition parallax', () => {
    const utc = Date.UTC(2026, 6, 28, 22, 0, 0)
    const lat = 46.5
    const lon = 7.9
    const rEarth = 6_371_000
    const latRad = lat * DEG
    const lonRad = lon * DEG
    const observerEcef: [number, number, number] = [
      rEarth * Math.cos(latRad) * Math.cos(lonRad),
      rEarth * Math.cos(latRad) * Math.sin(lonRad),
      rEarth * Math.sin(latRad)
    ]
    const moonDir = directionToEcefPoint(moonEarthFixed(utc), observerEcef)
    expect(Math.hypot(moonDir[0], moonDir[1], moonDir[2])).toBeCloseTo(1, 6)
    const geom = ecefToLocalAzAlt(moonDir, lat, lon)
    const apparent = moonPosition(utc, lat, lon)
    const dAz = Math.abs(((geom.azimuth - apparent.azimuth + 540) % 360) - 180)
    expect(dAz).toBeLessThan(0.1)
    // Refraction shifts altitude slightly near the horizon; geometric & apparent stay close.
    expect(Math.abs(geom.altitude - apparent.altitude)).toBeLessThan(0.6)
  })

  it('sanitizes nightSky settings with defaults and clamped brightness', () => {
    const defaults = defaultSettings().nightSky
    expect(defaults).toEqual({ enabled: true, constellations: true, labels: true, moonLabel: true, brightness: 1.25 })

    const clean = sanitizeSettings({ nightSky: { enabled: false, constellations: false, labels: true, moonLabel: false, brightness: 99 } })
    expect(clean.nightSky).toEqual({
      enabled: false,
      constellations: false,
      labels: true,
      moonLabel: false,
      brightness: NIGHT_SKY_BRIGHTNESS_RANGE.max
    })

    const missing = sanitizeSettings({})
    expect(missing.nightSky).toEqual(defaults)
  })
})

describe('milkyWayNeeded', () => {
  it('is false by day and with flat lighting, and true before the Milky Way can be seen', () => {
    expect(milkyWayNeeded(45, false)).toBe(false)
    expect(milkyWayNeeded(-30, true)).toBe(false)
    for (let altitude = 20; altitude >= -90; altitude -= 0.25) {
      if (nightSkyVisibility(altitude, false).milkyWay > 0) expect(milkyWayNeeded(altitude + 2.5, false), `${altitude}`).toBe(true)
    }
  })
})
