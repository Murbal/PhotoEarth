import { weatherModel } from '@shared/weatherGrid'
import { WEATHER_MIN_AGL } from '../lib/weatherLayer'
import { formatClock, formatShortDate, utcToZoned } from '../lib/time'
import { formatDistance } from '../lib/units'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'

const SHOW = [
  ['clouds', 'Clouds'],
  ['rain', 'Rain and snow']
] as const

/** On the map, so that it shows with the Layers panel closed too: why the clouds or rain aren't there (yet). */
export function WeatherLayerChip() {
  const status = useAppStore((s) => s.weatherLayer.status)
  const rain = useAppStore((s) => s.settings.weatherLayer.show === 'rain')
  if (status === 'loading') {
    return (
      <span className="panel chip weather-loading" role="status">
        <span className="spinner" aria-hidden="true" /> Loading {rain ? 'rain and snow' : 'clouds'}…
      </span>
    )
  }
  if (status === 'unavailable') {
    return (
      <span className="panel chip warn" role="status" title="Trying again every half minute">
        <Icon name="warning" size={14} /> The weather forecast couldn’t be loaded
      </span>
    )
  }
  if (status === 'no-forecast') {
    return (
      <span className="panel chip" role="status" title="It starts a few hours ago and reaches about two weeks ahead">
        No weather forecast for this time
      </span>
    )
  }
  return null
}

/** What the weather layer shows, its legend and where the forecast is from, under its switch in the Layers panel. */
export function WeatherLayerOptions() {
  const settings = useAppStore((s) => s.settings.weatherLayer)
  const units = useAppStore((s) => s.settings.units)
  const timeZone = useAppStore((s) => s.sim.timeZone)
  const { status, model: id, run } = useAppStore((s) => s.weatherLayer)
  const patch = useAppStore((s) => s.patchSettings)
  const model = weatherModel(id)
  const started = run === null ? null : utcToZoned(run, timeZone)
  const clouds = settings.show === 'clouds'
  return (
    <>
      <div className="pill-row" role="group" aria-label="Weather shown">
        {SHOW.map(([show, label]) => (
          <button
            key={show}
            className={`pill ${settings.show === show ? 'active' : ''}`}
            aria-pressed={settings.show === show}
            onClick={() => patch((d) => void (d.weatherLayer.show = show))}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="slider-row">
        <span>Opacity</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={settings.opacity}
          aria-label="Weather opacity"
          onChange={(e) => patch((d) => void (d.weatherLayer.opacity = Number(e.target.value)))}
        />
        <span className="value">{Math.round(settings.opacity * 100)}%</span>
      </label>
      <div>
        <div
          className="legend-bar"
          style={{
            background: clouds
              ? 'linear-gradient(90deg, #8796b3 0 33%, #b0bdd1 33% 67%, #d6e0f0 67%)'
              : 'linear-gradient(90deg, #7ac7fa, #216bed 33%, #8533db 67%, #ed338c)'
          }}
        />
        <div className="legend-labels">
          {(clouds ? ['Low cloud', 'Mid', 'High'] : units === 'imperial' ? ['0.01 in/h', '0.06', '0.2', '0.6'] : ['0.1 mm/h', '1.5', '5', '15']).map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
      </div>
      <div className="hint" role="status">
        {status === 'low'
          ? `Shows once the camera is more than ${formatDistance(WEATHER_MIN_AGL, units)} above the ground.`
          : status === 'loading'
            ? <><span className="spinner" aria-hidden="true" /> Loading the forecast…</>
            : status === 'unavailable'
              ? 'The forecast couldn’t be loaded. Trying again shortly.'
              : status === 'no-forecast'
                ? 'No forecast for this time. It starts a few hours ago and reaches about two weeks ahead.'
                : model && started
                  ? `${model.source} ${model.label}, from ${formatShortDate(started.date)}, ${formatClock(started.minutes)}. Shows how much ${clouds ? 'cloud' : 'rain or snow'} to expect, not its exact shape.`
                  : null}{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
          Weather data by Open-Meteo.com
        </a>
      </div>
    </>
  )
}
