import { useMemo } from 'react'
import { AIR_SOURCES, FOG_DENSITIES, FOG_MIN_COVER, FOG_MIN_DEPTH, HAZE_VISIBILITY_RANGE } from '@shared/settings'
import type { Units, WeatherSeries } from '@shared/types'
import { getEngine } from '../engine/instance'
import { fogSliderRange } from '../lib/air'
import { hazeAt, layerAt, nextLayer, type ForecastLayer } from '../lib/airForecast'
import { formatClock, formatShortDate, utcToZoned } from '../lib/time'
import { formatElevation } from '../lib/units'
import { forecastHour, fogRisk, hourIndex } from '../lib/weather'
import { useAppStore } from '../store/appStore'

const DENSITY_LABELS = { thin: 'Thin', medium: 'Medium', dense: 'Dense' } as const
const SOURCE_LABELS = { forecast: 'Forecast', manual: 'By hand' } as const
/** "Just below the camera" leaves this much air under it, meters. */
const BELOW_CAMERA = 80
/** A new base for the layer lies this far below its top, meters. */
const NEW_CLOUD_DEPTH = 300

/** Which side of the layer a height is on. */
function side(height: number, base: number | null, top: number, units: Units): string {
  if (height >= top) return `${formatElevation(height - top, units)} above it`
  if (base !== null && height < base) return `${formatElevation(base - height, units)} below it`
  return `in it, ${formatElevation(top - height, units)} below its top`
}

function Sides({ base, top }: { base: number | null; top: number }) {
  const units = useAppStore((s) => s.settings.units)
  const cameraMsl = useAppStore((s) => s.camera?.heightMsl ?? null)
  const inspected = useAppStore((s) => s.inspect?.elevation ?? null)
  return (
    <>
      {cameraMsl !== null && <div className="hint">You are {side(cameraMsl, base, top, units)}.</div>}
      {inspected !== null && <div className="hint">The inspected point is {side(inspected, base, top, units)}.</div>}
    </>
  )
}

/** Fog and low cloud: as forecast, or by hand. */
export function FogOptions() {
  return useAppStore((s) => s.settings.air.source) === 'forecast' ? <ForecastFog /> : <ManualFog />
}

const when = (utc: number, timeZone: string): string => {
  const local = utcToZoned(utc, timeZone)
  return `${formatShortDate(local.date)}, ${formatClock(local.minutes)}`
}

function describe(l: ForecastLayer, units: Units): string {
  const cover = l.fogCover < 0.97 ? ` over ${Math.round(l.fogCover * 100)}% of the area` : ''
  if (l.fogBase === null) return `Fog up to ${formatElevation(l.fogTop, units)}${cover}.`
  return `Low cloud from ${formatElevation(l.fogBase, units)} to ${formatElevation(l.fogTop, units)}${cover}.`
}

/** The forecast for the time set, or why there is none (as an element). */
function useAirForecast(): { series: WeatherSeries; utc: number; problem: null } | { series: null; utc: number; problem: React.ReactNode } {
  const enabled = useAppStore((s) => s.settings.forecast)
  const { status, series, error } = useAppStore((s) => s.airForecast)
  const utc = useAppStore((s) => s.sun?.utc ?? 0)
  const timeZone = useAppStore((s) => s.sim.timeZone)
  const patch = useAppStore((s) => s.patchSettings)
  if (!enabled) {
    return {
      series: null,
      utc,
      problem: (
        <>
          <div className="hint">The weather forecast is off. It sends the coordinates of the view to Open-Meteo.</div>
          <div className="pill-row">
            <button className="pill" onClick={() => patch((d) => void (d.forecast = true))}>
              Turn on
            </button>
          </div>
        </>
      )
    }
  }
  if (series && hourIndex(series, utc) >= 0) return { series, utc, problem: null }
  if (status === 'error') {
    return {
      series: null,
      utc,
      problem: (
        <>
          <div className="hint warn">Forecast unavailable{error ? `: ${error}` : ''}</div>
          <div className="pill-row">
            <button className="pill" onClick={() => getEngine()?.airForecast.retry()}>
              Retry
            </button>
          </div>
        </>
      )
    }
  }
  if (series || status === 'idle') {
    return {
      series: null,
      utc,
      problem: (
        <>
          <div className="hint">No forecast for {when(utc, timeZone)}: it covers today and the next 15 days.</div>
          <div className="pill-row">
            <button className="pill" onClick={() => getEngine()?.sun.setInstant(Date.now())}>
              Go to now
            </button>
          </div>
        </>
      )
    }
  }
  return { series: null, utc, problem: <div className="hint">Loading forecast…</div> }
}

