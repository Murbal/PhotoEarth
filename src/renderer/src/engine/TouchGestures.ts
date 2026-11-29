// Touch gesture recognition for the map (iPhone / iPad, touch screens): turns raw touch pointers
// into map gestures the camera controller applies. No Cesium here, so it can be unit tested.
//
//   one finger              pan (grab the ground)
//   two fingers             pinch zoom + pan, twist rotates once past a small threshold
//   two fingers up / down   tilt (fingers side by side moving the same way)
//   tap / double tap        select / zoom in
//   double tap, then drag   one-handed zoom (down zooms in)
//   two-finger tap          zoom out

/** A finger moving less than this (px) is still a tap or press. */
export const TOUCH_SLOP = 8
/** Longest press that still counts as a tap. */
export const TAP_MS = 300
/** A second tap within this long and this near the first makes a double tap. */
export const DOUBLE_TAP_MS = 300
export const DOUBLE_TAP_RADIUS = 40
/** Pinching: twisting less than this (radians) doesn't rotate, so zooming doesn't wobble the heading. */
export const ROTATE_THRESHOLD = 0.2
/** Closer together than this (px), the line between two fingers is too short to measure a twist by. */
const MIN_TWIST_SPREAD = 30
/** Two-finger gestures pick a mode after this much movement (px) or a 5 % change in spread. */
const TWO_FINGER_SLOP = 10
const SCALE_SLOP = 0.05
/** Only motion this recent carries into inertia; a finger resting longer before lifting stops dead. */
const VELOCITY_WINDOW_MS = 80
const MAX_FLING_PX_S = 5000

export type GestureMode = 'pan' | 'pinch' | 'tilt' | 'zoomDrag'

export interface GestureInertia {
  /** Where the fingers (or their centroid) left the screen. */
  x: number
  y: number
  /** px/s */
  vx: number
  vy: number
  /** Pinch only: log of the spread change per second, and twist in rad/s. */
  vScale: number
  vRotation: number
}

export type GestureEvent =
  /** The first finger touched the map: stop inertia and flights. */
  | { type: 'touch' }
  /** A gesture started at (x, y): the grabbed point (pan, pinch centroid, tilt / zoom pivot). */
  | { type: 'begin'; mode: GestureMode; x: number; y: number }
  /** One finger moved from (x0, y0) to (x, y). */
  | { type: 'pan'; x0: number; y0: number; x: number; y: number }
  /** The centroid moved from (x0, y0) to (x, y); the spread changed by `scale`, twisted by `rotation` (radians, clockwise on screen). */
  | { type: 'pinch'; x0: number; y0: number; x: number; y: number; scale: number; rotation: number }
  /** Two fingers moved vertically by dy (px, down positive). */
  | { type: 'tilt'; dy: number }
  /** The finger of a double-tap-and-drag moved vertically by dy. */
  | { type: 'zoomDrag'; dy: number }
  | { type: 'end'; mode: GestureMode; inertia: GestureInertia | null }
  | { type: 'tap'; x: number; y: number }
  /** A tap just came before a press that may become a double tap: drop what the tap started. */
  | { type: 'tapCancel' }
  | { type: 'doubleTap'; x: number; y: number }
  | { type: 'twoFingerTap'; x: number; y: number }

interface Finger {
  id: number
  x: number
  y: number
  startX: number
  startY: number
}

interface Sample {
  t: number
  x: number
  y: number
  /** Cumulative log spread and twist since the gesture began. */
  scale: number
  rotation: number
}

const centroid = (a: Finger, b: Finger) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const spread = (a: Finger, b: Finger) => Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
const angle = (a: Finger, b: Finger) => Math.atan2(b.y - a.y, b.x - a.x)

/** Shortest signed difference between two angles. */
function angleDelta(to: number, from: number): number {
  let d = to - from
  while (d > Math.PI) d -= 2 * Math.PI
  while (d < -Math.PI) d += 2 * Math.PI
  return d
}

export class TouchGestures {
  /** The (at most two) fingers in use, in the order they touched. Further fingers are ignored. */
  private fingers: Finger[] = []
  private mode: GestureMode | null = null
  /** Start time of the current touch sequence (first finger down). */
  private downAt = 0
  /** Most fingers seen during this touch sequence. */
  private maxFingers = 0
  /** Moved beyond the slop at some point in this touch sequence (not a tap). */
  private moved = false
  private lastTap: { x: number; y: number; t: number } | null = null
  /** This press followed a tap closely: a release now is a double tap, a drag zooms. */
  private secondTap = false
  /** Two-finger state since the pair formed. */
  private pairStart = { spread: 1, angle: 0, x: 0, y: 0 }
  /** Twist since the pair formed (radians, continuous past ±180°). */
  private twist = 0
  /** Twist passed the threshold; `applied` is the rotation handed out so far. */
  private rotating = false
  private rotationOffset = 0
  private applied = 0
  private samples: Sample[] = []

  get active(): boolean {
    return this.fingers.length > 0
  }

  /** Tracks this pointer id (false: a third finger, ignored). */
  owns(id: number): boolean {
    return this.fingers.some((f) => f.id === id)
  }

