// Night sky ephemeris, coordinate transforms (EQJ <-> ECEF <-> Galactic), live planets,
// star blackbody colors and curated astrophotography sky targets (pure, no Cesium).

import {
  Body,
  Equator,
  GeoVector,
  Horizon,
  HorizonFromVector,
  Illumination,
  MakeTime,
  Observer,
  RotateVector,
  Rotation_EQJ_EQD,
  Rotation_EQJ_HOR,
  Rotation_GAL_EQJ,
  SearchHourAngle,
  SiderealTime,
  Vector
} from 'astronomy-engine'
import type { HorizonPosition } from './celestial'

const DEG = Math.PI / 180
const norm360 = (deg: number): number => ((deg % 360) + 360) % 360
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** 3×3 matrix stored in row-major order: [r0c0, r0c1, r0c2, r1c0, r1c1, r1c2, r2c0, r2c1, r2c2]. */
export type Mat3RowMajor = [number, number, number, number, number, number, number, number, number]

/**
 * Constant IAU 1958 EQJ -> Galactic rotation (row-major).
 * Note: astronomy-engine stores RotationMatrix.rot column-major (`rot[col][row]`), so
 * `rot` flattened directly is the transpose of GAL->EQJ, i.e., row-major EQJ->GAL.
 */
const GAL_TO_EQJ = Rotation_GAL_EQJ().rot
export const EQJ_TO_GAL: Mat3RowMajor = [
  GAL_TO_EQJ[0][0], GAL_TO_EQJ[0][1], GAL_TO_EQJ[0][2],
  GAL_TO_EQJ[1][0], GAL_TO_EQJ[1][1], GAL_TO_EQJ[1][2],
  GAL_TO_EQJ[2][0], GAL_TO_EQJ[2][1], GAL_TO_EQJ[2][2]
]

/** Converts J2000 right ascension (deg) and declination (deg) to a unit EQJ vector. */
export function raDecToEqj(raDeg: number, decDeg: number): [number, number, number] {
  const ra = raDeg * DEG
  const dec = decDeg * DEG
  const cosD = Math.cos(dec)
  return [cosD * Math.cos(ra), cosD * Math.sin(ra), Math.sin(dec)]
}

/** Multiplies a row-major 3×3 matrix by a 3-vector. */
export function mulMat3Vec(m: Mat3RowMajor, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
  ]
}

/** Multiplies two row-major 3×3 matrices: A * B. */
export function mulMat3(a: Mat3RowMajor, b: Mat3RowMajor): Mat3RowMajor {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
  ]
}

/** Transposes a row-major 3×3 matrix (inverse for orthogonal rotations). */
export function transposeMat3(m: Mat3RowMajor): Mat3RowMajor {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]
}

/**
 * Unit ECEF direction vector from a camera position (ECEF meters) toward a target point
 * (ECEF meters), preserving exact topocentric parallax for nearby bodies like the Moon.
 */
export function directionToEcefPoint(
  targetEcef: readonly [number, number, number],
  cameraEcef: readonly [number, number, number]
): [number, number, number] {
  const dx = targetEcef[0] - cameraEcef[0]
  const dy = targetEcef[1] - cameraEcef[1]
  const dz = targetEcef[2] - cameraEcef[2]
  const len = Math.hypot(dx, dy, dz) || 1
  return [dx / len, dy / len, dz / len]
}

/**
 * Exact 3×3 rotation matrix from J2000 Mean Equatorial (EQJ) to Earth-Centered Earth-Fixed
 * (ECEF) at `utcMs`: applies IAU precession & nutation (EQJ -> EQD) followed by Greenwich
 * Apparent Sidereal Time (matches `moonEarthFixed` in `moon.ts` to arcsecond precision).
 */
