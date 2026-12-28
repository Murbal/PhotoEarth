// Viewshed analysis overlay (pure, no Cesium): line-of-sight visibility from a selected target
// point across nested local tangent-plane height grids (lib/terrainShadow.ts). Keep the ray
// marching and receiver math in lockstep with engine/viewshed/shaders.ts.
//
// In the local tangent-plane frame centered on the target O = (0, 0) at ellipsoidal height zT,
// an intermediate terrain sample Q at distance s has apparent slope from O:
//   slope(s) = (H(Q) - zT) / s - c * s,   where c = (1 - k) / (2 * R)
// accounting for Earth curvature (Gaussian radius R) and terrestrial refraction (k = 0.13).
// For a surrounding point P at horizontal distance D from O, the minimum ellipsoidal height at P
// that clears every intermediate terrain sample along O -> P is:
//   zMin(P) = zT + D * maxSlope(O -> P) + c * D^2
// A viewer at P with ellipsoidal height H(P) + viewerOffset sees the target iff
//   H(P) + viewerOffset >= zMin(P)
// This relation is symmetric between target and viewer: bulge(s, D) = c * s * (D - s).
//
// A target can also be an area, such as a mountain face: sample points spread over it are traced
// one by one, each as above but from its own position. A viewer sees the area iff it sees any
// sample (the lowest zMin), and the share of samples it sees is how much of the area is in view.

import type { Units } from '@shared/types'
import {
  EARTH_RADIUS,
  heightAt,
  levelCell,
  MAX_RESOLUTION,
  REFRACTION_K,
  smoothstep,
  TOP_STEP,
  type ShadowLevel
} from './terrainShadow'

/** Three nested square grids centered on the viewshed target (fine -> coarse). */
export const VIEWSHED_LEVEL_COUNT = 3
/**
 * Half-width of each nested level as a fraction of the analysis radius. The outermost level
 * extends 12 % past the radius so bilinear lookups and level-edge fades never clip the circle
 * even at the Low quality resolution (256 cells).
 */
export const VIEWSHED_LEVEL_RATIOS = [0.18, 0.48, 1.12] as const
/** Ray-march step parameters, kept in lockstep with engine/viewshed/shaders.ts. */
export const VIEWSHED_STEP_CELL = 0.75
export const VIEWSHED_STEP_GROWTH = 0.004
export const VIEWSHED_MAX_STEPS = 768
/** Clamp zMin above the highest terrain so 16-bit precision stays tight around real heights. */
export const VIEWSHED_HEIGHT_CAP = 1000
/** Minimum distance from the target before occlusion starts (avoids target-cell noise). */
export const VIEWSHED_MIN_NEAR = 15
/** Receiver tolerances (kept tight so Earth curvature and subtle ridgelines stay accurate). */
export const VIEWSHED_RECEIVER_BIAS = 0.5
export const VIEWSHED_RECEIVER_BIAS_PER_CELL = 0.005
export const VIEWSHED_SOFT_MIN = 0.5
export const VIEWSHED_SOFT_PER_CELL = 0.008
/** Cross-fade width between nested viewshed levels, in texels. */
export const VIEWSHED_BLEND_TEXELS = 8

/** Points traced on an area target. Each costs one GPU pass per level. */
export const VIEWSHED_AREA_SAMPLES = 24
/** Farthest an area target may reach from its center, meters: well inside the smallest radius. */
export const VIEWSHED_AREA_MAX_REACH = 2500

/** Analysis radius presets, meters. */
export const VIEWSHED_RADII = [5000, 15000, 30000, 50000] as const

const DEG = 180 / Math.PI
const METERS_PER_MILE = 1609.344

export interface ViewshedTop {
  /** Minimum ellipsoidal height (meters) at the cell with unobstructed line of sight to target. */
  zMin: number
  /** Horizontal distance from the cell back to the controlling occluder, meters (0 if none). */
  occluderDistance: number
}