  down(id: number, x: number, y: number, t: number): GestureEvent[] {
    if (this.fingers.length >= 2 || this.owns(id)) return []
    const out: GestureEvent[] = []
    if (this.fingers.length === 0) {
      out.push({ type: 'touch' })
      this.downAt = t
      this.maxFingers = 0
      this.moved = false
      const tap = this.lastTap
      this.secondTap = !!tap && t - tap.t <= DOUBLE_TAP_MS && Math.hypot(x - tap.x, y - tap.y) <= DOUBLE_TAP_RADIUS
      if (this.secondTap) out.push({ type: 'tapCancel' })
      this.lastTap = null
    } else {
      // A second finger: whatever one finger was doing ends (without inertia).
      this.secondTap = false
      if (this.mode) out.push({ type: 'end', mode: this.mode, inertia: null })
      this.mode = null
    }
    this.fingers.push({ id, x, y, startX: x, startY: y })
    this.maxFingers = Math.max(this.maxFingers, this.fingers.length)
    this.rebase()
    return out
  }

  move(id: number, x: number, y: number, t: number): GestureEvent[] {
    const finger = this.fingers.find((f) => f.id === id)
    if (!finger || (finger.x === x && finger.y === y)) return []
    const out: GestureEvent[] = []
    if (this.fingers.length === 1) {
      const x0 = finger.x
      const y0 = finger.y
      if (!this.mode) {
        if (Math.hypot(x - finger.startX, y - finger.startY) < TOUCH_SLOP) {
          finger.x = x
          finger.y = y
          return out
        }
        // Start from where the finger went down, so the slop isn't lost (and nothing jumps).
        this.moved = true
        this.mode = this.secondTap ? 'zoomDrag' : 'pan'
        this.secondTap = false
        out.push({ type: 'begin', mode: this.mode, x: finger.startX, y: finger.startY })
        out.push(this.oneFingerUpdate(finger.startX, finger.startY, x, y))
      } else {
        out.push(this.oneFingerUpdate(x0, y0, x, y))
      }
      finger.x = x
      finger.y = y
      this.sample(t, x, y, 0, 0)
      return out
    }

    const [a, b] = this.fingers
    const before = centroid(a, b)
    const spreadBefore = spread(a, b)
    const angleBefore = angle(a, b)
    finger.x = x
    finger.y = y
    const now = centroid(a, b)
    if (spreadBefore >= MIN_TWIST_SPREAD && spread(a, b) >= MIN_TWIST_SPREAD) this.twist += angleDelta(angle(a, b), angleBefore)
    const totalScale = Math.log(spread(a, b) / this.pairStart.spread)
    const totalRotation = this.twist

    if (!this.mode) {
      const mode = this.decideTwoFinger(a, b, totalScale, totalRotation)
      if (!mode) return out
      this.moved = true
      this.mode = mode
      out.push({ type: 'begin', mode, x: this.pairStart.x, y: this.pairStart.y })
      // Catch up on the movement that decided the mode.
      if (mode === 'tilt') out.push({ type: 'tilt', dy: now.y - this.pairStart.y })
      else out.push(this.pinchUpdate(this.pairStart.x, this.pairStart.y, now.x, now.y, totalScale, totalRotation))
    } else if (this.mode === 'tilt') {
      out.push({ type: 'tilt', dy: now.y - before.y })
    } else {
      out.push(this.pinchUpdate(before.x, before.y, now.x, now.y, Math.log(spread(a, b) / spreadBefore), totalRotation))
    }
    this.sample(t, now.x, now.y, totalScale, this.applied)
    return out
  }

  up(id: number, x: number, y: number, t: number): GestureEvent[] {
    const index = this.fingers.findIndex((f) => f.id === id)
    if (index < 0) return []
    const finger = this.fingers[index]
    // Settle any last movement first (the final position can come only with the release).
    const moved = finger.x !== x || finger.y !== y ? this.move(id, x, y, t) : []
    return [...moved, ...this.release(index, t)]
  }

  /** The system took the touch (an alert, a call): end without taps or inertia. */
  cancel(id: number): GestureEvent[] {
    const index = this.fingers.findIndex((f) => f.id === id)
    if (index < 0) return []
    const out: GestureEvent[] = []
    if (this.mode) out.push({ type: 'end', mode: this.mode, inertia: null })
    this.mode = null
    this.fingers = []
    this.lastTap = null
    this.secondTap = false
    return out
  }

