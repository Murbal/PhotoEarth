import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  CameraEventType,
  EasingFunction,
  HeadingPitchRange,
  IntersectionTests,
  KeyboardEventModifier,
  Math as CesiumMath,
  Matrix3,
  Matrix4,
  PerspectiveFrustum,
  Quaternion,
  Ray,
  type Scene
} from 'cesium'
import type { CameraView, NavigationSettings } from '@shared/types'
import { dragLooks } from '../lib/dragLook'
import { isTypingTarget, usesArrows } from '../lib/focusKeys'
import { LockedMouse } from '../lib/lockedMouse'
import { LandingHeight, type LandingGround } from './LandingHeight'
import { MovementSpeed } from './MovementSpeed'
import { cameraTarget, clamp, pickSurface, pickSurfaceCpu, raycastSurface, surfaceHeight, toDeg, toRad } from './util'
import { TouchGestures, type GestureEvent, type GestureInertia, type GestureMode } from './TouchGestures'
import { GESTURE_GAP_MS, WheelClassifier } from './WheelInput'

/** Standing eye height for eye-level mode, meters. */
export const EYE_HEIGHT = 1.7
/** Standing within this of a pin counts as standing at it (eye-level toggle). */
const PIN_REACHED_M = 5
/** Higher above ground than this, the camera has left eye level. */
export const EYE_LEVEL_MAX_AGL = 30

/**
 * Field of view across the long side of the view (how Cesium applies `fov`) for a
 * 35 mm-equivalent focal length: a full-frame sensor is 36 mm wide.
 */
export function focalLengthToFov(mm: number): number {
  return 2 * Math.atan(18 / mm)
}

/** Fly mode uses a wide 20 mm lens for a first-person feel; orbit keeps Cesium's 60°. */
export const FLY_FOCAL_LENGTH = 20
export const ORBIT_FOV = CesiumMath.toRadians(60)
const FOV_EASE_MS = 300

/** How often the distance ahead (a CPU ray cast) is re-measured during keyboard movement. */
const AHEAD_PROBE_MS = 100

/** Longest time step of keyboard movement and inertia. */
const MAX_TICK_SECONDS = 0.25

/** Outside fly mode, the view can't pitch further up than this (looking straight up breaks zoom and movement). */
const MAX_ORBIT_PITCH_UP = CesiumMath.toRadians(60)

/** Pinch zoom: log of the zoom factor per unit of ctrl+wheel delta (Chromium sends ~100 × log of the pinch scale). */
const PINCH_RATE = 0.012

/** Trackpad panning moves the grabbed point at most this fraction of its distance per event (near the horizon a pixel spans kilometers). */
const MAX_PAN_STEP = 0.25

/** Trackpad orbiting can't tilt the view above this pitch (the camera would sink below the pivot). */
const MAX_ORBIT_TILT = CesiumMath.toRadians(-1)

/** Double-tap-and-drag zoom: log of the distance factor per pixel dragged (down zooms in). */
const TOUCH_ZOOM_RATE = 0.009
/** Two-finger tap: zoom out by this factor. */
const TWO_FINGER_TAP_ZOOM = 2.5
/** Stands in for a pointer id while a touch gesture follows the terrain. */
const TOUCH_FOLLOW = -2
/** Touch flings slow down over about this long (seconds) at full inertia. */
const TOUCH_INERTIA_TAU = 0.45

const MOVEMENT_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

export interface CameraCallbacks {
  onFlyModeChange: (active: boolean) => void
  onEyeLevelChange: (active: boolean) => void
  /** Any direct camera input (used to cancel flights and dismiss transient UI). */
  onUserInput: () => void
  /** Return false to ignore keyboard movement (e.g. while a dialog has focus). */
  keyboardEnabled: () => boolean
  /** Touch: a tap on the map (canvas pixels), like a click. */
  onTap: (position: Cartesian2) => void
  /** Touch: a second tap began right after a tap; drop what the first one started. */
  onTapCancel: () => void
  /** Touch: a double tap, like a double-click. */
  onDoubleTap: (position: Cartesian2) => void
  /** Precise ground height (ellipsoidal) at a location, from the active surface source. */
  sampleGround: (longitude: number, latitude: number) => Promise<number | undefined>
}

export interface FlyToLocationOptions {
  /** Distance from the point, meters. */
  range?: number
  /** Camera altitude above ground, meters (camera placed *at* the location). */
  altitude?: number
  heading?: number
  /** Pitch in degrees (negative looks down). */
  pitch?: number
  /** Ground height above the ellipsoid if known, or being looked up. */
  groundHeight?: number | LandingGround
}

const scratchMatrix = new Matrix3()
const scratchQuat = new Quaternion()

/**
 * Navigation: Cesium's ScreenSpaceCameraController handles grab-pan, orbit and
 * cursor-anchored zoom (remapped to the Orbit scheme); this class adds heading rotation around
 * the cursor point, trackpad and touch gestures (TouchGestures), keyboard / fly mode, eye-level
 * mode, ground clearance and smooth resets.
 */
export class CameraController {
  private readonly keys = new Set<string>()
  private shift = false
  private alt = false
  private raf: number | null = null
  private lastTick = 0
  /** Ground height found by the previous tick's clearance check (saves a second sample). */
  private tickGround: number | undefined
  private readonly speed = new MovementSpeed()
  /** Distance to the first surface along the direction of travel, and when it was measured. */
  private ahead: number | null = null
  private aheadAt = Number.NEGATIVE_INFINITY
  /** Last known height above the ground below, kept while the ground is briefly unknown. */
  private lastAgl: number | null = null
  private flyMode = false
  private readonly lockedMouse = new LockedMouse()
  private eyeLevel = false
  /** The view before dropping to eye level, and where we stood, for leaving it again. */
  private eyeLevelReturn: { position: Cartesian3; heading: number; pitch: number; roll: number; spot: Cartesian3 } | null = null
  private settings: NavigationSettings = { inertia: 0.8, speedMultiplier: 1, invertFlyY: false, minClearance: 2, scrollGesture: 'auto' }
  private headingDrag: { pivot: Cartesian3; lastX: number; pointerId: number } | null = null
  /** A drag that turns the view in place, like looking around while standing (dragLooks). */
  private lookDrag: { lastX: number; lastY: number; pointerId: number } | null = null
  private headingVelocity = 0
  private headingPivot: Cartesian3 | null = null
  private animationToken = 0
  /** Ellipsoidal ground height where the latest flight ends; null when it isn't known. */
  flightGround: number | null = null
  /** Corrects the height of a flight that took off before the ground at its end was known. */
  private landing: LandingHeight | null = null
  private fovRaf: number | null = null
  /** A field of view that replaces the orbit / fly default (viewfinder mode), radians. */
  private fovOverride: number | null = null
  /**
   * Terrain following during drags, their inertia and keyboard movement: the height above
   * ground to keep (null: off; NaN: record it on the next frame). These all move the camera
   * at a constant altitude, so rising ground would otherwise push it down to the minimum
   * clearance and leave it there.
   */
  private followAgl: number | null = null
  /** Pointer of the drag that started following. */
  private followPointer: number | null = null
  /** Ground height and camera position seen on the previous following frame. */
  private followGround = 0
  private readonly followPosition = new Cartesian3()
  private mouse: { x: number; y: number } | null = null
  private readonly wheel = new WheelClassifier()
  /**
   * The current two-finger trackpad gesture: the surface point under the cursor when it began
   * (null over the sky), whether it looks around, where the cursor was, and the time of its last event.
   */
  private touchpad: { anchor: Cartesian3 | null; look: boolean; x: number; y: number; time: number } | null = null
  private readonly touch = new TouchGestures()
  /** Touch pointers that started on the map (all of them, even a third finger TouchGestures ignores). */
  private readonly touchIds = new Set<number>()
  /** The touch gesture in progress: its mode, whether it looks around and the surface point grabbed when it began (null over the sky). */
  private touchGesture: { mode: GestureMode; look: boolean; anchor: Cartesian3 | null; pivot: Cartesian3 } | null = null
  private touchFling: (GestureInertia & { mode: GestureMode; look: boolean; anchor: Cartesian3 | null; pivot: Cartesian3 }) | null = null
  private touchFlingRaf: number | null = null
  /** When the last touch pointer event came (to drop the dblclick the browser may synthesize). */
  private lastTouchAt = Number.NEGATIVE_INFINITY
  private readonly disposers: Array<() => void> = []