/** A point in the local frame: meters east and north, and its ellipsoidal height. */
export interface ViewshedPoint {
  x: number
  y: number
  height: number
}

export interface ViewshedStats {
  /** Visible terrain area within the analysis circle, m^2. */
  visibleAreaM2: number
  /** Total analyzed circular area, m^2. */
  totalAreaM2: number
  /** Fraction of the analysis circle visible (0..1). */
  visibleFraction: number
}

export interface ViewshedPointCheck {
  /** True when the inspected point (with viewerOffset) has unobstructed line of sight to target. */
  visible: boolean
  /** Horizontal distance from the point to the target, meters. */
  distance: number
  /** Compass bearing from the point toward the target, degrees [0, 360). */
  bearingToTarget: number
  /** Apparent elevation angle from the point's viewer eye toward the target, degrees. */
  pitchToTarget: number
  /** Vertical clearance above (positive) or below (negative) the line of sight, meters. */
  clearanceM: number
  /** True when the point lies outside the analysis radius. */
  outsideRadius: boolean
  /** How much of an area target is in view (0..1); null for a point target. */
  share: number | null
}

/** Curvature-and-refraction drop coefficient: apparent drop is c * d^2. */
export const curvatureDrop = (radius = EARTH_RADIUS): number => (1 - REFRACTION_K) / (2 * radius)

/** Half-widths (meters) of the three nested grids for an analysis radius. */
export function viewshedLevelHalves(radius: number): [number, number, number] {
  return [
    Math.round(radius * VIEWSHED_LEVEL_RATIOS[0]),
    Math.round(radius * VIEWSHED_LEVEL_RATIOS[1]),
    Math.round(radius * VIEWSHED_LEVEL_RATIOS[2])
  ]
}

/** Cells per side for each viewshed level at a quality resolution. */
export function viewshedLevelResolutions(resolution: number): [number, number, number] {
  const n = Math.max(64, Math.min(MAX_RESOLUTION, Math.round(resolution)))
  return [n, n, n]
}

/** Distance from the target point at (x, y) below which intermediate samples are skipped. */
export function viewshedNearLimit(levels: readonly (ShadowLevel | null)[], x = 0, y = 0): number {
  return Math.max(VIEWSHED_MIN_NEAR, heightAt(levels, x, y)?.cell ?? 0)
}

/** Whether (x, y) is inside a closed outline. Mirrored by `pe_vs_inOutline` in the GPU pass. */
export function insideOutline(outline: readonly { x: number; y: number }[], x: number, y: number): boolean {
  let odd = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const p = outline[i]
    const q = outline[j]
    if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) odd = !odd
  }
  return odd
}

/**
 * Spreads up to `count` points evenly over the area outlined by `corners`. They are spaced in the
 * plane that fits the corners best rather than on the map, where a steep face has hardly any
 * width. Empty when the outline encloses nothing (corners in a line).
 */
