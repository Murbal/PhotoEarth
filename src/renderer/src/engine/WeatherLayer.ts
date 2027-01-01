import {
  Cartesian4,
  Credit,
  PixelDatatype,
  PixelFormat,
  Sampler,
  Texture,
  TextureMagnificationFilter,
  TextureMinificationFilter,
  type CesiumContext,
  type CreditDisplay,
  type Scene
} from 'cesium'
import type { WeatherGridRequest, WeatherGridResult, WeatherModel, WeatherModelId, WeatherRun, WeatherRunResult, WeatherWindow } from '@shared/weatherGrid'
import { appState } from '../store/appStore'
import {
  blendSteps,
  FIRST_STEP,
  stepHours,
  stepsAt,
  stepsNearby,
  weatherFade,
  weatherPlans,
  windowEdges,
  windowHolds,
  type WeatherShown,
  type WeatherView
} from '../lib/weatherLayer'

/** What the shaders read for the layer (on the 3D Tiles and on the stand-in globe). */
export interface WeatherBinding {
  /** Low, mid and high cloud cover and rain, rows from the north. Null while there is none. */
  texture: Texture | null
  /** The texture's west, north, width and height, radians. */
  readonly rect: Cartesian4
  /** x: opacity (0: off), y: 1 for rain, 0 for clouds; z, w: half a cell in texture units. */
  readonly params: Cartesian4
}

export const WEATHER_UNIFORMS = { texture: 'u_wxTexture', rect: 'u_wxRect', params: 'u_wxParams' } as const

/**
 * Clouds or rain at a point, as straight-alpha sRGB color: the globe takes it as it is, the 3D
 * Tiles need it linear. Each height of cloud has a hue of its own (blue, magenta, amber, lighter
 * the higher it is), since grays can't be told apart on the ground; app.css has the same colors
 * for the legend.
 */
export const WEATHER_RECEIVER_GLSL = /* glsl */ `
vec4 pe_weather(vec3 positionWC) {
  if (u_wxParams.x <= 0.0) return vec4(0.0);
  float lon = atan(positionWC.y, positionWC.x);
  // Geodetic latitude (WGS84 e²), as for light pollution.
  float lat = atan(positionWC.z, length(positionWC.xy) * (1.0 - 0.00669437999014));
  // Columns may cross the antimeridian.
  vec2 uv = vec2(fract((lon - u_wxRect.x) / czm_twoPi) * czm_twoPi / u_wxRect.z, (u_wxRect.y - lat) / u_wxRect.w);
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  if (edge <= 0.0) return vec4(0.0);
  vec4 cell = textureLod(u_wxTexture, u_wxParams.zw + uv * (1.0 - 2.0 * u_wxParams.zw), 0.0);
  float fade = smoothstep(0.0, 0.05, edge) * u_wxParams.x;
  if (u_wxParams.y > 0.5) {
    float rain = cell.a * cell.a * 25.0;
    vec3 tone = mix(vec3(0.48, 0.78, 0.98), vec3(0.13, 0.42, 0.93), smoothstep(0.1, 1.5, rain));
    tone = mix(tone, vec3(0.52, 0.20, 0.86), smoothstep(1.5, 5.0, rain));
    tone = mix(tone, vec3(0.93, 0.20, 0.55), smoothstep(5.0, 15.0, rain));
    return vec4(tone, smoothstep(0.03, 0.25, rain) * fade);
  }
  // High cloud is thin and lets the ground through.
  vec3 cover = cell.rgb * vec3(1.0, 0.9, 0.75);
  float alpha = 1.0 - (1.0 - cover.r) * (1.0 - cover.g) * (1.0 - cover.b);
  // Squared, so that the height with the most cloud sets the color: an even mix turns gray.
  vec3 part = cover * cover;
  part /= max(part.r + part.g + part.b, 0.0001);
  vec3 tone = part.r * vec3(0.16, 0.36, 0.85) + part.g * vec3(0.78, 0.27, 0.72) + part.b * vec3(1.0, 0.77, 0.27);
  return vec4(tone, alpha * fade);
}
`

/** Where the forecast comes from (preload's `weather`). */
export interface WeatherSource {
  run(model: WeatherModelId): Promise<WeatherRunResult>
  grid(request: WeatherGridRequest): Promise<WeatherGridResult>
}

