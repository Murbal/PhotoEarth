import { RequestScheduler, TaskProcessor, type CesiumWidget, type Scene } from 'cesium'

/**
 * How long (ms) the animation loop keeps ticking after the last rendered frame or wake event
 * before parking. Must outlast Cesium's 200 ms `foveatedTimeDelay` so deferred peripheral 3D
 * tiles are still requested after the camera stops.
 */
export const IDLE_COOLDOWN_MS = 1000

interface SceneInternals {
  _renderRequested?: boolean
  _picking?: { _mostDetailedRayPicks?: readonly unknown[] }
  screenSpaceCameraController?: { _aggregator?: { anyButtonDown?: boolean } }
}

interface TilesetLike {
  show?: boolean
  tilesLoaded?: boolean
}

export interface RenderLoopOptions {
  /** Idle period before stopping rAF (ms). Defaults to `IDLE_COOLDOWN_MS`. */
  cooldownMs?: number
  /** Clock function (ms). Defaults to `() => performance.now()`. */
  now?: () => number
  /** Called once if rendering fails or the graphics context is lost: the loop has stopped for good. */
  onHalt?: (error: unknown) => void
}

/**
 * Replaces CesiumWidget's unconditional `requestAnimationFrame` loop.
 *
 * Cesium's `requestRenderMode: true` skips WebGL drawing when the scene is unchanged, but
 * `CesiumWidget`'s default render loop still calls `requestAnimationFrame` on every vsync
 * forever. That keeps Chromium's BeginFrame / Compositor / GPU IPC pipeline awake at 60–240 Hz
 * even when nothing is moving (~10% of a core at 60 Hz, ~20%+ on high-refresh displays).
 *
 * This loop drives `widget.resize()` + `widget.render()` at full refresh rate while active,
 * then stops scheduling `requestAnimationFrame` once the scene has been idle for `cooldownMs`
 * with no pending renders, tweens, network/worker activity, tile loads, or held inputs. Any
 * render request, camera/tween mutation, async Cesium completion, resize, or canvas input
 * wakes it on the very next vsync.
 */
export class RenderLoop {
  private readonly scene: Scene
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly onHalt?: (error: unknown) => void
  private readonly disposers: Array<() => void> = []
  private readonly activePointers = new Set<number>()
  private raf: number | null = null
  private activeUntil = 0
  private inTick = false
  private halted = false
  private destroyed = false

  constructor(
    private readonly widget: CesiumWidget,
    options: RenderLoopOptions = {}
  ) {
    this.scene = widget.scene
    this.cooldownMs = options.cooldownMs ?? IDLE_COOLDOWN_MS
    this.now = options.now ?? (() => performance.now())
    this.onHalt = options.onHalt
    this.attach()
    this.wake()
  }

  /** Whether a `requestAnimationFrame` callback is currently scheduled. */
  get running(): boolean {
    return this.raf !== null
  }