export function viewshedAreaSamples(corners: readonly ViewshedPoint[], count = VIEWSHED_AREA_SAMPLES): ViewshedPoint[] {
  const m = corners.length
  if (m < 3) return []
  const o = { x: 0, y: 0, height: 0 }
  for (const p of corners) {
    o.x += p.x / m
    o.y += p.y / m
    o.height += p.height / m
  }
  // Newell's method: the summed cross products give the plane's normal and twice the area.
  let nx = 0
  let ny = 0
  let nz = 0
  for (let i = 0; i < m; i++) {
    const a = corners[i]
    const b = corners[(i + 1) % m]
    const ax = a.x - o.x, ay = a.y - o.y, az = a.height - o.height
    const bx = b.x - o.x, by = b.y - o.y, bz = b.height - o.height
    nx += ay * bz - az * by
    ny += az * bx - ax * bz
    nz += ax * by - ay * bx
  }
  const length = Math.hypot(nx, ny, nz)
  if (!(length > 2)) return []
  nx /= length
  ny /= length
  nz /= length
  // Plane axes: u level, v up the slope (east and north for a level area).
  const level = Math.hypot(nx, ny)
  const u = level > 1e-3 ? { x: -ny / level, y: nx / level, z: 0 } : { x: 1, y: 0, z: 0 }
  const v = { x: ny * u.z - nz * u.y, y: nz * u.x - nx * u.z, z: nx * u.y - ny * u.x }
  const flat = corners.map((p) => {
    const dx = p.x - o.x, dy = p.y - o.y, dz = p.height - o.height
    return { x: dx * u.x + dy * u.y + dz * u.z, y: dx * v.x + dy * v.y + dz * v.z }
  })
  const minA = Math.min(...flat.map((p) => p.x)), maxA = Math.max(...flat.map((p) => p.x))
  const minB = Math.min(...flat.map((p) => p.y)), maxB = Math.max(...flat.map((p) => p.y))
  // Tighten a grid until it would put more than `count` points inside the outline.
  let best: ViewshedPoint[] = []
  for (let spacing = 1.4 * Math.sqrt(length / 2 / count), i = 0; i < 40; i++, spacing *= 0.95) {
    const cols = Math.max(1, Math.round((maxA - minA) / spacing))
    const rows = Math.max(1, Math.round((maxB - minB) / spacing))
    const points: ViewshedPoint[] = []
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) {
        const a = minA + ((k + 0.5) / cols) * (maxA - minA)
        const b = minB + ((r + 0.5) / rows) * (maxB - minB)
        if (insideOutline(flat, a, b)) points.push({ x: o.x + a * u.x + b * v.x, y: o.y + a * u.y + b * v.y, height: o.height + a * u.z + b * v.z })
      }
    }
    if (points.length > count) break
    if (points.length > best.length) best = points
  }
  return best.length > 0 ? best : [o]
}

/** Concentric distance ring spacing (meters) suited to the analysis radius and unit system. */
export function viewshedRingInterval(radius: number, units: Units): number {
  if (units === 'imperial') {
    const miles = radius / METERS_PER_MILE
    if (miles <= 4) return METERS_PER_MILE
    if (miles <= 12) return 2 * METERS_PER_MILE
    if (miles <= 25) return 5 * METERS_PER_MILE
    return 10 * METERS_PER_MILE
  }
  if (radius <= 6000) return 1000
  if (radius <= 20000) return 5000
  return 10000
}

/**
 * Marches from the target at `origin` (default (0, 0)) toward cell (px, py) through the nested height levels and
 * returns the minimum visible ellipsoidal height `zMin` at (px, py), plus the distance from
 * (px, py) to the controlling occluder. CPU mirror of one sample in `VIEWSHED_COMPUTE_FS`.
 */
export function viewshedTop(
  levels: readonly (ShadowLevel | null)[],
  px: number,
  py: number,
  targetHeight: number,
  targetCell: number,
  opts: { radius?: number; maxRadius: number; maxHeight: number; nearLimit?: number; origin?: { x: number; y: number } }
): ViewshedTop {
  const ox = opts.origin?.x ?? 0
  const oy = opts.origin?.y ?? 0
  const dist = Math.hypot(px - ox, py - oy)
  const nearLimit = opts.nearLimit ?? viewshedNearLimit(levels, ox, oy)
  if (!(dist > nearLimit && Math.hypot(px, py) <= opts.maxRadius + 2 * targetCell)) {
    return { zMin: Number.NEGATIVE_INFINITY, occluderDistance: 0 }
  }
  const ux = (px - ox) / dist
  const uy = (py - oy) / dist
  const c = curvatureDrop(opts.radius ?? EARTH_RADIUS)
  const sEnd = dist - 0.5 * targetCell
  const maxH = opts.maxHeight
  const sStar = maxH < targetHeight ? Math.sqrt((targetHeight - maxH) / c) : 0
  const maxCap = maxH + VIEWSHED_HEIGHT_CAP
  let bestSlope = Number.NEGATIVE_INFINITY
  let bestS = 0
  let s = nearLimit
  for (let i = 0; i < VIEWSHED_MAX_STEPS; i++) {
    if (s >= sEnd) break
    const sample = heightAt(levels, ox + ux * s, oy + uy * s)
    if (!sample) break
    const slope = (sample.height - targetHeight) / s - s * c
    if (slope > bestSlope) {
      bestSlope = slope
      bestS = s
    }
    if (s > sStar && (maxH - targetHeight) / s - s * c < bestSlope) break
    if (targetHeight + dist * bestSlope + dist * dist * c > maxCap) break
    s += Math.max(sample.cell * VIEWSHED_STEP_CELL, s * VIEWSHED_STEP_GROWTH)
  }
  if (!Number.isFinite(bestSlope)) {
    return { zMin: Number.NEGATIVE_INFINITY, occluderDistance: 0 }
  }
  return {
    zMin: Math.min(maxCap, targetHeight + dist * bestSlope + dist * dist * c),
    occluderDistance: Math.max(0, dist - bestS)
  }
}