export function eqjToFixedMatrix(utcMs: number): Mat3RowMajor {
  const time = MakeTime(new Date(utcMs))
  // astronomy-engine stores RotationMatrix.rot column-major: r[col][row].
  const r = Rotation_EQJ_EQD(time).rot
  const theta = SiderealTime(time) * 15 * DEG
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  // Row-major EQJ->EQD rows are r0 = [r[0][0], r[1][0], r[2][0]], r1 = [r[0][1], r[1][1], r[2][1]], r2 = [r[0][2], r[1][2], r[2][2]].
  // Left-multiply by Rz(-theta):
  // x_fixed =  c * x_eqd + s * y_eqd
  // y_fixed = -s * x_eqd + c * y_eqd
  // z_fixed =  z_eqd
  return [
    c * r[0][0] + s * r[0][1],
    c * r[1][0] + s * r[1][1],
    c * r[2][0] + s * r[2][1],
    -s * r[0][0] + c * r[0][1],
    -s * r[1][0] + c * r[1][1],
    -s * r[2][0] + c * r[2][1],
    r[0][2],
    r[1][2],
    r[2][2]
  ]
}

/**
 * Exact 3×3 rotation matrix from Earth-Centered Earth-Fixed (ECEF) to IAU 1958 Galactic
 * coordinates at `utcMs`: `v_gal = M * v_ecef`, where `+X` points toward Sagittarius A*
 * (`l = 0°, b = 0°`) and `+Z` toward the North Galactic Pole (`b = +90°`).
 */
export function fixedToGalacticMatrix(utcMs: number): Mat3RowMajor {
  return mulMat3(EQJ_TO_GAL, transposeMat3(eqjToFixedMatrix(utcMs)))
}

/** Apparent (refraction-corrected) topocentric azimuth and altitude of a J2000 (RA, Dec) point. */
export function eqjToHorizon(raDeg: number, decDeg: number, utcMs: number, latitude: number, longitude: number): HorizonPosition {
  const time = MakeTime(new Date(utcMs))
  const observer = new Observer(latitude, longitude, 0)
  const rot = Rotation_EQJ_HOR(time, observer)
  const [x, y, z] = raDecToEqj(raDeg, decDeg)
  const hor = HorizonFromVector(RotateVector(rot, new Vector(x, y, z, time)), 'normal')
  return { azimuth: norm360(hor.lon), altitude: hor.lat }
}

// ───────────────────────────── Planets ─────────────────────────────

export type PlanetId = 'mercury' | 'venus' | 'mars' | 'jupiter' | 'saturn'

export interface PlanetInfo {
  readonly id: PlanetId
  readonly name: string
  readonly body: Body
  /** Subtle authentic sRGB tint, 0–1. */
  readonly color: readonly [number, number, number]
}

export const NAKED_EYE_PLANETS: readonly PlanetInfo[] = [
  { id: 'venus', name: 'Venus', body: Body.Venus, color: [1.0, 0.97, 0.88] },
  { id: 'jupiter', name: 'Jupiter', body: Body.Jupiter, color: [1.0, 0.94, 0.82] },
  { id: 'mars', name: 'Mars', body: Body.Mars, color: [1.0, 0.67, 0.48] },
  { id: 'saturn', name: 'Saturn', body: Body.Saturn, color: [0.98, 0.9, 0.7] },
  { id: 'mercury', name: 'Mercury', body: Body.Mercury, color: [0.88, 0.9, 0.96] }
]

export interface PlanetSkyState {
  readonly id: PlanetId
  readonly name: string
  /** Geocentric aberration-corrected J2000 unit vector. */
  readonly dirEqj: readonly [number, number, number]
  /** Live apparent visual magnitude. */
  readonly mag: number
  readonly color: readonly [number, number, number]
}

/** Computes live J2000 directions and apparent magnitudes for all five naked-eye planets. */
export function nakedEyePlanets(utcMs: number): PlanetSkyState[] {
  const time = MakeTime(new Date(utcMs))
  return NAKED_EYE_PLANETS.map((p) => {
    const v = GeoVector(p.body, time, true)
    const len = Math.hypot(v.x, v.y, v.z) || 1
    const illum = Illumination(p.body, time)
    return {
      id: p.id,
      name: p.name,
      dirEqj: [v.x / len, v.y / len, v.z / len] as const,
      mag: illum.mag,
      color: p.color
    }
  })
}

/** Topocentric apparent azimuth & altitude of a planet. */
export function planetHorizon(body: Body, utcMs: number, latitude: number, longitude: number): HorizonPosition {
  const date = new Date(utcMs)
  const observer = new Observer(latitude, longitude, 0)
  const eq = Equator(body, date, observer, true, true)
  const hor = Horizon(date, observer, eq.ra, eq.dec, 'normal')
  return { azimuth: norm360(hor.azimuth), altitude: hor.altitude }
}