  /** Wakes the render loop immediately and resets the idle cooldown window. */
  wake = (): void => {
    if (this.destroyed || this.halted) return
    this.activeUntil = Math.max(this.activeUntil, this.now() + this.cooldownMs)
    if (!this.inTick && this.raf === null) this.schedule()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf)
      this.raf = null
    }
    this.activePointers.clear()
    for (let i = this.disposers.length - 1; i >= 0; i--) this.disposers[i]()
    this.disposers.length = 0
  }

  private halt(error: unknown): void {
    if (this.halted) return
    this.halted = true
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf)
      this.raf = null
    }
    console.error('[photoearth] render error', error)
    this.onHalt?.(error)
  }

  private schedule(): void {
    if (this.destroyed || this.halted || this.raf !== null) return
    this.raf = requestAnimationFrame(this.tick)
  }

  private tick = (): void => {
    this.raf = null
    if (this.destroyed || this.halted || this.widget.isDestroyed()) return
    this.inTick = true
    try {
      this.widget.resize()
      this.widget.render()
    } catch (error) {
      this.halt(error)
    } finally {
      this.inTick = false
    }
    if (!this.destroyed && !this.halted && (this.now() < this.activeUntil || this.isBusy())) {
      this.schedule()
    }
  }

  private isBusy(): boolean {
    const scene = this.scene
    const priv = scene as unknown as SceneInternals
    if (this.activePointers.size > 0) return true
    if (typeof document !== 'undefined' && document.pointerLockElement === scene.canvas) return true
    if (priv._renderRequested) return true
    if (scene.tweens.length > 0) return true
    if (this.widget.clock.shouldAnimate) return true
    if (scene.frameState.afterRender.length > 0) return true
    if (RequestScheduler.statistics.numberOfActiveRequests > 0) return true
    if (scene.globe?.show && !scene.globe.tilesLoaded) return true
    if (this.hasLoadingTileset()) return true
    if (priv.screenSpaceCameraController?._aggregator?.anyButtonDown) return true
    if ((priv._picking?._mostDetailedRayPicks?.length ?? 0) > 0) return true
    return false
  }

  private hasLoadingTileset(): boolean {
    const primitives = this.scene.primitives
    for (let i = 0; i < primitives.length; i++) {
      const p = primitives.get(i) as TilesetLike | undefined
      if (p && p.show && p.tilesLoaded === false) return true
    }
    return false
  }

  private wrapMethod<T extends object, K extends keyof T>(obj: T, key: K): void {
    const orig = obj[key]
    if (typeof orig !== 'function') return
    const wake = this.wake
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      const result = (orig as (...a: unknown[]) => unknown).apply(this, args)
      wake()
      return result
    }
    const hadOwn = Object.prototype.hasOwnProperty.call(obj, key)
    obj[key] = wrapped as T[K]
    this.disposers.push(() => {
      if (obj[key] !== wrapped) return
      if (hadOwn) obj[key] = orig
      else delete (obj as Record<PropertyKey, unknown>)[key]
    })
  }

  private attach(): void {
    const scene = this.scene
    const canvas = scene.canvas

    // 1. Intercept Cesium calls that mutate state without always firing an event.
    this.wrapMethod(scene, 'requestRender')
    this.wrapMethod(scene, 'sampleHeightMostDetailed')
    this.wrapMethod(scene, 'clampToHeightMostDetailed')
    this.wrapMethod(scene.tweens, 'add')
    const camera = scene.camera
    for (const key of ['setView', 'flyTo', 'flyToBoundingSphere', 'lookAt', 'lookAtTransform', 'look', 'cancelFlight'] as const) {
      this.wrapMethod(camera, key)
    }

    // 2. Subscribe to Cesium events. Several of these push to `scene.frameState.afterRender`
    // rather than calling `scene.requestRender()` directly, so they must wake a parked loop.
    this.disposers.push(
      scene.postRender.addEventListener(() => this.wake()),
      scene.renderError.addEventListener((_scene: Scene, error: unknown) => this.halt(error)),
      RequestScheduler.requestCompletedEvent.addEventListener(this.wake),
      TaskProcessor.taskCompletedEvent.addEventListener(this.wake),
      scene.primitives.primitiveAdded.addEventListener(this.wake),
      scene.primitives.primitiveRemoved.addEventListener(this.wake)
    )
    if (scene.globe) {
      this.disposers.push(
        scene.globe.imageryLayersUpdatedEvent.addEventListener(this.wake),
        scene.globe.terrainProviderChanged.addEventListener(this.wake),
        scene.globe.tileLoadProgressEvent.addEventListener((queued: number) => {
          if (queued > 0) this.wake()
        })
      )
    }

    // 3. DOM input & viewport listeners. Attached on `window` in the capture phase so they
    // run before CameraController's `stopPropagation()` on trackpad and touch gestures.
    if (typeof window !== 'undefined') {
      const listen = <K extends keyof WindowEventMap>(
        type: K,
        fn: (e: WindowEventMap[K]) => void,
        opts: AddEventListenerOptions = { capture: true }
      ) => {
        window.addEventListener(type, fn, opts)
        this.disposers.push(() => window.removeEventListener(type, fn, opts))
      }

      listen('pointerdown', (e) => {
        if (e.target !== canvas) return
        this.activePointers.add(e.pointerId)
        this.wake()
      })
      listen('pointerup', (e) => {
        if (this.activePointers.delete(e.pointerId) || e.target === canvas) this.wake()
      })
      listen('pointercancel', (e) => {
        if (this.activePointers.delete(e.pointerId)) this.wake()
      })
      listen('pointermove', (e) => {
        if (
          this.activePointers.has(e.pointerId) ||
          (e.target === canvas && e.buttons !== 0) ||
          (typeof document !== 'undefined' && document.pointerLockElement === canvas)
        ) {
          this.wake()
        }
      })
      listen('mousedown', (e) => {
        if (e.target === canvas) this.wake()
      })
      listen('mouseup', (e) => {
        if (e.target === canvas) this.wake()
      })
      listen('dblclick', (e) => {
        if (e.target === canvas) this.wake()
      })
      listen('contextmenu', (e) => {
        if (e.target === canvas) this.wake()
      })
      listen(
        'wheel',
        (e) => {
          if (e.target === canvas) this.wake()
        },
        { capture: true, passive: true }
      )
      listen('blur', () => {
        if (this.activePointers.size > 0) {
          this.activePointers.clear()
          this.wake()
        }
      })
      listen('resize', this.wake, { passive: true })

      // Moving the window across displays with different scale factors changes DPR without
      // necessarily resizing the CSS box.
      if (typeof window.matchMedia === 'function') {
        let mql: MediaQueryList | null = null
        const watchDpr = () => {
          mql?.removeEventListener('change', onDprChange)
          mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
          mql.addEventListener('change', onDprChange, { once: true })
        }
        const onDprChange = () => {
          this.wake()
          if (!this.destroyed) watchDpr()
        }
        watchDpr()
        this.disposers.push(() => mql?.removeEventListener('change', onDprChange))
      }
    }

    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (document.visibilityState === 'visible') this.wake()
      }
      const onPointerLock = () => this.wake()
      document.addEventListener('visibilitychange', onVisibility)
      document.addEventListener('pointerlockchange', onPointerLock)
      this.disposers.push(
        () => document.removeEventListener('visibilitychange', onVisibility),
        () => document.removeEventListener('pointerlockchange', onPointerLock)
      )
    }

    if (canvas instanceof EventTarget) {
      const onLost = () => this.halt(new Error('the graphics context was lost'))
      canvas.addEventListener('webglcontextlost', onLost)
      this.disposers.push(() => canvas.removeEventListener('webglcontextlost', onLost))
    }

    if (typeof ResizeObserver !== 'undefined' && canvas instanceof Element) {
      const ro = new ResizeObserver(() => this.wake())
      ro.observe(canvas)
      this.disposers.push(() => ro.disconnect())
    }
  }
}