/** 16-bit fixed-point encodings (RGBA8) of zMin and the share of the target in view (0..1). */
export function encodeViewshed(zMin: number, share: number, base: number): [number, number, number, number] {
  const t = Number.isFinite(zMin) ? Math.min(65535, Math.max(0, Math.floor((zMin - base) / TOP_STEP + 0.5))) : 0
  const q = Math.min(65535, Math.max(0, Math.floor(share * 65535 + 0.5)))
  return [t >> 8, t & 255, q >> 8, q & 255]
}

export function decodeViewshed(r: number, g: number, b: number, a: number, base: number): { zMin: number; share: number } {
  return { zMin: base + (r * 256 + g) * TOP_STEP, share: (b * 256 + a) / 65535 }
}

/**
 * Visibility (0..1) of the target from a receiver at ellipsoidal height `viewerHeight`
 * (ground + viewerOffset) inside a cell of width `cell`. Mirrors `pe_vs_levelVisibility`.
 */
export function viewshedReceiverVisibility(v: Pick<ViewshedTop, 'zMin'>, viewerHeight: number, cell: number): number {
  const soft = VIEWSHED_SOFT_MIN + VIEWSHED_SOFT_PER_CELL * cell
  const bias = VIEWSHED_RECEIVER_BIAS + VIEWSHED_RECEIVER_BIAS_PER_CELL * cell
  return smoothstep(v.zMin - soft, v.zMin + soft, viewerHeight + bias)
}

/**
 * Cached radial sweep used to compute coverage statistics on the CPU without any GPU readback.
 * Re-evaluating `viewshedCoverageStats` after changing `viewerOffset` takes < 0.2 ms.
 */
export interface ViewshedRadialProfile {
  /** Number of azimuth rays. */
  rays: number
  /** Per-sample sector area weight (m^2). */
  area: Float32Array
  /** Ground ellipsoidal height at each sample (m). */
  ground: Float32Array
  /** Minimum visible ellipsoidal height at each sample (m). */
  zMin: Float32Array
  /** Receiver bias at each sample (m). */
  bias: Float32Array
  /** Number of valid samples stored in the typed arrays. */
  count: number
  /** Analysis radius (m). */
  maxRadius: number
}

/**
 * Sweeps `rays` radial lines outward from the target to `maxRadius`, maintaining a running
 * maximum apparent slope along each ray. Runs in ~2 ms on the CPU and avoids GPU readbacks.
 * `requiredHeight` replaces the target at (0, 0) as the source of `zMin` (area targets).
 */