function ForecastFog() {
  const { series, utc, problem } = useAirForecast()
  const units = useAppStore((s) => s.settings.units)
  const timeZone = useAppStore((s) => s.sim.timeZone)
  const layer = series ? layerAt(series, utc) : null
  const missing = series !== null && layer === null
  const next = useMemo(() => (missing && series ? nextLayer(series, utc) : null), [missing, series, utc])
  if (!series) return problem
  if (layer) {
    return (
      <>
        <div>{describe(layer, units)}</div>
        <Sides base={layer.fogBase} top={layer.fogTop} />
      </>
    )
  }
  const hour = forecastHour(series, utc)
  const risk = hour ? fogRisk(hour) : null
  return (
    <>
      <div>No fog or low cloud at {formatClock(utcToZoned(utc, timeZone).minutes)}.</div>
      {risk?.level === 'possible' && <div className="hint">Fog is possible, though: {risk.reason}.</div>}
      {next ? (
        <div className="pill-row">
          <button className="pill" title={describe(next.layer, units)} onClick={() => getEngine()?.sun.setInstant(next.utc)}>
            Next {next.layer.kind === 'fog' ? 'fog' : 'low cloud'}: {when(next.utc, timeZone)}
          </button>
        </div>
      ) : (
        <div className="hint">None in the rest of the forecast either.</div>
      )}
    </>
  )
}

/** The layer's height, thickness and gaps, by hand. */
function ManualFog() {
  const air = useAppStore((s) => s.settings.air)
  const units = useAppStore((s) => s.settings.units)
  const range = useAppStore((s) => s.terrainRange)
  const cameraMsl = useAppStore((s) => s.camera?.heightMsl ?? null)
  const patch = useAppStore((s) => s.patchSettings)
  const slider = fogSliderRange(range, air.fogTop)
  const setTop = (top: number) =>
    patch((d) => {
      // Cloud keeps its depth while it's moved.
      if (d.air.fogBase !== null) d.air.fogBase += top - d.air.fogTop
      d.air.fogTop = top
    })

  return (
    <>
      <label className="slider-row">
        <span>Top</span>
        <input
          type="range"
          min={slider.min}
          max={slider.max}
          step={10}
          value={air.fogTop}
          aria-label="Top of the fog above sea level"
          aria-valuetext={formatElevation(air.fogTop, units)}
          onChange={(e) => setTop(Number(e.target.value))}
        />
        <span className="value fog-value">{formatElevation(air.fogTop, units)}</span>
      </label>
      {air.fogBase !== null && (
        <label className="slider-row">
          <span>Base</span>
          <input
            type="range"
            min={Math.min(slider.min, air.fogBase, air.fogTop - FOG_MIN_DEPTH)}
            max={air.fogTop - FOG_MIN_DEPTH}
            step={10}
            value={air.fogBase}
            aria-label="Base of the cloud above sea level"
            aria-valuetext={formatElevation(air.fogBase, units)}
            onChange={(e) => patch((d) => void (d.air.fogBase = Number(e.target.value)))}
          />
          <span className="value fog-value">{formatElevation(air.fogBase, units)}</span>
        </label>
      )}
      <label className="slider-row">
        <span>Cover</span>
        <input
          type="range"
          min={FOG_MIN_COVER}
          max={1}
          step={0.05}
          value={air.fogCover}
          aria-label="Part of the area covered"
          aria-valuetext={`${Math.round(air.fogCover * 100)}%`}
          onChange={(e) => patch((d) => void (d.air.fogCover = Number(e.target.value)))}
        />
        <span className="value fog-value">{Math.round(air.fogCover * 100)}%</span>
      </label>
      <div className="pill-row" role="group" aria-label="Fog thickness">
        {FOG_DENSITIES.map((id) => (
          <button
            key={id}
            className={`pill ${air.fogDensity === id ? 'active' : ''}`}
            aria-pressed={air.fogDensity === id}
            onClick={() => patch((d) => void (d.air.fogDensity = id))}
          >
            {DENSITY_LABELS[id]}
          </button>
        ))}
      </div>
      <div className="pill-row">
        <button
          className={`pill ${air.fogBase === null ? 'active' : ''}`}
          aria-pressed={air.fogBase === null}
          title="On: fog that fills the valleys. Off: a layer of cloud with clear air below."
          onClick={() => patch((d) => void (d.air.fogBase = d.air.fogBase === null ? d.air.fogTop - NEW_CLOUD_DEPTH : null))}
        >
          Down to the ground
        </button>
        <button
          className="pill"
          disabled={cameraMsl === null}
          title="Sets the top so the camera looks out over it"
          onClick={() => cameraMsl !== null && setTop(Math.round((cameraMsl - BELOW_CAMERA) / 10) * 10)}
        >
          Below the camera
        </button>
      </div>
      <Sides base={air.fogBase} top={air.fogTop} />
      {range && air.fogTop < range.min && <div className="hint">That is lower than any ground around here, so there is none in view.</div>}
    </>
  )
}