// ───────────────────────────── Star Colors ─────────────────────────────

/**
 * Converts a star's Johnson B−V color index to a physically grounded, gently saturated sRGB
 * color tuple in [0, 1] using Ballesteros' effective-temperature formula + Planckian fit.
 */
export function bvToRgb(bv: number): [number, number, number] {
  const c = clamp(bv, -0.4, 2.0)
  // Ballesteros (2012) effective temperature (Kelvin)
  const t = 4600 * (1 / (0.92 * c + 1.7) + 1 / (0.92 * c + 0.62))
  // Smooth Tanner Helland / CIE-fitted RGB from Kelvin, gently desaturated for natural look
  const temp = t / 100
  let r: number
  let g: number
  let b: number
  if (temp <= 66) {
    r = 255
    g = clamp(99.4708025861 * Math.log(Math.max(1, temp)) - 161.1195681661, 0, 255)
    b = temp <= 19 ? 0 : clamp(138.5177312231 * Math.log(temp - 10) - 305.0447927307, 0, 255)
  } else {
    r = clamp(329.698727446 * Math.pow(temp - 60, -0.1332047592), 0, 255)
    g = clamp(288.1221695283 * Math.pow(temp - 60, -0.0755148492), 0, 255)
    b = 255
  }
  // Blend 25% toward white so colors read as realistic star tints rather than neon dots.
  const mix = (ch: number) => 0.25 + 0.75 * (ch / 255)
  return [mix(r), mix(g), mix(b)]
}

// ───────────────────────────── Twilight & Visibility ─────────────────────────────

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

export interface NightSkyVisibility {
  /** Milky Way background band opacity (0–1): emerges through nautical -> astronomical twilight. */
  milkyWay: number
  /** Starfield & planet sprite visibility (0–1): brightest stars emerge in civil/nautical twilight. */
  stars: number
  /** Constellation lines & sky labels opacity (0–1): emerges cleanly as dusk deepens. */
  guides: number
}

/**
 * Computes natural visibility factors for the 3D night sky from the sun's altitude.
 * Flat lighting renders Cesium's unlit daytime atmosphere, so night overlays hide there.
 */
export function nightSkyVisibility(sunAltitudeDeg: number, flatLighting: boolean): NightSkyVisibility {
  if (flatLighting) return { milkyWay: 0, stars: 0, guides: 0 }
  return {
    milkyWay: smoothstep(-3, -15, sunAltitudeDeg),
    stars: smoothstep(0.5, -10, sunAltitudeDeg),
    guides: smoothstep(-1, -11, sunAltitudeDeg)
  }
}

/**
 * Whether the Milky Way map should be loaded: from sunset on, 3° before the Milky Way starts to
 * fade in, so it is there in time also when the time is playing.
 */
export function milkyWayNeeded(sunAltitudeDeg: number, flatLighting: boolean): boolean {
  return !flatLighting && sunAltitudeDeg < 0
}

// ───────────────────────────── Curated Sky Targets ─────────────────────────────

export type SkyTargetCategory = 'milky-way' | 'constellation' | 'dso' | 'pole' | 'planet'

export interface SkyTargetDef {
  readonly id: string
  readonly name: string
  readonly shortName: string
  readonly category: SkyTargetCategory
  /** Fixed J2000 coordinates (omitted for moving planets). */
  readonly ra?: number
  readonly dec?: number
  /** Planet body (for moving planets). */
  readonly planet?: Body
  /** Show as a subtle sky landmark on the Horizon Panorama chart when Milky Way is on. */
  readonly showOnHorizon?: boolean
}