export function computeViewshedProfile(
  levels: readonly (ShadowLevel | null)[],
  targetHeight: number,
  maxRadius: number,
  opts: { radius?: number; rays?: number; requiredHeight?: (x: number, y: number) => number } = {}
): ViewshedRadialProfile {
  const rays = opts.rays ?? 240
  const present = levels.filter((l): l is ShadowLevel => l !== null)
  if (present.length === 0 || maxRadius <= 0) {
    return {
      rays,
      area: new Float32Array(0),
      ground: new Float32Array(0),
      zMin: new Float32Array(0),
      bias: new Float32Array(0),
      count: 0,
      maxRadius
    }
  }
  const c = curvatureDrop(opts.radius ?? EARTH_RADIUS)
  const nearLimit = viewshedNearLimit(present)
  const dTheta = (2 * Math.PI) / rays

  // Pre-allocate conservatively; grow if needed.
  let cap = rays * 192
  let area = new Float32Array(cap)
  let ground = new Float32Array(cap)
  let zMin = new Float32Array(cap)
  let bias = new Float32Array(cap)
  let count = 0

  const ensure = (need: number) => {
    if (need <= cap) return
    cap = Math.max(cap * 2, need)
    const grow = (src: Float32Array) => {
      const dst = new Float32Array(cap)
      dst.set(src)
      return dst
    }
    area = grow(area)
    ground = grow(ground)
    zMin = grow(zMin)
    bias = grow(bias)
  }

  for (let r = 0; r < rays; r++) {
    const az = (r / rays) * 2 * Math.PI
    const ux = Math.sin(az)
    const uy = Math.cos(az)
    let bestSlope = Number.NEGATIVE_INFINITY
    let prevR = 0
    let s = nearLimit
    while (s <= maxRadius) {
      const sample = heightAt(present, ux * s, uy * s)
      if (!sample) break
      const step = Math.max(sample.cell, s * 0.012)
      const nextR = Math.min(maxRadius, s + 0.5 * step)
      const sectorArea = 0.5 * (nextR * nextR - prevR * prevR) * dTheta
      const req = opts.requiredHeight
        ? opts.requiredHeight(ux * s, uy * s)
        : Number.isFinite(bestSlope)
          ? targetHeight + s * bestSlope + s * s * c
          : Number.NEGATIVE_INFINITY
      ensure(count + 1)
      area[count] = sectorArea
      ground[count] = sample.height
      zMin[count] = req
      bias[count] = VIEWSHED_RECEIVER_BIAS + VIEWSHED_RECEIVER_BIAS_PER_CELL * sample.cell
      count++

      const slope = (sample.height - targetHeight) / s - s * c
      if (slope > bestSlope) bestSlope = slope
      prevR = nextR
      s += step
    }
  }

  return { rays, area, ground, zMin, bias, count, maxRadius }
}

const SWEEP_RAYS = 180
const SWEEP_RINGS = 256

/**
 * Traces terrain outward from one point of an area target and returns `zMin` as a function of
 * position. The running maximum slope is kept per ray and distance ring, so many positions can be
 * looked up for one trace.
 */
function sweepRequiredHeight(levels: readonly ShadowLevel[], t: ViewshedPoint, c: number, reach: number): (x: number, y: number) => number {
  const slopes = new Float32Array(SWEEP_RAYS * SWEEP_RINGS)
  const ringStep = reach / SWEEP_RINGS
  const near = viewshedNearLimit(levels, t.x, t.y)
  for (let r = 0; r < SWEEP_RAYS; r++) {
    const az = (r / SWEEP_RAYS) * 2 * Math.PI
    const ux = Math.sin(az)
    const uy = Math.cos(az)
    let best = Number.NEGATIVE_INFINITY
    let ring = 0
    let s = near
    while (s <= reach) {
      const sample = heightAt(levels, t.x + ux * s, t.y + uy * s)
      if (!sample) break
      while (ring < SWEEP_RINGS && ring * ringStep <= s) slopes[r * SWEEP_RINGS + ring++] = best
      best = Math.max(best, (sample.height - t.height) / s - s * c)
      s += Math.max(sample.cell, s * 0.012)
    }
    while (ring < SWEEP_RINGS) slopes[r * SWEEP_RINGS + ring++] = best
  }
  return (x, y) => {
    const dx = x - t.x
    const dy = y - t.y
    const d = Math.hypot(dx, dy)
    // Between the two nearest rays: the nearest alone may cross ground a little higher than the
    // position's own, which would hide slopes that are only just in view.
    const at = (Math.atan2(dx, dy) / (2 * Math.PI) + 1) * SWEEP_RAYS
    const i = Math.floor(at)
    const ring = Math.min(SWEEP_RINGS - 1, Math.floor(d / ringStep))
    const p = slopes[(i % SWEEP_RAYS) * SWEEP_RINGS + ring]
    const q = slopes[((i + 1) % SWEEP_RAYS) * SWEEP_RINGS + ring]
    const slope = p + (q - p) * (at - i)
    return Number.isFinite(slope) ? t.height + d * slope + d * d * c : Number.NEGATIVE_INFINITY
  }
}