/** Forecast steps kept for the slider, in bytes. A usual view's step takes about 1 MB. */
const CACHE_BYTES = 96 * 1024 ** 2
/** Steps this many hours away are loaded ahead: the whole day while its slider is open. */
const AHEAD_HOURS = 3
const AHEAD_HOURS_SLIDER = 24
/** Steps loaded ahead at the same time. */
const AHEAD_AT_ONCE = 4
/** Only for views up to this size, in cells. */
const AHEAD_MAX_CELLS = 800_000
const RETRY_MS = 30_000
/** The picture follows the time in steps of this. */
const TIME_STEP_MS = 5 * 60_000
/** A picture farther from the time shown than this is hidden while the right one loads. */
const STALE_MS = 90 * 60_000

interface Region {
  model: WeatherModel
  run: WeatherRun
  window: WeatherWindow
}

/**
 * The weather layer: forecast cloud or rain from Open-Meteo's published model grids, draped on
 * the ground. One texture holds the cells around the view at the simulated time; it is replaced
 * when the time changes or the camera stops outside it, never while it moves. It exists only
 * while switched on, and near the ground, where one cell would fill the view, it fades out.
 */
export class WeatherLayer {
  readonly binding: WeatherBinding = { texture: null, rect: new Cartesian4(0, 0, 1, 1), params: new Cartesian4(0, 0, 0, 0) }
  /** What it shows; null while it is off. */
  private show: WeatherShown | null = null
  private opacity = 1
  private utc: number | null = null
  private heightAgl: number | null = null
  private region: Region | null = null
  /** What the texture shows. */
  private drawn: { key: string; utc: number } | null = null
  private readonly steps = new Map<string, WeatherGridResult & { status: 'ok' }>()
  private bytes = 0
  private readonly loading = new Map<string, Promise<WeatherGridResult>>()
  /** Model windows known to reach past the model's values. */
  private readonly outside = new Set<string>()
  private scratch = new Uint8Array(0)
  private generation = 0
  private ahead = 0
  private retry: number | null = null
  private credit: { model: WeatherModel; credit: Credit } | null = null
  private wasShown = false
  private destroyed = false

  constructor(
    private readonly scene: Scene,
    private readonly creditDisplay: CreditDisplay,
    private readonly source: WeatherSource,
    private readonly view: () => WeatherView | null,
    /** The layer appears or goes, or its texture is another one. */
    private readonly onChange: () => void
  ) {}

  /** Whether the layer is drawn right now. */
  get shown(): boolean {
    return this.binding.params.x > 0
  }

  destroy(): void {
    this.destroyed = true
    this.release()
  }

  configure(show: WeatherShown | null, opacity: number): void {
    this.show = show
    this.opacity = opacity
    if (!show) return this.release()
    this.apply()
    void this.update()
  }

  /** The layer is about to be switched on: asks for the latest forecast, which also opens the connections. */
  prepare(): void {
    if (this.show || weatherFade(this.heightAgl) === 0) return
    const view = this.view()
    const model = view && weatherPlans(view)[0]?.model
    if (model) void this.source.run(model.id).catch(() => undefined)
  }

  /** The simulated time. */
  setTime(utc: number | null): void {
    if (utc === null || utc === this.utc) return
    this.utc = utc
    if (this.show) void this.update()
  }

  /** The camera's height above the ground, as it moves. */
  setHeight(heightAgl: number | null): void {
    const before = weatherFade(this.heightAgl)
    this.heightAgl = heightAgl
    const fade = weatherFade(heightAgl)
    if (!this.show || fade === before) return
    this.apply()
    if (before === 0 || fade === 0) void this.update()
  }

  /** The camera stopped, or the time panel opened: loads what is missing. */
  refresh(): void {
    if (this.show) void this.update()
  }

  private release(): void {
    this.generation++
    this.ahead++
    this.cancelRetry()
    this.region = null
    this.drawn = null
    this.steps.clear()
    this.bytes = 0
    this.binding.texture?.destroy()
    this.binding.texture = null
    this.apply()
    if (!this.destroyed) this.report('off')
  }