export const SKY_TARGETS: readonly SkyTargetDef[] = [
  { id: 'galactic-core', name: 'Galactic Core', shortName: 'Core', category: 'milky-way', ra: 266.4168, dec: -29.0078 },
  { id: 'orion', name: 'Orion (Belt & M42)', shortName: 'Orion', category: 'constellation', ra: 84.0534, dec: -1.2019, showOnHorizon: true },
  { id: 'm31', name: 'Andromeda (M31)', shortName: 'M31', category: 'dso', ra: 10.6847, dec: 41.2687, showOnHorizon: true },
  { id: 'm45', name: 'Pleiades (M45)', shortName: 'Pleiades', category: 'dso', ra: 56.8712, dec: 24.1051, showOnHorizon: true },
  { id: 'rho-oph', name: 'Rho Ophiuchi', shortName: 'Rho Oph', category: 'dso', ra: 246.396, dec: -23.447 },
  { id: 'cygnus', name: 'Cygnus (Summer MW)', shortName: 'Cygnus', category: 'constellation', ra: 305.557, dec: 40.2567 },
  { id: 'cassiopeia', name: 'Cassiopeia', shortName: 'Cas', category: 'constellation', ra: 14.177, dec: 60.717 },
  { id: 'scorpius', name: 'Scorpius (Antares)', shortName: 'Scorpius', category: 'constellation', ra: 247.352, dec: -26.432 },
  { id: 'ursa-major', name: 'Big Dipper', shortName: 'Big Dipper', category: 'constellation', ra: 183.856, dec: 57.033 },
  { id: 'crux', name: 'Southern Cross (Crux)', shortName: 'Crux', category: 'constellation', ra: 186.65, dec: -63.099, showOnHorizon: true },
  { id: 'carina', name: 'Carina Nebula', shortName: 'Carina', category: 'dso', ra: 161.265, dec: -59.868 },
  { id: 'lmc', name: 'Large Magellanic Cloud', shortName: 'LMC', category: 'dso', ra: 80.894, dec: -69.756 },
  { id: 'polaris', name: 'Polaris (NCP)', shortName: 'Polaris', category: 'pole', ra: 37.9546, dec: 89.2641, showOnHorizon: true },
  { id: 'jupiter', name: 'Jupiter', shortName: 'Jupiter', category: 'planet', planet: Body.Jupiter },
  { id: 'saturn', name: 'Saturn', shortName: 'Saturn', category: 'planet', planet: Body.Saturn },
  { id: 'venus', name: 'Venus', shortName: 'Venus', category: 'planet', planet: Body.Venus },
  { id: 'mars', name: 'Mars', shortName: 'Mars', category: 'planet', planet: Body.Mars }
]

export interface SkyTargetReading extends SkyTargetDef, HorizonPosition {
  readonly mag?: number
}

/** Computes live apparent azimuth and altitude for all curated sky targets at one instant & place. */
export function skyTargetReadings(utcMs: number, latitude: number, longitude: number): SkyTargetReading[] {
  const time = MakeTime(new Date(utcMs))
  const observer = new Observer(latitude, longitude, 0)
  const eqjToHor = Rotation_EQJ_HOR(time, observer)
  return SKY_TARGETS.map((t) => {
    if (t.planet) {
      const pos = planetHorizon(t.planet, utcMs, latitude, longitude)
      const mag = Illumination(t.planet, time).mag
      return { ...t, ...pos, mag }
    }
    const [x, y, z] = raDecToEqj(t.ra!, t.dec!)
    const hor = HorizonFromVector(RotateVector(eqjToHor, new Vector(x, y, z, time)), 'normal')
    return { ...t, azimuth: norm360(hor.lon), altitude: hor.lat }
  })
}

/** A transit this close counts as the one we are at: transit times are only good to about a minute. */
const TRANSIT_MARGIN_MS = 60_000

/** Finds the next upper culmination (highest point in the sky) of a fixed J2000 target or planet after `utcMs`. */
export function nextTargetTransit(target: SkyTargetDef, utcMs: number, latitude: number, longitude: number): number | null {
  const observer = new Observer(latitude, longitude, 0)
  const from = new Date(utcMs + TRANSIT_MARGIN_MS)
  if (target.planet) {
    return SearchHourAngle(target.planet, observer, 0, from, +1).time.date.getTime()
  }
  if (target.ra === undefined || target.dec === undefined) return null
  // Analytical LST transit: upper culmination occurs when Local Apparent Sidereal Time == RA.
  // Accurate to ~1 minute (more than enough for jumping the clock, without mutating DefineStar slots).
  const time = MakeTime(from)
  const lstDeg = norm360(SiderealTime(time) * 15 + longitude)
  const deltaDeg = norm360(target.ra - lstDeg)
  // Sidereal day = 86164.0905 s
  const msToTransit = (deltaDeg / 360) * 86_164_090.5
  return Math.round(from.getTime() + msToTransit)
}