/** Coverage of an area target: terrain outside its outline counts where it sees any of `targets`. */
export function computeAreaViewshedProfile(
  levels: readonly (ShadowLevel | null)[],
  targets: readonly ViewshedPoint[],
  maxRadius: number,
  opts: { radius?: number; outline?: readonly { x: number; y: number }[] } = {}
): ViewshedRadialProfile {
  const present = levels.filter((l): l is ShadowLevel => l !== null)
  const c = curvatureDrop(opts.radius ?? EARTH_RADIUS)
  const sweeps = targets.map((t) => sweepRequiredHeight(present, t, c, maxRadius + Math.hypot(t.x, t.y)))
  return computeViewshedProfile(levels, 0, maxRadius, {
    radius: opts.radius,
    rays: 96,
    requiredHeight: (x, y) => {
      if (opts.outline && insideOutline(opts.outline, x, y)) return Number.POSITIVE_INFINITY
      let z = Number.POSITIVE_INFINITY
      for (const sweep of sweeps) z = Math.min(z, sweep(x, y))
      return z
    }
  })
}

/** Visible area and coverage percentage for a given viewer height offset above ground. */
export function viewshedCoverageStats(profile: ViewshedRadialProfile, viewerOffset: number): ViewshedStats {
  const totalAreaM2 = Math.PI * profile.maxRadius * profile.maxRadius
  if (profile.count === 0 || totalAreaM2 <= 0) {
    return { visibleAreaM2: 0, totalAreaM2, visibleFraction: 0 }
  }
  let visibleAreaM2 = 0
  let sampledAreaM2 = 0
  for (let i = 0; i < profile.count; i++) {
    const a = profile.area[i]
    sampledAreaM2 += a
    if (profile.ground[i] + viewerOffset + profile.bias[i] >= profile.zMin[i]) {
      visibleAreaM2 += a
    }
  }
  const scale = sampledAreaM2 > 0 ? totalAreaM2 / sampledAreaM2 : 1
  const scaledVisible = Math.min(totalAreaM2, visibleAreaM2 * scale)
  return {
    visibleAreaM2: scaledVisible,
    totalAreaM2,
    visibleFraction: Math.min(1, Math.max(0, scaledVisible / totalAreaM2))
  }
}

/**
 * Evaluates line-of-sight from a point at local offset `(px, py)` and ellipsoidal footing
 * `pointGroundHeight` back to the viewshed target at `(0, 0)` and ellipsoidal height `targetHeight`.
 */
