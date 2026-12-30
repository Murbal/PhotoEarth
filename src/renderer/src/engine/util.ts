import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  Cesium3DTileset,
  EllipsoidTerrainProvider,
  HeightReference,
  IntersectionTests,
  Math as CesiumMath,
  Ray,
  RequestErrorEvent,
  type Scene
} from 'cesium'
import type { CameraView } from '@shared/types'

export const toDeg = CesiumMath.toDegrees
export const toRad = CesiumMath.toRadians

export function cartographicDeg(position: Cartesian3): { longitude: number; latitude: number; height: number } | null {
  const c = Cartographic.fromCartesian(position)
  if (!c) return null
  return { longitude: toDeg(c.longitude), latitude: toDeg(c.latitude), height: c.height }
}

/**
 * No real surface is lower than ~-450 m (Dead Sea shore). Coarse, not-yet-refined tiles sag far
 * below the ellipsoid, so a height under this is not the ground.
 */
export const MIN_SURFACE_M = -1000

/**
 * Surface height (terrain and/or 3D tiles with collision) at a position, from data that is
 * already loaded. Wraps Scene#getHeight, which Cesium marks private but keeps stable.
 */
export function surfaceHeight(scene: Scene, longitude: number, latitude: number): number | undefined {
  const getHeight = (scene as unknown as {
    getHeight?: (c: Cartographic, ref?: HeightReference) => number | undefined
  }).getHeight
  if (!getHeight) return undefined
  const h = getHeight.call(scene, Cartographic.fromDegrees(longitude, latitude), HeightReference.CLAMP_TO_GROUND)
  return h !== undefined && Number.isFinite(h) && h > MIN_SURFACE_M ? h : undefined
}

/** The real height of a point on the drawn surface, which vertical exaggeration stretches. */
export function realHeight(scene: Pick<Scene, 'verticalExaggeration' | 'verticalExaggerationRelativeHeight'>, height: number): number {
  const rel = scene.verticalExaggerationRelativeHeight
  return (height - rel) / scene.verticalExaggeration + rel
}

/** World position under a window pixel: depth pick first, then globe/ellipsoid. */
export function pickSurface(scene: Scene, x: number, y: number): Cartesian3 | undefined {
  const p = new Cartesian2(x, y)
  if (scene.pickPositionSupported) {
    try {
      const hit = scene.pickPosition(p)
      if (hit && Number.isFinite(hit.x) && Cartesian3.magnitude(hit) > 6.0e6) return hit
    } catch {
      /* depth not available yet */
    }
  }
  const ray = scene.camera.getPickRay(p)
  if (ray && scene.globe.show) {
    const g = pickGlobe(scene, ray)
    if (g) return g
  }
  return scene.camera.pickEllipsoid(p, scene.ellipsoid) ?? undefined
}

/**
 * A ray's hit on the globe. Without real terrain the globe is the bare ellipsoid, but its
 * coarse, not-yet-refined tiles are flat facets that sag hundreds of meters (kilometers at
 * low levels) below it, so the ray is intersected with the ellipsoid itself.
 */
function pickGlobe(scene: Scene, ray: Ray): Cartesian3 | undefined {
  if (scene.globe.terrainProvider instanceof EllipsoidTerrainProvider) {
    const hit = IntersectionTests.rayEllipsoid(ray, scene.ellipsoid)
    return hit ? Ray.getPoint(ray, hit.start, new Cartesian3()) : undefined
  }
  return scene.globe.pick(ray, scene)
}

/**
 * World position under a window pixel by ray casting on the CPU against the loaded 3D tiles
 * and the globe. Unlike pickSurface it never reads back the depth buffer, which stalls until
 * the GPU has finished the frame, so it suits per-frame use while the view moves.
 */
export function pickSurfaceCpu(scene: Scene, x: number, y: number): Cartesian3 | undefined {
  const p = new Cartesian2(x, y)
  const ray = scene.camera.getPickRay(p)
  if (!ray) return undefined
  return raycastSurface(scene, ray) ?? scene.camera.pickEllipsoid(p, scene.ellipsoid) ?? undefined
}

/** First hit of a ray on the loaded 3D tiles or globe (CPU; only tiles selected for rendering). */
export function raycastSurface(scene: Scene, ray: Ray): Cartesian3 | undefined {
  let best: Cartesian3 | undefined
  let bestDistance = Number.POSITIVE_INFINITY
  const consider = (hit: Cartesian3 | undefined) => {
    if (!hit || !Number.isFinite(hit.x)) return
    const d = Cartesian3.distanceSquared(hit, ray.origin)
    if (d < bestDistance) {
      bestDistance = d
      best = hit
    }
  }
  const primitives = scene.primitives
  for (let i = 0; i < primitives.length; i++) {
    const primitive: unknown = primitives.get(i)
    if (primitive instanceof Cesium3DTileset && primitive.show) consider(primitive.pick(ray, scene.frameState, new Cartesian3()))
  }
  if (scene.globe.show) consider(pickGlobe(scene, ray))
  return best
}

/**
 * The point the camera looks at (screen center), or the point below the camera. `fast` ray
 * casts on the CPU instead of picking the depth buffer (see pickSurfaceCpu).
 */
export function cameraTarget(scene: Scene, fast = false): Cartesian3 {
  const canvas = scene.canvas
  const x = canvas.clientWidth / 2
  const y = canvas.clientHeight / 2
  const hit = fast ? pickSurfaceCpu(scene, x, y) : pickSurface(scene, x, y)
  if (hit) {
    // Before the real ground loads, the view's line can end kilometres down on a coarse tile and
    // so kilometres away from the place looked at: sea level is far closer.
    const height = Cartographic.fromCartesian(hit)?.height ?? 0
    if (height > MIN_SURFACE_M) return hit
    return scene.camera.pickEllipsoid(new Cartesian2(x, y), scene.ellipsoid) ?? hit
  }
  const c = Cartographic.fromCartesian(scene.camera.positionWC)
  return Cartesian3.fromRadians(c.longitude, c.latitude, 0)
}

export function currentView(scene: Scene): CameraView {
  const cam = scene.camera
  const c = Cartographic.fromCartesian(cam.positionWC)
  return {
    longitude: toDeg(c.longitude),
    latitude: toDeg(c.latitude),
    height: c.height,
    heading: toDeg(cam.heading),
    pitch: toDeg(cam.pitch),
    roll: toDeg(cam.roll)
  }
}

export function httpStatusOf(error: unknown): number | undefined {
  if (error instanceof RequestErrorEvent) return error.statusCode
  const e = error as { statusCode?: number; error?: { statusCode?: number } } | undefined
  return e?.statusCode ?? e?.error?.statusCode
}

export function responseTextOf(error: unknown): string {
  const e = error as { response?: unknown; error?: { response?: unknown }; message?: string } | undefined
  const r = e?.response ?? e?.error?.response
  if (typeof r === 'string') return r
  if (r instanceof ArrayBuffer) return new TextDecoder().decode(r)
  if (r && typeof r === 'object') {
    try {
      return JSON.stringify(r)
    } catch {
      return ''
    }
  }
  return e?.message ?? ''
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}