const { min: NEAR, max: FAR } = HAZE_VISIBILITY_RANGE

const formatVisibility = (km: number, units: Units) => (units === 'imperial' ? `${Math.round(km / 1.609344)} mi` : `${Math.round(km)} km`)

export function HazeOptions() {
  return useAppStore((s) => s.settings.air.source) === 'forecast' ? <ForecastHaze /> : <ManualHaze />
}

function ForecastHaze() {
  const { series, utc, problem } = useAirForecast()
  const units = useAppStore((s) => s.settings.units)
  const fog = useAppStore((s) => s.settings.air.fog)
  // Fog above says it already.
  if (!series) return fog ? null : problem
  const km = hazeAt(series, utc)
  return <div>{km === null ? 'No haze: the forecast is for fog on the ground, not for the air above.' : `Visibility ${formatVisibility(km, units)}.`}</div>
}

/** How far one can see. The slider is logarithmic: 10 and 20 km look further apart than 110 and 120. */
function ManualHaze() {
  const visibility = useAppStore((s) => s.settings.air.visibility)
  const units = useAppStore((s) => s.settings.units)
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <label className="slider-row">
      <span>Visibility</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={Math.log(visibility / NEAR) / Math.log(FAR / NEAR)}
        aria-label="Visibility through the haze"
        aria-valuetext={formatVisibility(visibility, units)}
        onChange={(e) => patch((d) => void (d.air.visibility = Math.round(NEAR * (FAR / NEAR) ** Number(e.target.value))))}
      />
      <span className="value fog-value">{formatVisibility(visibility, units)}</span>
    </label>
  )
}

/** Follow the forecast, or set everything by hand. */
export function AirSourceOptions() {
  const source = useAppStore((s) => s.settings.air.source)
  return (
    <>
      <div className="pill-row" role="group" aria-label="Where fog, low cloud and haze come from">
        {AIR_SOURCES.map((id) => (
          <button key={id} className={`pill ${source === id ? 'active' : ''}`} aria-pressed={source === id} onClick={() => void getEngine()?.setAirSource(id)}>
            {SOURCE_LABELS[id]}
          </button>
        ))}
      </div>
      {source === 'forecast' ? (
        <div className="hint">
          For the lowest ground around the view, drawn as one level layer; mid and high cloud aren’t shown. Real cloud is less even, and thin valley fog can be missed.{' '}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Weather data by Open-Meteo.com
          </a>
        </div>
      ) : (
        <div className="hint">Imagined, not forecast. Real fog has no perfectly level top and leaves some valleys clear.</div>
      )}
    </>
  )
}

export function setFog(on: boolean): void {
  void getEngine()?.setFog(on)
}