  private report(status: 'off' | 'low' | 'loading' | 'ready' | 'no-forecast' | 'unavailable', region: Region | null = null): void {
    const next = { status, model: region?.model.id ?? null, run: region?.run.run ?? null }
    const now = appState().weatherLayer
    if (now.status !== next.status || now.model !== next.model || now.run !== next.run) appState().set({ weatherLayer: next })
  }

  private cancelRetry(): void {
    if (this.retry !== null) window.clearTimeout(this.retry)
    this.retry = null
  }

  /** Loads and draws the forecast for the view and time, from the finest model that has it. */
  private async update(): Promise<void> {
    const generation = ++this.generation
    const current = (): boolean => generation === this.generation && !this.destroyed
    this.cancelRetry()
    const view = this.view()
    const utc = this.utc
    if (!view || utc === null) return
    if (weatherFade(this.heightAgl) === 0) return this.report('low')
    if (this.drawn && Math.abs(this.drawn.utc - utc) > STALE_MS) {
      this.drawn = null
      this.apply()
    }
    // Until the steps to load are known. Where there was no forecast, there may still be none.
    const { status } = appState().weatherLayer
    if (!this.drawn && status !== 'no-forecast' && status !== 'unavailable') this.report('loading')
    let failed = false
    // Near a model's edge only the margin around the view may lack values: then it goes without.
    const plans = weatherPlans(view).flatMap((p) => (p.model.global ? [p] : [p, { ...p, load: p.needs }]))
    for (const plan of plans) {
      const answer = await this.source.run(plan.model.id)
      if (!current()) return
      if (answer.status !== 'ok') {
        failed = true
        continue
      }
      const at = stepsAt(answer.run, utc)
      if (!at) continue
      // The region on screen serves as long as it holds what the view needs and isn't far larger.
      const old = this.region
      const keep =
        old?.model === plan.model && old.run.run === answer.run.run && old.window.rows <= 3 * plan.load.rows && windowHolds(plan.model, old.window, plan.needs)
      const region = keep ? old : { model: plan.model, run: answer.run, window: plan.load }
      if (this.outside.has(this.regionKey(region))) continue
      const before = Math.max(FIRST_STEP, at.index)
      const after = at.index + 1
      const loaded = this.steps.has(this.stepKey(region, before)) && this.steps.has(this.stepKey(region, after))
      if (!loaded) this.report('loading', region)
      // The nearer hour (for rain, the one that has it) is drawn as soon as it is there, without
      // waiting for the other. Main takes the latest request first.
      const main = at.fraction >= 0.5 || this.show === 'rain' ? after : before
      const otherJob = this.step(region, main === after ? before : after)
      const mainStep = await this.step(region, main)
      if (!current()) return
      if (!loaded && mainStep.status === 'ok') {
        this.region = region
        this.draw(region, at.index, main === after ? 1 : 0, mainStep.data, mainStep.data, utc)
      }
      const otherStep = await otherJob
      if (!current()) return
      const [a, b] = main === after ? [otherStep, mainStep] : [mainStep, otherStep]
      if (a.status === 'outside' || b.status === 'outside') {
        this.outside.add(this.regionKey(region))
        continue
      }
      if (a.status !== 'ok' || b.status !== 'ok') {
        failed = true
        continue
      }
      this.region = region
      this.draw(region, at.index, at.fraction, a.data, b.data, utc)
      this.report('ready', region)
      void this.loadAhead(region, utc)
      return
    }
    this.drawn = null
    this.apply()
    this.report(failed ? 'unavailable' : 'no-forecast')
    if (failed) this.retry = window.setTimeout(() => this.refresh(), RETRY_MS)
  }

  private regionKey(r: Region): string {
    const { row, column, rows, columns } = r.window
    return [r.model.id, r.run.run, row, column, rows, columns].join('/')
  }

  private stepKey(r: Region, index: number): string {
    return `${this.regionKey(r)}/${index}`
  }

  private step(region: Region, index: number, ahead = false): Promise<WeatherGridResult> {
    const key = this.stepKey(region, index)
    const known = this.steps.get(key)
    if (known) {
      // Most recently used last.
      this.steps.delete(key)
      this.steps.set(key, known)
      return Promise.resolve(known)
    }
    let job = this.loading.get(key)
    if (!job) {
      const { model, run, window } = region
      job = this.source
        .grid({ model: model.id, run: run.run, time: run.times[index], hours: stepHours(run, index), window, ahead })
        .catch((): WeatherGridResult => ({ status: 'error' }))
        .then((result) => {
          this.loading.delete(key)
          if (result.status === 'ok' && this.show && !this.destroyed) this.keep(key, result)
          return result
        })
      this.loading.set(key, job)
    }
    return job
  }