  private release(index: number, t: number): GestureEvent[] {
    const out: GestureEvent[] = []
    const finger = this.fingers[index]
    const quick = t - this.downAt <= TAP_MS

    if (this.fingers.length === 2) {
      const [a, b] = this.fingers
      const c = centroid(a, b)
      // Lifting one of two fingers ends the two-finger gesture; its fling carries on unless the
      // other finger starts panning.
      if (this.mode) out.push({ type: 'end', mode: this.mode, inertia: this.inertia(t) })
      this.mode = null
      this.fingers.splice(index, 1)
      const rest = this.fingers[0]
      rest.startX = rest.x
      rest.startY = rest.y
      this.rebase()
      // A two-finger tap ends when the second finger lifts; remember where it was.
      this.pairStart.x = c.x
      this.pairStart.y = c.y
      return out
    }

    this.fingers = []
    if (this.mode) {
      out.push({ type: 'end', mode: this.mode, inertia: this.mode === 'zoomDrag' ? null : this.inertia(t) })
      this.mode = null
      return out
    }
    if (this.moved || !quick) return out
    if (this.maxFingers === 2) {
      out.push({ type: 'twoFingerTap', x: this.pairStart.x, y: this.pairStart.y })
    } else if (this.secondTap) {
      out.push({ type: 'doubleTap', x: finger.x, y: finger.y })
    } else {
      out.push({ type: 'tap', x: finger.x, y: finger.y })
      this.lastTap = { x: finger.x, y: finger.y, t }
    }
    this.secondTap = false
    return out
  }

  private oneFingerUpdate(x0: number, y0: number, x: number, y: number): GestureEvent {
    return this.mode === 'zoomDrag' ? { type: 'zoomDrag', dy: y - y0 } : { type: 'pan', x0, y0, x, y }
  }

  /** Pinch update; the twist only comes through once it has passed the rotation threshold. */
  private pinchUpdate(x0: number, y0: number, x: number, y: number, scale: number, totalRotation: number): GestureEvent {
    if (!this.rotating && Math.abs(totalRotation) > ROTATE_THRESHOLD) {
      this.rotating = true
      // Measured from the threshold, so the view doesn't jump when rotation unlocks.
      this.rotationOffset = Math.sign(totalRotation) * ROTATE_THRESHOLD
    }
    let rotation = 0
    if (this.rotating) {
      const current = totalRotation - this.rotationOffset
      rotation = current - this.applied
      this.applied = current
    }
    return { type: 'pinch', x0, y0, x, y, scale: Math.exp(scale), rotation }
  }

  private decideTwoFinger(a: Finger, b: Finger, totalScale: number, totalRotation: number): GestureMode | null {
    const ady = a.y - a.startY
    const bdy = b.y - b.startY
    const adx = a.x - a.startX
    const bdx = b.x - b.startX
    // Side by side (the line between them within 45° of horizontal), both moving up or both down,
    // mostly vertically, without pinching: tilt.
    const sideBySide = Math.abs(Math.cos(this.pairStart.angle)) > Math.SQRT1_2
    const vertical = Math.abs(ady) > TWO_FINGER_SLOP && Math.abs(bdy) > TWO_FINGER_SLOP && Math.sign(ady) === Math.sign(bdy)
    if (sideBySide && vertical && Math.abs(ady) > 1.5 * Math.abs(adx) && Math.abs(bdy) > 1.5 * Math.abs(bdx) && Math.abs(totalScale) < SCALE_SLOP * 1.6) {
      return 'tilt'
    }
    const c = centroid(a, b)
    const travel = Math.hypot(c.x - this.pairStart.x, c.y - this.pairStart.y)
    // Fingers drifting vertically together, still under the slop, may yet become a tilt.
    const maybeTilt = sideBySide && Math.sign(ady) === Math.sign(bdy) && Math.abs(ady) > 2 && Math.abs(bdy) > 2 && Math.abs(totalScale) < SCALE_SLOP
    if (Math.abs(totalScale) > SCALE_SLOP || Math.abs(totalRotation) > ROTATE_THRESHOLD / 2) return 'pinch'
    if (travel > (maybeTilt ? TWO_FINGER_SLOP * 2 : TWO_FINGER_SLOP)) return 'pinch'
    return null
  }

  /** New reference positions after the finger count changed. */
  private rebase(): void {
    this.samples = []
    this.twist = 0
    this.rotating = false
    this.rotationOffset = 0
    this.applied = 0
    if (this.fingers.length === 2) {
      const [a, b] = this.fingers
      a.startX = a.x
      a.startY = a.y
      b.startX = b.x
      b.startY = b.y
      const c = centroid(a, b)
      this.pairStart = { spread: spread(a, b), angle: angle(a, b), x: c.x, y: c.y }
    }
  }

  private sample(t: number, x: number, y: number, scale: number, rotation: number): void {
    this.samples.push({ t, x, y, scale, rotation })
    while (this.samples.length > 2 && t - this.samples[0].t > VELOCITY_WINDOW_MS) this.samples.shift()
  }

  private inertia(t: number): GestureInertia | null {
    const last = this.samples.at(-1)
    const first = this.samples[0]
    if (!last || !first || last === first || t - last.t > VELOCITY_WINDOW_MS / 2) return null
    const dt = (last.t - first.t) / 1000
    if (dt <= 0) return null
    let vx = (last.x - first.x) / dt
    let vy = (last.y - first.y) / dt
    const speed = Math.hypot(vx, vy)
    if (speed > MAX_FLING_PX_S) {
      vx *= MAX_FLING_PX_S / speed
      vy *= MAX_FLING_PX_S / speed
    }
    return { x: last.x, y: last.y, vx, vy, vScale: (last.scale - first.scale) / dt, vRotation: (last.rotation - first.rotation) / dt }
  }
}