  constructor(
    private readonly scene: Scene,
    private readonly callbacks: CameraCallbacks
  ) {
    const c = scene.screenSpaceCameraController
    // Orbit scheme. LEFT_DRAG on the globe in 3D keeps the grabbed point under the cursor.
    c.rotateEventTypes = CameraEventType.LEFT_DRAG
    c.tiltEventTypes = [CameraEventType.RIGHT_DRAG, { eventType: CameraEventType.LEFT_DRAG, modifier: KeyboardEventModifier.CTRL }]
    // Chromium reports trackpad pinch as ctrl+wheel. Touch never reaches Cesium (onTouchPointer).
    c.zoomEventTypes = [CameraEventType.WHEEL, { eventType: CameraEventType.WHEEL, modifier: KeyboardEventModifier.CTRL }]
    c.translateEventTypes = []
    c.lookEventTypes = []
    c.enableCollisionDetection = true
    c.maximumZoomDistance = 4.0e7
    c.zoomFactor = 4
    this.attach()
    // After Cesium's camera controller has moved the camera, before the frame renders.
    this.disposers.push(
      scene.preUpdate.addEventListener(() => this.followTerrain()),
      scene.preUpdate.addEventListener(() => this.landing?.update()),
      scene.camera.moveEnd.addEventListener(() => {
        // Drag or zoom inertia and keyboard movement have come to rest.
        if (this.followPointer === null && this.keys.size === 0) this.endFollow()
      })
    )
  }

  /** False while a flight's destination may still turn out to be much higher or lower. */
  get flightDestinationKnown(): boolean {
    return this.landing?.destinationKnown ?? true
  }

  get isFlyMode(): boolean {
    return this.flyMode
  }

  get isEyeLevel(): boolean {
    return this.eyeLevel
  }

  configure(settings: NavigationSettings): void {
    this.settings = settings
    const c = this.scene.screenSpaceCameraController
    const inertia = clamp(settings.inertia, 0, 0.95)
    c.inertiaSpin = inertia
    c.inertiaTranslate = inertia
    c.inertiaZoom = Math.min(inertia, 0.85)
    c.minimumZoomDistance = this.eyeLevel ? EYE_HEIGHT * 0.8 : settings.minClearance
  }

  // ───────────────────────────── input wiring ─────────────────────────────

