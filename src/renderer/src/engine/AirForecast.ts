import type { LatLng, WeatherSeries } from '@shared/types'
import { FORECAST_DAYS } from '@shared/weather'
import { haversine } from '../lib/profile'
import { appState, useAppStore } from '../store/appStore'

/** A forecast serves places within this distance (Open-Meteo's grids are 2–25 km). */
const REUSE_M = 3000
/** Past this it's for somewhere else, and nothing is drawn until the new one arrives. */
const KEEP_WITHIN_M = 25_000
const MAX_AGE_MS = 60 * 60 * 1000
/** Wait for the view to settle before asking for a new place. */
const DEBOUNCE_MS = 1200
const CACHE_SIZE = 24
/** Moves shorter than this don't ask again, meters. */
const SAME_VIEW_M = 500
/** Fog and haze have faded out for a camera above this height, meters. */
const MAX_CAMERA = 80_000
const DAY = 86_400_000

interface Entry {
  at: LatLng
  fetchedAt: number
  series: WeatherSeries
}

/**
 * Keeps `airForecast` holding the forecast the fog, low cloud and haze follow, while they are
 * shown and the time is one it covers. It is made for the lowest ground around the view, where
 * fog gathers, not for the summit in the middle of it.
 */
export class AirForecast {
  private readonly cache: Entry[] = []
  /** Place the current forecast was made for. */
  private shownFor: LatLng | null = null
  /** Place last asked for, answered or not: small changes there don't ask again. */
  private goal: { at: LatLng; since: number; terrain: boolean } | null = null
  private timer: number | null = null
  private seq = 0
  private readonly subs: Array<() => void> = []

  /** `lowestGround`: around the `place`; null when there are no terrain heights. */
  constructor(
    private readonly place: () => LatLng | null,
    private readonly lowestGround: () => Promise<LatLng | null>
  ) {
    this.subs.push(
      useAppStore.subscribe(
        (s) => [wanted(), s.target, s.camera, s.terrainReady] as const,
        () => this.check(),
        { equalityFn: (a, b) => a.every((v, i) => v === b[i]) }
      )
    )
    // Forecasts age out while the fog stays on.
    const interval = window.setInterval(() => this.check(), 5 * 60 * 1000)
    this.subs.push(() => window.clearInterval(interval))
    this.check()
  }

  destroy(): void {
    this.subs.forEach((u) => u())
    this.cancel()
  }

  retry(): void {
    this.cancel()
    this.goal = null
    void this.load()
  }

  private cancel(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
    // A request in flight is dropped, not shown later.
    this.seq++
  }

  private check(): void {
    const { airForecast, terrainReady, set } = appState()
    const place = this.place()
    const on = wanted()
    const g = this.goal
    if (on && place && g && g.terrain === terrainReady && Date.now() - g.since < MAX_AGE_MS && haversine(g.at, place) < SAME_VIEW_M) return
    this.cancel()
    this.goal = null
    if (!on || !place) {
      if (airForecast.status === 'loading') set({ airForecast: { ...airForecast, status: airForecast.series ? 'ready' : 'idle' } })
      return
    }
    if (this.shownFor && haversine(this.shownFor, place) > KEEP_WITHIN_M) {
      this.shownFor = null
      set({ airForecast: { status: 'idle', series: null, error: null } })
    }
    this.timer = window.setTimeout(() => void this.load(), DEBOUNCE_MS)
  }

  private async load(): Promise<void> {
    this.timer = null
    const { terrainReady } = appState()
    const place = this.place()
    if (!place || !wanted()) return
    const id = ++this.seq
    const center = { latitude: place.latitude, longitude: place.longitude }
    this.goal = { at: center, since: Date.now(), terrain: terrainReady }
    const at = (await this.lowestGround()) ?? center
    if (id !== this.seq) return
    const now = Date.now()
    const hit = this.cache.find((e) => now - e.fetchedAt < MAX_AGE_MS && haversine(e.at, at) <= REUSE_M)
    if (hit) return this.show(hit.series, center)
    appState().set({ airForecast: { ...appState().airForecast, status: 'loading', error: null } })
    let result
    try {
      result = await window.photoearth.weather.forecast({ points: [{ latitude: at.latitude, longitude: at.longitude }], levels: true })
    } catch (err) {
      result = { ok: false as const, error: { status: 'error' as const, message: String(err) } }
    }
    if (id !== this.seq) return
    if (!result.ok) {
      appState().set({ airForecast: { ...appState().airForecast, status: 'error', error: result.error.message } })
      return
    }
    const series = result.data[0]
    this.cache.unshift({ at, fetchedAt: Date.now(), series })
    this.cache.length = Math.min(this.cache.length, CACHE_SIZE)
    this.show(series, center)
  }

  private show(series: WeatherSeries, center: LatLng): void {
    this.shownFor = center
    const { airForecast, set } = appState()
    if (airForecast.series !== series || airForecast.status !== 'ready') set({ airForecast: { status: 'ready', series, error: null } })
  }
}

function wanted(): boolean {
  const { settings, sun, camera } = appState()
  const { air, forecast } = settings
  if (!forecast || air.source !== 'forecast' || !(air.fog || air.haze) || !sun) return false
  const ahead = sun.utc - Date.now()
  return ahead > -DAY && ahead < FORECAST_DAYS * DAY && (camera?.heightMsl ?? 0) < MAX_CAMERA
}