  private keep(key: string, result: WeatherGridResult & { status: 'ok' }): void {
    this.steps.set(key, result)
    this.bytes += result.data.length
    while (this.bytes > CACHE_BYTES && this.steps.size > 2) {
      const [oldest, { data }] = this.steps.entries().next().value!
      this.steps.delete(oldest)
      this.bytes -= data.length
    }
  }

  /** Loads the hours around the time, nearest first, until the view or the time changes what is needed. */
  private async loadAhead(region: Region, utc: number): Promise<void> {
    const turn = ++this.ahead
    if (region.window.rows * region.window.columns > AHEAD_MAX_CELLS) return
    const hours = stepsNearby(region.run, utc, appState().panels.time ? AHEAD_HOURS_SLIDER : AHEAD_HOURS)
    const load = async (): Promise<void> => {
      while (turn === this.ahead && hours.length > 0) {
        const index = hours.shift()!
        if (!this.steps.has(this.stepKey(region, index)) && (await this.step(region, index, true)).status !== 'ok') return
      }
    }
    await Promise.all(Array.from({ length: AHEAD_AT_ONCE }, load))
  }

  private draw(region: Region, index: number, fraction: number, a: Uint8Array, b: Uint8Array, utc: number): void {
    const { model, window, run } = region
    const span = run.times[index + 1] - run.times[index]
    const part = Math.round((fraction * span) / TIME_STEP_MS) * (TIME_STEP_MS / span)
    // While only one of the steps is there, it stands for both.
    const key = `${this.stepKey(region, index)}/${part}${a === b ? '/one' : ''}`
    if (this.drawn?.key === key) {
      this.drawn.utc = utc
      return this.apply()
    }
    if (this.scratch.length !== a.length) this.scratch = new Uint8Array(a.length)
    blendSteps(a, b, Math.min(1, part), this.scratch)
    const source = { arrayBufferView: this.scratch, width: window.columns, height: window.rows }
    const { texture } = this.binding
    if (texture && texture.width === source.width && texture.height === source.height) texture.copyFrom({ source })
    else {
      this.binding.texture = new Texture({
        context: (this.scene as unknown as { context: CesiumContext }).context,
        source,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
        flipY: false,
        sampler: new Sampler({ minificationFilter: TextureMinificationFilter.LINEAR, magnificationFilter: TextureMagnificationFilter.LINEAR })
      })
      texture?.destroy()
    }
    const e = windowEdges(model, window)
    const rad = Math.PI / 180
    Cartesian4.fromElements(e.west * rad, e.north * rad, e.width * rad, e.height * rad, this.binding.rect)
    this.binding.params.z = 0.5 / window.columns
    this.binding.params.w = 0.5 / window.rows
    this.drawn = { key, utc }
    this.apply()
  }

  /** Brings the shaders' numbers, the credit and the picture up to date. */
  private apply(): void {
    const { params } = this.binding
    const on = this.show !== null && this.drawn !== null && this.binding.texture !== null
    params.x = on ? this.opacity * weatherFade(this.heightAgl) : 0
    params.y = this.show === 'rain' ? 1 : 0
    this.updateCredit()
    // The stand-in globe's material holds on to the texture, so it hears of every change.
    if (this.shown || this.wasShown) this.onChange()
    this.wasShown = this.shown
    this.scene.requestRender()
  }

  private updateCredit(): void {
    const model = this.shown ? (this.region?.model ?? null) : null
    if ((this.credit?.model ?? null) === model) return
    if (this.credit) this.creditDisplay.removeStaticCredit(this.credit.credit)
    this.credit = model
      ? { model, credit: new Credit(`Weather: <a href="https://open-meteo.com/" target="_blank">Open-Meteo</a> (CC BY 4.0), ${model.source}`, false) }
      : null
    if (this.credit) this.creditDisplay.addStaticCredit(this.credit.credit)
  }
}