  private listen<K extends keyof WindowEventMap>(target: Window, type: K, fn: (e: WindowEventMap[K]) => void, passive?: boolean): void
  private listen<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void): void
  private listen<K extends keyof DocumentEventMap>(target: Document, type: K, fn: (e: DocumentEventMap[K]) => void): void
  private listen(target: EventTarget, type: string, fn: (e: Event) => void, passive?: boolean): void {
    const opts = { capture: true, passive }
    target.addEventListener(type, fn, opts)
    this.disposers.push(() => target.removeEventListener(type, fn, opts))
  }

  private attach(): void {
    const canvas = this.scene.canvas
    this.listen(window, 'keydown', (e) => this.onKey(e, true))
    this.listen(window, 'keyup', (e) => this.onKey(e, false))
    this.listen(window, 'blur', () => this.keys.clear())
    // Touch first, on the window in the capture phase: touch pointers on the map are taken away
    // from Cesium's camera controller (and the mouse handling below) and go to TouchGestures.
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) {
      this.listen(window, type, (e) => this.onTouchPointer(e))
    }
    this.listen(window, 'dblclick', (e) => {
      if (e.target === canvas && performance.now() - this.lastTouchAt < 1000) e.stopPropagation()
    })
    this.listen(canvas, 'pointerdown', (e) => this.onPointerDown(e))
    this.listen(window, 'pointermove', (e) => this.onPointerMove(e))
    this.listen(window, 'pointerup', (e) => this.onPointerUp(e))
    // On the window in the capture phase, so trackpad gestures can be kept from Cesium's own
    // wheel zoom on the canvas. Window wheel listeners are passive unless told otherwise.
    this.listen(window, 'wheel', (e) => this.onWheel(e), false)
    this.listen(canvas, 'mousemove', (e) => {
      // Not the mouse the browser emulates after a tap: on touch, eye level stands at the center.
      if (performance.now() - this.lastTouchAt < 1000) return
      this.mouse = { x: e.offsetX, y: e.offsetY }
    })
    this.listen(canvas, 'mouseleave', () => {
      this.mouse = null
    })
    this.listen(document, 'pointerlockchange', () => this.onPointerLockChange())
    this.listen(document, 'mousemove', (e) => this.onFlyLook(e))
    // Middle-click autoscroll would fight the heading drag.
    this.listen(canvas, 'mousedown', (e) => {
      if (e.button === 1) e.preventDefault()
    })
  }

  destroy(): void {
    this.disposers.forEach((d) => d())
    this.stopTouchFling()
    if (this.raf !== null) cancelAnimationFrame(this.raf)
    if (this.fovRaf !== null) cancelAnimationFrame(this.fovRaf)
  }

  private userInput({ exitEyeLevel = false, keepFollow = false } = {}): void {
    this.stopTouchFling()
    this.scene.camera.cancelFlight()
    this.animationToken++
    if (!keepFollow) this.endFollow()
    // Looking around at eye level doesn't keep the camera from coming to stand at the right height.
    if (exitEyeLevel || !this.eyeLevel) this.dropLanding()
    if (exitEyeLevel) this.setEyeLevel(false)
    this.callbacks.onUserInput()
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    this.shift = e.shiftKey
    this.alt = e.altKey
    if (!MOVEMENT_KEYS.has(e.code)) return
    if (down && (isTypingTarget(e.target) || !this.callbacks.keyboardEnabled() || e.ctrlKey || e.metaKey)) return
    if (down && e.code.startsWith('Arrow') && usesArrows(e.target)) return
    if (down) {
      e.preventDefault()
      if (!this.keys.has(e.code)) {
        // Another key during movement keeps the height being followed (re-recording it on
        // every press would let it creep down).
        this.userInput({ exitEyeLevel: e.code === 'KeyQ' || e.code === 'KeyE', keepFollow: true })
      }
      this.keys.add(e.code)
      if (this.followAgl === null) this.startFollow()
      this.startLoop()
    } else {
      this.keys.delete(e.code)
    }
  }

  /** Whether a drag starting now looks around in place (`main`: the drag that otherwise pans). */
  private looksInPlace(main: boolean): boolean {
    const ground = this.scene.globeHeight
    const c = Cartographic.fromCartesian(this.scene.camera.positionWC)
    const heightAboveGround = c && ground !== undefined && Number.isFinite(ground) && ground > -1000 ? c.height - ground : null
    return dragLooks({ eyeLevel: this.eyeLevel, viewfinder: this.fovOverride !== null, heightAboveGround }, main)
  }

  private onPointerDown(e: PointerEvent): void {
    const c = this.scene.screenSpaceCameraController
    if (!this.flyMode && e.button <= 2 && this.looksInPlace(e.button === 0 && !e.ctrlKey && !e.shiftKey)) {
      this.userInput()
      // Cesium's own drags stay off until the next drag that needs them: switched back on at
      // release, they would add their inertia to this one.
      c.enableRotate = false
      c.enableTilt = false
      this.headingVelocity = 0
      this.lookDrag = { lastX: e.clientX, lastY: e.clientY, pointerId: e.pointerId }
      this.scene.canvas.setPointerCapture?.(e.pointerId)
      return
    }
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) c.enableTilt = true
    else if (e.button === 0) c.enableRotate = true
    const exit = e.button === 2 || (e.button === 0 && e.ctrlKey) || e.button === 1
    this.userInput({ exitEyeLevel: exit })
    this.headingVelocity = 0
    // Left-drag (pan), Shift+Left and middle-drag (heading orbit) keep the altitude; right and
    // Ctrl+Left tilt, which changes the height on purpose.
    if ((e.button === 0 && !e.ctrlKey) || e.button === 1) {
      this.startFollow()
      this.followPointer = e.pointerId
    }
    // Middle-drag or Shift+Left-drag: rotate heading around the point under the cursor.
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      const rect = this.scene.canvas.getBoundingClientRect()
      const pivot = pickSurface(this.scene, e.clientX - rect.left, e.clientY - rect.top)
      if (pivot) {
        this.headingDrag = { pivot, lastX: e.clientX, pointerId: e.pointerId }
        this.headingPivot = pivot
        this.scene.canvas.setPointerCapture?.(e.pointerId)
      }
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const look = this.lookDrag
    if (look && e.pointerId === look.pointerId) {
      const dx = e.clientX - look.lastX
      const dy = e.clientY - look.lastY
      look.lastX = e.clientX
      look.lastY = e.clientY
      const cam = this.scene.camera
      if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)
      // Grab the view: the scene follows the cursor, as in a panorama viewer.
      this.lookBy(-dx, -dy)
      return
    }
    const drag = this.headingDrag
    if (!drag || e.pointerId !== drag.pointerId) return
    const dx = e.clientX - drag.lastX
    drag.lastX = e.clientX
    // Same direction convention as Cesium's orbit: drag right turns the view right.
    const angle = (-dx / Math.max(1, this.scene.canvas.clientWidth)) * Math.PI * 2
    this.rotateAroundUp(drag.pivot, angle)
    this.headingVelocity = angle
  }

  private onPointerUp(e: PointerEvent): void {
    if (e.pointerId === this.followPointer) this.followPointer = null
    if (this.lookDrag && e.pointerId === this.lookDrag.pointerId) this.lookDrag = null
    if (!this.headingDrag || e.pointerId !== this.headingDrag.pointerId) return
    this.headingDrag = null
    if (Math.abs(this.headingVelocity) > 1e-4 && this.settings.inertia > 0) this.startLoop()
    else this.headingVelocity = 0
  }

  // ───────────────────────────── touch ─────────────────────────────

  /**
   * Touch pointers on the map go to TouchGestures instead of Cesium's camera controller, whose
   * touch handling mixes pinch zoom with tilt and twist, and to the Engine's tap handling.
   */
  private onTouchPointer(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return
    const canvas = this.scene.canvas
    if (e.type === 'pointerdown') {
      if (e.target !== canvas) return
      this.touchIds.add(e.pointerId)
    } else if (!this.touchIds.has(e.pointerId)) {
      return
    }
    if (e.type === 'pointerup' || e.type === 'pointercancel') this.touchIds.delete(e.pointerId)
    e.stopPropagation()
    this.lastTouchAt = performance.now()
    this.mouse = null
    if (this.flyMode) return
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const id = e.pointerId
    const events =
      e.type === 'pointerdown'
        ? this.touch.down(id, x, y, e.timeStamp)
        : e.type === 'pointermove'
          ? this.touch.move(id, x, y, e.timeStamp)
          : e.type === 'pointerup'
            ? this.touch.up(id, x, y, e.timeStamp)
            : this.touch.cancel(id)
    for (const g of events) this.onGesture(g)
  }

  private onGesture(g: GestureEvent): void {
    switch (g.type) {
      case 'touch':
        this.userInput()
        this.headingVelocity = 0
        return
      case 'tap':
        this.callbacks.onTap(new Cartesian2(g.x, g.y))
        return
      case 'tapCancel':
        this.callbacks.onTapCancel()
        return
      case 'doubleTap':
        this.callbacks.onDoubleTap(new Cartesian2(g.x, g.y))
        return
      case 'twoFingerTap':
        void this.zoomBy(TWO_FINGER_TAP_ZOOM)
        return
      case 'begin':
        this.beginTouch(g.mode, g.x, g.y)
        return
      case 'end':
        this.endTouch(g.mode, g.inertia)
        return
    }
    const gesture = this.touchGesture
    if (!gesture) return
    const cam = this.scene.camera
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)
    switch (g.type) {
      case 'pan':
        // Looking around turns the view in place, following the finger like a panorama.
        if (gesture.look) this.lookBy(g.x0 - g.x, g.y0 - g.y)
        else this.panBy(g.x, g.y, g.x0 - g.x, g.y0 - g.y, gesture.anchor)
        break
      case 'pinch':
        this.touchPinch(g.x, g.y, g.x0 - g.x, g.y0 - g.y, g.scale, g.rotation, gesture.anchor)
        break
      case 'tilt':
        // Fingers up tilt toward the horizon (near the ground: look up).
        if (gesture.look) this.lookBy(0, g.dy)
        else this.orbitBy(0, -g.dy, gesture.pivot)
        break
      case 'zoomDrag':
        this.zoomToward(gesture.pivot, Math.exp(-g.dy * TOUCH_ZOOM_RATE))
        break
    }
  }

  private beginTouch(mode: GestureMode, x: number, y: number): void {
    // Pinching at eye level backs out of it, like the mouse wheel.
    this.userInput({ exitEyeLevel: mode === 'pinch' || mode === 'zoomDrag' })
    const anchor = pickSurfaceCpu(this.scene, x, y) ?? null
    // Tilting pivots on the point at the screen center, zooming on the point under the finger.
    const pivot = mode === 'tilt' || !anchor ? cameraTarget(this.scene, true) : anchor
    const look = (mode === 'pan' || mode === 'tilt') && this.looksInPlace(mode === 'pan')
    this.touchGesture = { mode, look, anchor, pivot }
    // Panning keeps the height above ground, like a left-drag.
    if (!look && !this.eyeLevel && (mode === 'pan' || mode === 'pinch')) {
      this.startFollow()
      this.followPointer = TOUCH_FOLLOW
    }
  }

  private endTouch(mode: GestureMode, inertia: GestureInertia | null): void {
    const gesture = this.touchGesture
    this.touchGesture = null
    if (this.followPointer === TOUCH_FOLLOW) this.followPointer = null
    if (!gesture || !inertia || this.settings.inertia <= 0 || (mode !== 'pan' && mode !== 'pinch')) return
    if (Math.hypot(inertia.vx, inertia.vy) < 60 && Math.abs(inertia.vScale) < 0.3 && Math.abs(inertia.vRotation) < 0.3) return
    this.touchFling = { ...inertia, mode, look: gesture.look, anchor: gesture.anchor, pivot: gesture.pivot }
    if (mode === 'pinch' && this.followAgl === null && !this.eyeLevel) this.startFollow()
    let last = performance.now()
    const step = (now: number) => {
      const dt = Math.min(MAX_TICK_SECONDS, (now - last) / 1000)
      last = now
      this.touchFlingRaf = this.touchFlingStep(dt) ? requestAnimationFrame(step) : null
      if (this.touchFlingRaf === null) this.touchFling = null
    }
    this.touchFlingRaf = requestAnimationFrame(step)
  }

  private stopTouchFling(): void {
    if (this.touchFlingRaf !== null) cancelAnimationFrame(this.touchFlingRaf)
    this.touchFlingRaf = null
    this.touchFling = null
  }

  /** One frame of a touch fling: the content keeps flowing through where the fingers lifted. */
  private touchFlingStep(dt: number): boolean {
    const f = this.touchFling
    if (!f) return false
    const cam = this.scene.camera
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)
    const dx = f.vx * dt
    const dy = f.vy * dt
    if (f.mode === 'pan') {
      if (f.look) this.lookBy(-dx, -dy)
      else this.panBy(f.x + dx, f.y + dy, -dx, -dy, f.anchor)
    } else {
      this.touchPinch(f.x + dx, f.y + dy, -dx, -dy, Math.exp(f.vScale * dt), f.vRotation * dt, f.anchor)
    }
    const tau = (TOUCH_INERTIA_TAU * clamp(this.settings.inertia, 0, 0.95)) / 0.8
    const decay = Math.exp(-dt / Math.max(0.01, tau))
    f.vx *= decay
    f.vy *= decay
    f.vRotation *= decay
    // A zoom fling dies down quicker: drifting on toward the ground is unsettling.
    f.vScale *= decay * decay
    return Math.hypot(f.vx, f.vy) > 8 || Math.abs(f.vScale) > 0.02 || Math.abs(f.vRotation) > 0.02
  }

  /**
   * Two fingers: the grabbed point follows their centroid (now at x, y, moved by dx, dy as in
   * panBy), zooms by the change in spread and turns with their twist, all around that point.
   */
  private touchPinch(x: number, y: number, dx: number, dy: number, scale: number, rotation: number, anchor: Cartesian3 | null): void {
    if (dx !== 0 || dy !== 0) this.panBy(x, y, dx, dy, anchor)
    const target = this.grabbedPoint(x, y, anchor)
    if (rotation !== 0) {
      // Over the sky there is no point to turn around: turn in place.
      this.rotateAroundUp(target ?? Cartesian3.clone(this.scene.camera.positionWC), rotation)
    }
    if (scale !== 1) {
      const point = target ?? this.skyPoint(x, y)
      if (point) this.zoomToward(point, 1 / scale)
      // Zooming changes the height on purpose: follow the ground at the new one.
      if (this.followAgl !== null) this.followAgl = Number.NaN
    }
  }

  /** Where the ray through (x, y) meets the sphere through the grabbed point (the point panBy keeps under the fingers). */
  private grabbedPoint(x: number, y: number, anchor: Cartesian3 | null): Cartesian3 | undefined {
    if (!anchor) return undefined
    const ray = this.scene.camera.getPickRay(new Cartesian2(x, y))
    const t = ray && IntersectionTests.raySphere(ray, new BoundingSphere(Cartesian3.ZERO, Cartesian3.magnitude(anchor)))
    return ray && t && t.start > 0 ? Ray.getPoint(ray, t.start) : undefined
  }

  /** Over the sky: a point along the ray through (x, y), as far as the camera is above the ground. */
  private skyPoint(x: number, y: number): Cartesian3 | undefined {
    const cam = this.scene.camera
    const ray = cam.getPickRay(new Cartesian2(x, y))
    if (!ray) return undefined
    const c = Cartographic.fromCartesian(cam.positionWC)
    return Ray.getPoint(ray, Math.max(50, c.height - (this.scene.globeHeight ?? 0)))
  }

  // ───────────────────────────── wheel / trackpad ─────────────────────────────

  /**
   * Mouse wheel: Cesium zooms toward the cursor. Trackpad: two-finger scroll pans
   * (looks around near the ground and in the viewfinder), pinch zooms toward the cursor and Alt/⌥ + scroll orbits.
   */
  private onWheel(e: WheelEvent): void {
    const canvas = this.scene.canvas
    if (e.target !== canvas) return
    if (this.flyMode) return
    const device = this.wheel.classify(e)
    const gesture = this.settings.scrollGesture
    const trackpad = e.ctrlKey ? device === 'trackpad' : gesture === 'pan' || (gesture === 'auto' && device === 'trackpad')
    if (!trackpad) {
      this.userInput({ exitEyeLevel: true })
      // Zooming out backs away along the view, which descends when looking up: keep the
      // height above ground. Zooming in descends on purpose.
      if (e.deltaY > 0) this.startFollow()
      return
    }
    e.preventDefault()
    e.stopPropagation()

    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const scale = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? canvas.clientHeight : 1
    const dx = e.deltaX * scale
    const dy = e.deltaY * scale
    const g = this.touchpad
    const fresh = !g || e.timeStamp - g.time > GESTURE_GAP_MS || Math.hypot(x - g.x, y - g.y) > 4
    if (fresh) this.touchpad = { anchor: pickSurfaceCpu(this.scene, x, y) ?? null, look: this.looksInPlace(!e.altKey), x, y, time: e.timeStamp }
    else g.time = e.timeStamp
    const { anchor, look } = this.touchpad!
    const cam = this.scene.camera
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)

    if (e.ctrlKey) {
      this.userInput({ exitEyeLevel: true })
      this.pinchZoom(x, y, dy, anchor)
    } else if (look) {
      this.userInput()
      this.lookBy(dx, dy)
    } else if (e.altKey) {
      this.userInput()
      this.orbitBy(dx, dy, anchor ?? cameraTarget(this.scene, true))
    } else {
      // Panning keeps the height above ground, like a left-drag.
      this.userInput({ keepFollow: !fresh })
      if (fresh || this.followAgl === null) this.startFollow()
      this.panBy(x, y, dx, dy, anchor)
    }
  }

  /**
   * Moves the view so the ground follows the fingers: the point under the cursor + delta comes
   * to the cursor. Rotates the camera about the Earth's center, on a sphere through the grabbed
   * point, so it works from street level to the whole globe.
   */
  private panBy(x: number, y: number, dx: number, dy: number, anchor: Cartesian3 | null): void {
    const cam = this.scene.camera
    const radius = anchor ? Cartesian3.magnitude(anchor) : 0
    if (anchor && radius < Cartesian3.magnitude(cam.positionWC) - 0.5) {
      const sphere = new BoundingSphere(Cartesian3.ZERO, radius)
      const hit = (px: number, py: number): Cartesian3 | undefined => {
        const ray = cam.getPickRay(new Cartesian2(px, py))
        const t = ray && IntersectionTests.raySphere(ray, sphere)
        return ray && t && t.start > 0 ? Ray.getPoint(ray, t.start) : undefined
      }
      const a = hit(x, y)
      const b = hit(x + dx, y + dy)
      if (a && b) {
        const axis = Cartesian3.cross(a, b, new Cartesian3())
        if (Cartesian3.magnitudeSquared(axis) === 0) return
        let angle = Cartesian3.angleBetween(a, b)
        const step = Cartesian3.distance(a, b)
        const maxStep = MAX_PAN_STEP * Cartesian3.distance(cam.positionWC, a)
        if (step > maxStep) angle *= maxStep / step
        this.orbit(Cartesian3.ZERO, Cartesian3.normalize(axis, axis), angle)
        this.levelRoll()
        this.enforceClearance(false)
        return
      }
    }
    // Over the sky: slide along the ground at a rate set by the height above it.
    const c = Cartographic.fromCartesian(cam.positionWC)
    const ground = this.scene.globeHeight
    const agl = Math.max(1, ground !== undefined && Number.isFinite(ground) ? c.height - ground : c.height)
    const fov = cam.frustum instanceof PerspectiveFrustum ? (cam.frustum.fov ?? ORBIT_FOV) : ORBIT_FOV
    const canvas = this.scene.canvas
    const perPixel = (2 * agl * Math.tan(fov / 2)) / Math.max(1, canvas.clientWidth, canvas.clientHeight)
    const up = this.localUp()
    const dir = Math.abs(Cartesian3.dot(cam.directionWC, up)) > 0.98 ? cam.upWC : cam.directionWC
    const forward = Cartesian3.subtract(dir, Cartesian3.multiplyByScalar(up, Cartesian3.dot(dir, up), new Cartesian3()), new Cartesian3())
    Cartesian3.normalize(forward, forward)
    const right = Cartesian3.normalize(Cartesian3.cross(forward, up, new Cartesian3()), new Cartesian3())
    const move = Cartesian3.multiplyByScalar(right, dx * perPixel, new Cartesian3())
    Cartesian3.add(move, Cartesian3.multiplyByScalar(forward, -dy * perPixel, new Cartesian3()), move)
    Cartesian3.add(cam.position, move, cam.position)
    this.enforceClearance(false)
    this.scene.requestRender()
  }

  /** Pinch: zoom toward the grabbed point (or along the ray to the cursor over the sky). */
  private pinchZoom(x: number, y: number, delta: number, anchor: Cartesian3 | null): void {
    const target = anchor ?? this.skyPoint(x, y)
    if (target) this.zoomToward(target, Math.exp(clamp(delta * PINCH_RATE, -0.5, 0.5)))
  }

  /** Moves the camera toward (factor < 1) or away from `target`, which stays where it is on screen. */
  private zoomToward(target: Cartesian3, factor: number): void {
    const cam = this.scene.camera
    const offset = Cartesian3.subtract(cam.positionWC, target, new Cartesian3())
    const distance = Cartesian3.magnitude(offset)
    if (distance === 0) return
    const next = Math.max(distance * factor, Math.min(distance, this.settings.minClearance))
    const position = Cartesian3.add(target, Cartesian3.multiplyByScalar(offset, next / distance, offset), new Cartesian3())
    const height = Cartographic.fromCartesian(position)?.height ?? 0
    if (factor > 1 && height > this.scene.screenSpaceCameraController.maximumZoomDistance) return
    Cartesian3.clone(position, cam.position)
    this.enforceClearance(false)
    this.scene.requestRender()
  }

  /** Alt/⌥ + scroll: sideways turns the heading, up/down tilts, both around the grabbed point. */
  private orbitBy(dx: number, dy: number, pivot: Cartesian3): void {
    const cam = this.scene.camera
    const canvas = this.scene.canvas
    // Natural scrolling: the fingers move opposite to the deltas. Like a drag, fingers right
    // turn the view right and fingers up tilt it toward the horizon.
    const heading = (dx / Math.max(1, canvas.clientWidth)) * Math.PI * 2
    if (heading !== 0) this.rotateAroundUp(pivot, heading)
    const pitch = clamp(cam.pitch + (dy / Math.max(1, canvas.clientHeight)) * Math.PI, -CesiumMath.PI_OVER_TWO + 0.001, Math.max(MAX_ORBIT_TILT, cam.pitch))
    if (pitch !== cam.pitch) this.orbit(pivot, Cartesian3.clone(cam.rightWC), pitch - cam.pitch)
    this.enforceClearance(false)
  }

  /** Looking around: scroll and drags move the view like a panorama, turning in place. */
  private lookBy(dx: number, dy: number): void {
    const frustum = this.scene.camera.frustum
    const fov = frustum instanceof PerspectiveFrustum ? (frustum.fov ?? ORBIT_FOV) : ORBIT_FOV
    const canvas = this.scene.canvas
    // Cesium's fov spans the longer side.
    const perPixel = fov / Math.max(1, canvas.clientWidth, canvas.clientHeight)
    this.turn(this.localUp(), -dx * perPixel)
    this.pitchBy(-dy * perPixel)
  }

  /** Clears the slight roll that rotating about the Earth's center leaves on an ellipsoid. */
  private levelRoll(): void {
    const cam = this.scene.camera
    const roll = CesiumMath.negativePiToPi(cam.roll)
    if (Math.abs(roll) < 1e-6 || Math.abs(roll) > 0.02 || Math.abs(cam.pitch) > CesiumMath.toRadians(88)) return
    cam.setView({ orientation: { heading: cam.heading, pitch: cam.pitch, roll: 0 } })
  }

  // ───────────────────────────── fly mode ─────────────────────────────

  toggleFlyMode(): void {
    if (this.flyMode) {
      document.exitPointerLock()
    } else {
      this.userInput({ exitEyeLevel: false })
      void this.scene.canvas.requestPointerLock()
    }
  }

  private onPointerLockChange(): void {
    const active = document.pointerLockElement === this.scene.canvas
    if (active === this.flyMode) return
    this.flyMode = active
    this.lockedMouse.reset()
    this.endFollow()
    this.scene.screenSpaceCameraController.enableInputs = !active
    if (!active) this.keys.clear()
    this.easeFov(this.targetFov())
    this.callbacks.onFlyModeChange(active)
  }

  /** The field of view of the current navigation mode, without an override (radians). */
  private defaultFov(): number {
    return this.flyMode ? focalLengthToFov(FLY_FOCAL_LENGTH) : ORBIT_FOV
  }

  private targetFov(): number {
    return this.fovOverride ?? this.defaultFov()
  }

  /**
   * Viewfinder mode: holds the field of view at `fov` (radians, Cesium's `fov`: across the
   * longer side of the view) through fly mode changes; null returns to the mode's default.
   * Eases when asked (switching on / off), else snaps (dragging the focal length, resizing).
   */
  setFovOverride(fov: number | null, ease: boolean): void {
    this.fovOverride = fov
    if (ease) {
      this.easeFov(this.targetFov())
      return
    }
    if (this.fovRaf !== null) cancelAnimationFrame(this.fovRaf)
    this.fovRaf = null
    const frustum = this.scene.camera.frustum
    if (frustum instanceof PerspectiveFrustum) frustum.fov = this.targetFov()
    this.scene.requestRender()
  }

  /** The field of view is still easing to its target. */
  get fovEasing(): boolean {
    return this.fovRaf !== null
  }

  /**
   * Looking around turns the view by a fixed angle per pixel or second: through a long lens
   * that is far too fast, so it slows down in proportion to the narrower field of view.
   */
  private lookScale(): number {
    const frustum = this.scene.camera.frustum
    const fov = frustum instanceof PerspectiveFrustum ? (frustum.fov ?? ORBIT_FOV) : ORBIT_FOV
    return Math.min(1, fov / this.defaultFov())
  }

  /** Eases the field of view to `target` (radians) instead of snapping. */
  private easeFov(target: number): void {
    const frustum = this.scene.camera.frustum
    if (!(frustum instanceof PerspectiveFrustum)) return
    if (this.fovRaf !== null) cancelAnimationFrame(this.fovRaf)
    const from = frustum.fov ?? ORBIT_FOV
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / FOV_EASE_MS)
      // The last frame lands on the target exactly (from + (target − from) can be off by an ulp).
      frustum.fov = t < 1 ? from + (target - from) * EasingFunction.QUADRATIC_IN_OUT(t) : target
      this.scene.requestRender()
      this.fovRaf = t < 1 ? requestAnimationFrame(step) : null
    }
    this.fovRaf = requestAnimationFrame(step)
  }

  private onFlyLook(e: MouseEvent): void {
    if (!this.flyMode) return
    const move = this.lockedMouse.movement(e.movementX, e.movementY, window.innerWidth, window.innerHeight)
    if (!move) return
    const sensitivity = 0.0022 * this.lookScale()
    // Mouse right turns right (clockwise from above = negative about the local up axis).
    this.turn(this.localUp(), -move.x * sensitivity)
    const dy = (this.settings.invertFlyY ? 1 : -1) * move.y * sensitivity
    this.pitchBy(dy)
  }

  // ───────────────────────────── per-frame movement ─────────────────────────────

  private startLoop(): void {
    if (this.raf !== null) return
    this.lastTick = performance.now()
    this.tickGround = undefined
    this.speed.reset()
    this.ahead = null
    this.lastAgl = null
    const step = (now: number) => {
      // Real elapsed time, so speed doesn't drop with the frame rate; capped so a stall (a
      // blocked main thread) doesn't turn into one big jump.
      const dt = Math.min(MAX_TICK_SECONDS, (now - this.lastTick) / 1000)
      this.lastTick = now
      const active = this.tick(dt)
      this.raf = active ? requestAnimationFrame(step) : null
    }
    this.raf = requestAnimationFrame(step)
  }

  private localUp(position = this.scene.camera.positionWC): Cartesian3 {
    return this.scene.ellipsoid.geodeticSurfaceNormal(position, new Cartesian3())
  }

  /**
   * Rotates the view in place about `axis` by `angle` using the right-hand rule.
   * (Cesium's Camera#look rotates by -angle, which is easy to get backwards.)
   */
  private turn(axis: Cartesian3, angle: number): void {
    this.scene.camera.look(axis, -angle)
    this.scene.requestRender()
  }

  /**
   * Positive delta pitches up; clamped short of straight up/down so heading stays defined,
   * and outside fly mode to MAX_ORBIT_PITCH_UP (a view already above it can only come down).
   */
  private pitchBy(delta: number): void {
    const cam = this.scene.camera
    const up = this.flyMode ? CesiumMath.PI_OVER_TWO - 0.01 : Math.max(MAX_ORBIT_PITCH_UP, cam.pitch)
    const next = clamp(cam.pitch + delta, -CesiumMath.PI_OVER_TWO + 0.01, up)
    this.turn(Cartesian3.clone(cam.rightWC), next - cam.pitch)
  }

  // ───────────────────────────── terrain following ─────────────────────────────

  /** Records the height above ground to keep (now if the ground is known, else next frame). */
  private startFollow(): void {
    this.followAgl = Number.NaN
    this.followTerrain()
  }

  private endFollow(): void {
    this.followAgl = null
    this.followPointer = null
  }

  /** Lifts the camera back to the recorded height above ground where the ground rose. */
  private followTerrain(): void {
    if (this.followAgl === null || this.flyMode) return
    const cam = this.scene.camera
    // Cesium already samples the surface below the camera every frame (for its own collision).
    const ground = this.scene.globeHeight
    if (ground === undefined || !Number.isFinite(ground) || ground < -1000) return
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) return
    const c = Cartographic.fromCartesian(cam.positionWC)
    if (!c) return
    const minimum = this.eyeLevel ? EYE_HEIGHT : this.settings.minClearance
    const rise = ground - this.followGround
    const moved = Cartesian3.distance(cam.positionWC, this.followPosition)
    this.followGround = ground
    Cartesian3.clone(cam.positionWC, this.followPosition)
    // Recording, or the ground jumped up far more than the camera moved: finer tiles replaced
    // coarse ones (which sag below the real surface), not ground rising along the path. Keep
    // the height above the corrected ground instead of lifting the camera by the correction.
    if (Number.isNaN(this.followAgl) || rise > Math.max(1, 2 * moved)) {
      this.followAgl = Math.max(c.height - ground, minimum)
      return
    }
    const height = ground + this.followAgl
    if (c.height >= height - 0.05) return
    c.height = height
    Cartographic.toCartesian(c, this.scene.ellipsoid, cam.position)
  }

  /** Returns true while there is still something to animate. */
  private tick(dt: number): boolean {
    const cam = this.scene.camera
    let active = false

    // Heading inertia after a heading drag.
    if (!this.headingDrag && Math.abs(this.headingVelocity) > 1e-5 && this.headingPivot) {
      this.rotateAroundUp(this.headingPivot, this.headingVelocity)
      this.headingVelocity *= Math.pow(this.settings.inertia * 0.94, dt * 60)
      active = true
    } else if (!this.headingDrag) {
      this.headingVelocity = 0
    }

    if (this.keys.size === 0) {
      this.tickGround = undefined
      return active
    }
    active = true
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)

    const k = (code: string) => (this.keys.has(code) ? 1 : 0)
    const carto = Cartographic.fromCartesian(cam.positionWC)
    const up = this.localUp()
    let forward: Cartesian3
    let right: Cartesian3
    if (this.flyMode) {
      forward = Cartesian3.clone(cam.directionWC)
      right = Cartesian3.clone(cam.rightWC)
    } else {
      // Ground-relative: move parallel to the surface regardless of tilt.
      const dir = Math.abs(Cartesian3.dot(cam.directionWC, up)) > 0.98 ? cam.upWC : cam.directionWC
      forward = Cartesian3.subtract(dir, Cartesian3.multiplyByScalar(up, Cartesian3.dot(dir, up), new Cartesian3()), new Cartesian3())
      Cartesian3.normalize(forward, forward)
      right = Cartesian3.normalize(Cartesian3.cross(forward, up, new Cartesian3()), new Cartesian3())
    }
    const f = k('KeyW') - k('KeyS')
    const r = k('KeyD') - k('KeyA')
    const v = k('KeyE') - k('KeyQ')
    const travel = Cartesian3.multiplyByScalar(forward, f, new Cartesian3())
    Cartesian3.add(travel, Cartesian3.multiplyByScalar(right, r, new Cartesian3()), travel)
    Cartesian3.add(travel, Cartesian3.multiplyByScalar(up, v, new Cartesian3()), travel)
    const moving = Cartesian3.magnitudeSquared(travel) > 1e-12
    if (moving) Cartesian3.normalize(travel, travel)
    const boost = this.shift ? 4 : this.alt ? 0.2 : 1
    const mult = this.settings.speedMultiplier * boost
    let speed = 6 * mult
    if (!this.eyeLevel) {
      const reference = this.speed.update(this.measureClearance(carto, moving ? travel : null), dt)
      speed = MovementSpeed.speedFor(reference ?? Math.max(carto.height, 1)) * mult
    }
    // Climbing or descending on purpose: follow the ground at the new height.
    if (v !== 0 && this.followAgl !== null) this.followAgl = Number.NaN
    const move = new Cartesian3()
    Cartesian3.add(move, Cartesian3.multiplyByScalar(forward, f, new Cartesian3()), move)
    Cartesian3.add(move, Cartesian3.multiplyByScalar(right, r, new Cartesian3()), move)
    if (Cartesian3.magnitude(move) > 1) Cartesian3.normalize(move, move)
    Cartesian3.multiplyByScalar(move, speed * dt, move)
    Cartesian3.add(move, Cartesian3.multiplyByScalar(up, v * speed * dt, new Cartesian3()), move)
    Cartesian3.add(cam.position, move, cam.position)

    // Arrow keys look around (heading around the local vertical keeps the horizon level).
    const lookRate = (this.shift ? 120 : this.alt ? 20 : 60) * (Math.PI / 180) * dt * this.lookScale()
    const yaw = k('ArrowLeft') - k('ArrowRight')
    if (yaw) this.turn(this.localUp(), yaw * lookRate)
    const pitch = k('ArrowUp') - k('ArrowDown')
    if (pitch) this.pitchBy(pitch * lookRate)

    this.tickGround = this.enforceClearance(f !== 0 || r !== 0)
    this.scene.requestRender()
    return active
  }

  /**
   * How much room the camera has (meters, null when unknown): its height above the ground
   * below, or the distance to the first surface along the direction of travel if that's less.
   */
  private measureClearance(carto: Cartographic, travel: Cartesian3 | null): number | null {
    // Ground below: last tick's clearance sample, else Cesium's own per-frame one. Never a
    // guess: unknown ground must not read as sea level (that made speed surge).
    const ground = this.tickGround ?? this.scene.globeHeight
    if (ground !== undefined && Number.isFinite(ground) && ground > -1000) this.lastAgl = carto.height - ground
    let clearance = this.lastAgl
    if (!travel) {
      this.ahead = null
    } else {
      const now = performance.now()
      if (now - this.aheadAt >= AHEAD_PROBE_MS) {
        this.aheadAt = now
        const origin = this.scene.camera.positionWC
        const hit = raycastSurface(this.scene, new Ray(Cartesian3.clone(origin), Cartesian3.clone(travel)))
        this.ahead = hit ? Cartesian3.distance(hit, origin) : null
      }
    }
    // The distance ahead only ever lowers it: alone it would be the whole valley's length.
    if (this.ahead !== null && clearance !== null) clearance = Math.min(clearance, this.ahead)
    return clearance
  }

  /**
   * Keeps the camera above the surface; in eye-level mode, follows the ground. Returns the
   * ground height below the camera, when known.
   */
  private enforceClearance(movedHorizontally: boolean): number | undefined {
    const cam = this.scene.camera
    const c = Cartographic.fromCartesian(cam.positionWC)
    const ground = surfaceHeight(this.scene, toDeg(c.longitude), toDeg(c.latitude))
    if (ground === undefined) return undefined
    const minHeight = ground + (this.eyeLevel ? EYE_HEIGHT : this.settings.minClearance)
    if (this.eyeLevel && movedHorizontally) c.height = ground + EYE_HEIGHT
    else if (c.height < minHeight) c.height = minHeight
    else return ground
    Cartographic.toCartesian(c, this.scene.ellipsoid, cam.position)
    return ground
  }

  // ───────────────────────────── orbit helpers ─────────────────────────────

  /** Rotates the camera rigidly about `axis` through `pivot` (right-hand rule). */
  private orbit(pivot: Cartesian3, axis: Cartesian3, angle: number): void {
    const cam = this.scene.camera
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)
    const m = Matrix3.fromQuaternion(Quaternion.fromAxisAngle(axis, angle, scratchQuat), scratchMatrix)
    const rel = Cartesian3.subtract(cam.position, pivot, new Cartesian3())
    Matrix3.multiplyByVector(m, rel, rel)
    Cartesian3.add(pivot, rel, cam.position)
    Matrix3.multiplyByVector(m, cam.direction, cam.direction)
    Matrix3.multiplyByVector(m, cam.up, cam.up)
    Matrix3.multiplyByVector(m, cam.right, cam.right)
    this.scene.requestRender()
  }

  private rotateAroundUp(pivot: Cartesian3, angle: number): void {
    this.orbit(pivot, this.localUp(pivot), angle)
  }

  /** Runs `frame(progress)` with easing over `ms`; cancelled by any user input. */
  private animate(ms: number, frame: (eased: number, prevEased: number) => void): Promise<void> {
    this.endFollow()
    this.dropLanding()
    const token = ++this.animationToken
    const start = performance.now()
    let prev = 0
    return new Promise((resolve) => {
      const step = (now: number) => {
        if (token !== this.animationToken) return resolve()
        const t = Math.min(1, (now - start) / ms)
        const eased = EasingFunction.QUADRATIC_IN_OUT(t)
        frame(eased, prev)
        prev = eased
        this.scene.requestRender()
        if (t < 1) requestAnimationFrame(step)
        else resolve()
      }
      requestAnimationFrame(step)
    })
  }

  private pivot(): Cartesian3 {
    return cameraTarget(this.scene)
  }

  private turnHeadingInPlace(angle: number): void {
    const cam = this.scene.camera
    if (!Matrix4.equals(cam.transform, Matrix4.IDENTITY)) cam.lookAtTransform(Matrix4.IDENTITY)
    this.turn(this.localUp(), angle)
  }

  /** N: face north, turning in place while standing / in viewfinder, else orbiting around the screen center. */
  resetNorth(): Promise<void> {
    this.scene.camera.cancelFlight()
    const pivot = this.looksInPlace(true) ? null : this.pivot()
    let heading = this.scene.camera.heading
    if (heading > Math.PI) heading -= 2 * Math.PI
    return this.animate(450, (e, p) => {
      const step = heading * (e - p)
      if (pivot) this.rotateAroundUp(pivot, step)
      else this.turnHeadingInPlace(step)
    })
  }

  rotateHeadingBy(angle: number): void {
    if (this.looksInPlace(true)) this.turnHeadingInPlace(angle)
    else this.rotateAroundUp(this.pivot(), angle)
  }

  /** U: look straight down at the point at the screen center. */
  resetTilt(): Promise<void> {
    return this.tiltTo(-90)
  }

  /** Tilt widget: toggles top-down / oblique. */
  toggleTilt(): Promise<void> {
    return this.tiltTo(toDeg(this.scene.camera.pitch) < -80 ? -35 : -90)
  }

  private tiltTo(pitchDeg: number): Promise<void> {
    this.scene.camera.cancelFlight()
    this.setEyeLevel(false)
    const cam = this.scene.camera
    const pivot = this.pivot()
    const delta = toRad(pitchDeg) - cam.pitch
    const axis = Cartesian3.clone(cam.rightWC)
    return this.animate(500, (e, p) => {
      this.orbit(pivot, axis, delta * (e - p))
      this.enforceClearance(false)
    })
  }

  /** R: level the horizon at the current position. */
  levelHorizon(): Promise<void> {
    const cam = this.scene.camera
    cam.cancelFlight()
    const start = cam.pitch
    // Track the absolute target so clamping near straight-down can't accumulate error.
    return this.animate(450, (e) => this.pitchBy(start * (1 - e) - cam.pitch))
  }

  zoomBy(factor: number): Promise<void> {
    this.scene.camera.cancelFlight()
    this.setEyeLevel(false)
    const cam = this.scene.camera
    const pivot = this.pivot()
    const start = Cartesian3.clone(cam.positionWC)
    const offset = Cartesian3.subtract(start, pivot, new Cartesian3())
    const minDist = this.settings.minClearance * 2
    const dist = Cartesian3.magnitude(offset)
    const target = Math.max(minDist, dist * factor)
    return this.animate(350, (e) => {
      const d = dist + (target - dist) * e
      const pos = Cartesian3.add(pivot, Cartesian3.multiplyByScalar(Cartesian3.normalize(offset, new Cartesian3()), d, new Cartesian3()), new Cartesian3())
      Cartesian3.clone(pos, cam.position)
      this.enforceClearance(false)
    })
  }

  // ───────────────────────────── eye level ─────────────────────────────

  private setEyeLevel(active: boolean): void {
    if (this.eyeLevel === active) return
    this.eyeLevel = active
    const c = this.scene.screenSpaceCameraController
    c.minimumZoomDistance = active ? EYE_HEIGHT * 0.8 : this.settings.minClearance
    if (!active) this.lookDrag = null
    this.callbacks.onEyeLevelChange(active)
  }

  /**
   * The rail button and G: stand at `spot` (a dropped pin) or under the cursor; when already
   * standing there, leave eye level again. A pin dropped somewhere else while at eye level
   * moves you to it rather than leaving.
   */
  toggleEyeLevel(spot?: Cartesian3): Promise<void> {
    if (this.eyeLevel) {
      const here = this.surfacePoint(this.scene.camera.positionWC)
      const elsewhere = spot !== undefined && Cartesian3.distance(here, this.surfacePoint(spot)) > PIN_REACHED_M
      if (!elsewhere) return this.leaveEyeLevel()
    }
    return this.goToEyeLevel(spot)
  }

  /**
   * Readouts report the height above ground: well above standing height (rising with E,
   * say), the camera is no longer at eye level even though no exit action ran.
   */
  noteHeightAboveGround(agl: number | null): void {
    if (this.eyeLevel && agl !== null && agl > EYE_LEVEL_MAX_AGL) this.setEyeLevel(false)
  }

  /**
   * Drops the camera to standing height and levels the horizon — "what would I see from
   * here". Stands at `spot` when given (a dropped pin), else at the point under the cursor
   * (or screen center). `look` (degrees) faces a given direction instead of keeping the heading.
   */
  async goToEyeLevel(spot?: Cartesian3, look?: { heading: number; pitch: number; eyeHeight?: number }): Promise<void> {
    this.endFollow()
    let hit = spot
    if (!hit) {
      const canvas = this.scene.canvas
      const at = this.mouse ?? { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }
      hit = pickSurface(this.scene, at.x, at.y) ?? this.pivot()
    }
    const c = Cartographic.fromCartesian(hit)
    // Off at once from the height that was clicked; the exact one takes a moment to load.
    const ground = c.height
    const actual = this.callbacks.sampleGround(toDeg(c.longitude), toDeg(c.latitude))
    const cam = this.scene.camera
    if (this.eyeLevel && this.eyeLevelReturn) {
      // Moving between pins at eye level: leaving returns to the view from before the first.
      this.eyeLevelReturn.spot = Cartesian3.fromRadians(c.longitude, c.latitude, ground)
    } else {
      this.eyeLevelReturn = {
        position: Cartesian3.clone(cam.positionWC),
        heading: cam.heading,
        pitch: cam.pitch,
        roll: cam.roll,
        spot: Cartesian3.fromRadians(c.longitude, c.latitude, ground)
      }
    }
    const heightOffset = look?.eyeHeight !== undefined && Number.isFinite(look.eyeHeight) ? Math.max(0.2, look.eyeHeight) : EYE_HEIGHT
    const controller = this.scene.screenSpaceCameraController
    controller.minimumZoomDistance = Math.min(EYE_HEIGHT, heightOffset) * 0.8
    // Keep the heading so the view looks across the point, in the direction you were facing.
    const { arrived, settled } = this.fly(1.6, { estimate: ground, actual }, (flight) =>
      cam.flyTo({
        destination: Cartesian3.fromRadians(c.longitude, c.latitude, ground + heightOffset),
        orientation: look ? { heading: toRad(look.heading), pitch: toRad(look.pitch), roll: 0 } : { heading: cam.heading, pitch: 0, roll: 0 },
        ...flight
      })
    )
    if ((await arrived) && heightOffset <= EYE_LEVEL_MAX_AGL) this.setEyeLevel(true)
    else controller.minimumZoomDistance = this.settings.minClearance
    await settled
  }

  /**
   * Back up from eye level: to the view you came from if you're still near where you stood,
   * otherwise to an overview of where you are now (keeping the heading).
   */
  async leaveEyeLevel(): Promise<void> {
    this.endFollow()
    const cam = this.scene.camera
    cam.cancelFlight()
    const back = this.eyeLevelReturn
    this.eyeLevelReturn = null
    this.setEyeLevel(false)
    const here = Cartographic.fromCartesian(cam.positionWC)
    const stillThere = back && Cartesian3.distance(Cartesian3.fromRadians(here.longitude, here.latitude, 0), this.surfacePoint(back.spot)) < 200
    this.dropLanding()
    await new Promise<void>((resolve) => {
      if (back && stillThere) {
        this.flightGround = null
        cam.flyTo({
          destination: back.position,
          orientation: { heading: back.heading, pitch: back.pitch, roll: back.roll },
          duration: 1.4,
          complete: () => resolve(),
          cancel: () => resolve()
        })
      } else {
        this.flightGround = Math.max(0, here.height - EYE_HEIGHT)
        const ground = Cartesian3.fromRadians(here.longitude, here.latitude, this.flightGround)
        cam.flyToBoundingSphere(new BoundingSphere(ground, 0), {
          offset: new HeadingPitchRange(cam.heading, toRad(-35), 600),
          duration: 1.4,
          complete: () => resolve(),
          cancel: () => resolve()
        })
      }
    })
  }

  /** The point at height 0 below a position (for horizontal distances). */
  private surfacePoint(p: Cartesian3): Cartesian3 {
    const c = Cartographic.fromCartesian(p)
    return Cartesian3.fromRadians(c.longitude, c.latitude, 0)
  }

  // ───────────────────────────── flights ─────────────────────────────

  private flightDuration(destination: Cartesian3): number {
    const d = Cartesian3.distance(this.scene.camera.positionWC, destination)
    return clamp(0.8 + Math.log10(1 + d / 500) * 0.9, 0.8, 5)
  }

  /**
   * Starts a flight. `ground` at its end may still be being looked up: the flight takes off at
   * its estimate and is corrected on the way. `arrived`: whether it got there; `settled`: once
   * it also stands at the right height.
   */
  private fly(
    duration: number,
    ground: number | LandingGround | null,
    takeOff: (flight: { duration: number; complete: () => void; cancel: () => void }) => void
  ): { arrived: Promise<boolean>; settled: Promise<void> } {
    this.dropLanding()
    this.flightGround = typeof ground === 'object' ? (ground?.estimate ?? null) : ground
    const landing =
      typeof ground === 'object' && ground
        ? new LandingHeight(this.scene, ground, performance.now() + duration * 1000, (height) => (this.flightGround = height))
        : null
    const arrived = new Promise<boolean>((resolve) => {
      takeOff({
        duration,
        complete: () => {
          landing?.land()
          resolve(true)
        },
        cancel: () => {
          landing?.stop()
          resolve(false)
        }
      })
    })
    // Taking off has cancelled the flight before, if there was one.
    this.landing = landing
    return { arrived, settled: landing?.settled ?? arrived.then(() => undefined) }
  }

  private dropLanding(): void {
    this.landing?.stop()
    this.landing = null
  }

  /** `ground`: ellipsoidal ground height at the destination, if known. */
  async flyToView(view: CameraView, duration?: number, ground: number | LandingGround | null = null): Promise<void> {
    this.endFollow()
    this.setEyeLevel(false)
    const destination = Cartesian3.fromDegrees(view.longitude, view.latitude, view.height)
    const { settled } = this.fly(duration ?? this.flightDuration(destination), ground, (flight) =>
      this.scene.camera.flyTo({
        destination,
        orientation: { heading: toRad(view.heading), pitch: toRad(view.pitch), roll: toRad(view.roll) },
        ...flight
      })
    )
    await settled
  }

  setView(view: CameraView): void {
    // A flight or eased move still running would carry on from where it was and undo this.
    this.scene.camera.cancelFlight()
    this.dropLanding()
    this.animationToken++
    this.endFollow()
    this.scene.camera.setView({
      destination: Cartesian3.fromDegrees(view.longitude, view.latitude, view.height),
      orientation: { heading: toRad(view.heading), pitch: toRad(view.pitch), roll: toRad(view.roll) }
    })
  }

  /** Restores eye-level input mode without moving the camera (used after exact view reconstruction). */
  restoreEyeLevel(active: boolean): void {
    this.eyeLevelReturn = null
    this.setEyeLevel(active)
  }

  /** Flies to a geographic location with an eased arc. */
  async flyToLocation(latitude: number, longitude: number, opts: FlyToLocationOptions = {}): Promise<void> {
    this.endFollow()
    this.setEyeLevel(false)
    const { groundHeight } = opts
    const ground = (typeof groundHeight === 'object' ? groundHeight.estimate : groundHeight) ?? 0
    const cam = this.scene.camera
    if (opts.altitude !== undefined) {
      return this.flyToView({
        longitude,
        latitude,
        height: ground + Math.max(opts.altitude, EYE_HEIGHT),
        heading: opts.heading ?? 0,
        pitch: opts.pitch ?? -20,
        roll: 0
      }, undefined, groundHeight)
    }
    const center = Cartesian3.fromDegrees(longitude, latitude, ground)
    const range = Math.max(opts.range ?? 6000, 50)
    const heading = opts.heading !== undefined ? toRad(opts.heading) : cam.heading
    const pitch = toRad(opts.pitch ?? -38)
    const { settled } = this.fly(this.flightDuration(center), groundHeight ?? null, (flight) =>
      cam.flyToBoundingSphere(new BoundingSphere(center, 0), { offset: new HeadingPitchRange(heading, pitch, range), ...flight })
    )
    await settled
  }

  /** Double-click: fly closer to the clicked point, keeping the heading. */
  flyToPoint(windowPosition: Cartesian2): void {
    const hit = pickSurface(this.scene, windowPosition.x, windowPosition.y)
    if (!hit) return
    this.endFollow()
    this.setEyeLevel(false)
    const cam = this.scene.camera
    const distance = Cartesian3.distance(cam.positionWC, hit)
    const range = Math.max(distance * 0.4, 40)
    const pitch = Math.min(cam.pitch, toRad(-25))
    this.dropLanding()
    this.flightGround = Cartographic.fromCartesian(hit)?.height ?? null
    cam.flyToBoundingSphere(new BoundingSphere(hit, 0), {
      offset: new HeadingPitchRange(cam.heading, pitch, range),
      duration: clamp(0.6 + Math.log10(1 + distance / 1000) * 0.6, 0.6, 2.5)
    })
  }
}
