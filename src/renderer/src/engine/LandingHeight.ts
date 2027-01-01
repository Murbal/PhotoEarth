import { Cartesian3, Ellipsoid } from 'cesium'

/** The ground where a flight ends, of which the exact height is still being looked up. */
export interface LandingGround {
  /** Ellipsoidal height to take off with, meters. */
  estimate: number
  /** The exact one; undefined if there is none. */
  actual: Promise<number | undefined>
  /** The estimate may be far off: don't load the destination before the exact height is known. */
  rough?: boolean
}

/** A correction takes at least this long, even if the flight ends sooner. */
const MIN_CORRECTION_MS = 400
/** Moved sideways by more than this (meters), the camera has left the place it landed at. */
const LEFT_PLACE = 0.01

const scratchUp = new Cartesian3()
const scratchStep = new Cartesian3()

/** Moves a position straight up. */
function raise(position: Cartesian3, by: number): void {
  Ellipsoid.WGS84.geodeticSurfaceNormal(position, scratchUp)
  Cartesian3.add(position, Cartesian3.multiplyByScalar(scratchUp, by, scratchUp), position)
}

function movedSideways(from: Cartesian3, to: Cartesian3): number {
  const up = Ellipsoid.WGS84.geodeticSurfaceNormal(from, scratchUp)
  const step = Cartesian3.subtract(to, from, scratchStep)
  const along = Cartesian3.dot(step, up)
  return Math.sqrt(Math.max(0, Cartesian3.magnitudeSquared(step) - along * along))
}

/** What is used of the scene. */
export interface FlightScene {
  camera: { position: Cartesian3 }
  /** Stands where the flight ends: tiles are loaded for it. */
  preloadFlightCamera: { position: Cartesian3 }
  requestRender(): void
}

/**
 * Lets a flight take off before the height of the ground at its end is known. Once it is, the
 * rest of the flight is raised or lowered bit by bit, so that it ends at the right height; if
 * it comes too late for that, the camera eases there after landing, unless it has moved on.
 */
export class LandingHeight {
  private by = 0
  private from = 0
  private to = 0
  private known = false
  private done = false
  private landed: Cartesian3 | null = null
  private readonly shown = new Cartesian3(NaN, NaN, NaN)
  private finish!: () => void
  /** Resolves once the camera stands at the exact height, or won't any more. */
  readonly settled = new Promise<void>((resolve) => (this.finish = resolve))

  constructor(
    private readonly scene: FlightScene,
    private readonly ground: LandingGround,
    /** When the flight lands (performance.now). */
    private readonly landsAt: number,
    onKnown: (height: number) => void
  ) {
    void ground.actual
      .catch(() => undefined)
      .then((height) => {
        this.known = true
        if (this.done) return
        if (height !== undefined && Number.isFinite(height)) {
          onKnown(height)
          this.by = height - ground.estimate
        }
        if (Math.abs(this.by) < 1e-3) {
          if (this.landed) this.stop()
          return
        }
        this.from = performance.now()
        this.to = Math.max(this.landsAt, this.from + MIN_CORRECTION_MS)
        if (!this.landed) raise(scene.preloadFlightCamera.position, this.by)
        scene.requestRender()
      })
  }

  /** Whether the flight's destination is known well enough to load it. */
  get destinationKnown(): boolean {
    return this.known || !this.ground.rough
  }

  /** The flight is over: its last step has just set the camera. */
  land(): void {
    this.landed = Cartesian3.clone(this.scene.camera.position)
    if (this.known && this.by === 0) this.stop()
    else this.update()
  }

  /** Before every frame, after the flight has moved the camera. */
  update(now = performance.now()): void {
    if (this.done || this.by === 0) return
    const { position } = this.scene.camera
    if (this.landed) {
      if (movedSideways(this.landed, position) > LEFT_PLACE) return this.stop()
      Cartesian3.clone(this.landed, position)
    } else if (Cartesian3.equals(position, this.shown)) {
      // The flight hasn't moved the camera since.
      return
    }
    const t = Math.min(1, Math.max(0, (now - this.from) / (this.to - this.from)))
    raise(position, this.by * t * t * (3 - 2 * t))
    Cartesian3.clone(position, this.shown)
    if (this.landed && t === 1) this.stop()
    else this.scene.requestRender()
  }

  /** The camera stays where it is now. */
  stop(): void {
    this.done = true
    this.finish()
  }
}