export function checkPointVisibility(
  levels: readonly (ShadowLevel | null)[],
  px: number,
  py: number,
  pointGroundHeight: number,
  targetHeight: number,
  viewerOffset: number,
  maxRadius: number,
  opts: { radius?: number } = {}
): ViewshedPointCheck {
  const dist = Math.hypot(px, py)
  // Vector from point P back toward target O = (-px, -py): compass bearing clockwise from north.
  const bearingToTarget = dist < 1e-3 ? 0 : (((Math.atan2(-px, -py) * DEG) % 360) + 360) % 360
  const viewerHeight = pointGroundHeight + viewerOffset
  const c = curvatureDrop(opts.radius ?? EARTH_RADIUS)
  const pitchToTarget = dist < 1e-3 ? 0 : Math.atan((targetHeight - viewerHeight) / dist - dist * c) * DEG
  const outsideRadius = dist > maxRadius
  const present = levels.filter((l): l is ShadowLevel => l !== null)
  if (present.length === 0) {
    return { visible: false, distance: dist, bearingToTarget, pitchToTarget, clearanceM: 0, outsideRadius, share: null }
  }
  const at = heightAt(present, px, py)
  const cell = at?.cell ?? levelCell(present[present.length - 1])
  const maxHeight = Math.max(...present.map((l) => l.maxHeight))
  const top = viewshedTop(present, px, py, targetHeight, cell, {
    radius: opts.radius,
    maxRadius: Math.max(maxRadius, dist),
    maxHeight
  })
  const bias = VIEWSHED_RECEIVER_BIAS + VIEWSHED_RECEIVER_BIAS_PER_CELL * cell
  const clearanceM = Number.isFinite(top.zMin) ? viewerHeight - top.zMin : Number.POSITIVE_INFINITY
  const visible = !outsideRadius && viewerHeight + bias >= top.zMin
  return { visible, distance: dist, bearingToTarget, pitchToTarget, clearanceM, outsideRadius, share: null }
}

/**
 * `checkPointVisibility` for an area target sampled at `targets`: distance, bearing and pitch are
 * to its center (the frame's origin at `centerHeight`), and the clearance is that of the sample
 * easiest to see.
 */
export function checkAreaVisibility(
  levels: readonly (ShadowLevel | null)[],
  px: number,
  py: number,
  pointGroundHeight: number,
  targets: readonly ViewshedPoint[],
  centerHeight: number,
  viewerOffset: number,
  maxRadius: number,
  opts: { radius?: number } = {}
): ViewshedPointCheck {
  const center = checkPointVisibility(levels, px, py, pointGroundHeight, centerHeight, viewerOffset, maxRadius, opts)
  const present = levels.filter((l): l is ShadowLevel => l !== null)
  if (present.length === 0 || targets.length === 0) return { ...center, visible: false, share: 0 }
  const cell = heightAt(present, px, py)?.cell ?? levelCell(present[present.length - 1])
  const bias = VIEWSHED_RECEIVER_BIAS + VIEWSHED_RECEIVER_BIAS_PER_CELL * cell
  const maxHeight = Math.max(...present.map((l) => l.maxHeight))
  let seen = 0
  let clearanceM = Number.NEGATIVE_INFINITY
  for (const t of targets) {
    const top = viewshedTop(present, px, py, t.height, cell, {
      radius: opts.radius,
      maxRadius: Math.max(maxRadius, center.distance),
      maxHeight,
      origin: t
    })
    const clearance = pointGroundHeight + viewerOffset - top.zMin
    clearanceM = Math.max(clearanceM, clearance)
    if (clearance + bias >= 0) seen++
  }
  const share = center.outsideRadius ? 0 : seen / targets.length
  return { ...center, visible: share > 0, clearanceM, share }
}

/** Formats an area in km² or mi² cleanly for display. */
export function formatArea(areaM2: number, units: Units): string {
  if (!Number.isFinite(areaM2) || areaM2 < 0) return '—'
  if (units === 'imperial') {
    const mi2 = areaM2 / (METERS_PER_MILE * METERS_PER_MILE)
    if (mi2 < 0.1) return `${mi2.toFixed(2)} mi²`
    if (mi2 < 10) return `${mi2.toFixed(1)} mi²`
    return `${Math.round(mi2).toLocaleString('en-US')} mi²`
  }
  const km2 = areaM2 / 1_000_000
  if (km2 < 0.1) return `${km2.toFixed(2)} km²`
  if (km2 < 10) return `${km2.toFixed(1)} km²`
  return `${Math.round(km2).toLocaleString('en-US')} km²`
}
