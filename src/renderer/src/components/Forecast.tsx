import { useMemo } from 'react'
import type { Units, WeatherSeries } from '@shared/types'
import { haversine } from '../lib/profile'
import { astroNight, LOW_MOON_ILLUMINATION, type AstroNight } from '../lib/milkyWay'
import { addDays, formatClock, formatDuration, formatShortDate, localMinutesOf, parseDate, utcToZoned, zonedToUtc } from '../lib/time'
import { compassPoint, formatDistance, formatPrecipitation, formatSpeed, formatTemperature } from '../lib/units'
import { retryForecast } from '../hooks/useForecastFeed'
import {
  fogRisk,
  forecastDays,
  forecastHour,
  hoursOnDate,
  STRONG_GUST,
  windLevel,
  type DayOutlook,
  type Forecast,
  type GlowOutlook,
  type TwilightOutlook
} from '../lib/weather'
import { appState, useAppStore, type WeatherState } from '../store/appStore'

/** Past this, a forecast is for somewhere else: hide it until the new one arrives. */
const SHOW_WITHIN_M = 25_000

/** The forecast, while it's still for (about) the view center. */
export function useViewForecast(): WeatherState & { usable: Forecast | null } {
  const weather = useAppStore((s) => s.weather)
  const target = useAppStore((s) => s.target)
  const enabled = useAppStore((s) => s.settings.forecast)
  const f = weather.forecast
  const usable = enabled && f && target && haversine(f.location, target) <= SHOW_WITHIN_M ? f : null
  return { ...weather, usable }
}

const LANES = [
  { key: 'cloudHigh', tag: 'H', title: 'High cloud (above ~6 km): the canvas for sunset colour' },
  { key: 'cloudMid', tag: 'M', title: 'Mid cloud (~2–6 km)' },
  { key: 'cloudLow', tag: 'L', title: 'Low cloud and fog (below ~2 km): hides the sky above it' }
] as const

function laneGradient(s: WeatherSeries, key: (typeof LANES)[number]['key'], hours: Array<{ minutes: number; index: number }>): string {
  const pct = (m: number) => `${((m / 1440) * 100).toFixed(2)}%`
  const stops: string[] = []
  const first = hours[0].minutes
  const last = hours[hours.length - 1].minutes
  // Each value holds half an hour either side of its hour, then fades into the next.
  if (first > 0) stops.push(`transparent ${pct(Math.max(0, first - 30))}`)
  for (const { minutes, index } of hours) {
    const v = s[key][index]
    const color = v === null ? 'transparent' : `color-mix(in srgb, var(--cloud) ${Math.round(v)}%, transparent)`
    stops.push(`${color} ${pct(minutes)}`)
  }
  if (last < 1440) stops.push(`transparent ${pct(Math.min(1440, last + 30))}`)
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

/** High, mid and low cloud through the day, aligned with the time slider above. */
export function CloudLanes({ forecast, date, timeZone }: { forecast: Forecast; date: string; timeZone: string }) {
  const lanes = useMemo(() => {
    const hours = hoursOnDate(forecast.observer, date, timeZone)
    if (hours.length === 0) return null
    return LANES.map((l) => ({ ...l, background: laneGradient(forecast.observer, l.key, hours) }))
  }, [forecast, date, timeZone])
  if (!lanes) return null
  return (
    <div className="cloud-lanes" aria-label="Cloud cover through the day: high, mid and low">
      {lanes.map((l) => (
        <div key={l.key} className="cloud-lane-row" title={l.title}>
          <span className="cloud-lane-tag" aria-hidden="true">
            {l.tag}
          </span>
          <div className="cloud-lane">
            <div className="cloud-fill" style={{ background: l.background }} />
          </div>
        </div>
      ))}
    </div>
  )
}

const RATING_LABEL: Record<GlowOutlook['rating'], string> = { poor: 'Poor', fair: 'Fair', good: 'Good', great: 'Great' }

function glowTitle(kind: 'Sunrise' | 'Sunset', t: TwilightOutlook, timeZone: string, azimuth: number): string {
  const g = t.glow
  const lines = [
    `${kind} ${formatClock(utcToZoned(t.utc, timeZone).minutes)}: ${RATING_LABEL[g.rating]} (${g.score}/100)`,
    g.summary,
    `Mid/high cloud overhead ${g.canvas}%, low cloud overhead ${g.low}%`,
    g.horizon === null ? 'No sample toward the sun' : `Low/mid cloud 150 km toward the ${kind.toLowerCase()} (${compassPoint(azimuth)}) ${g.horizon}%`
  ]
  if (g.precipitation > 0) lines.push(`Rain chance ${g.precipitation}%`)
  return lines.join('\n')
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function weekday(date: string): string {
  const { year, month, day } = parseDate(date)
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
}

function astroTitle(night: AstroNight, timeZone: string): string {
  const nextDay = parseDate(addDays(night.date, 1)).day
  const lines = [`Night ${formatShortDate(night.date)}–${nextDay}: ${RATING_LABEL[night.rating]}`]
  if (night.astroDark.length === 0) {
    lines.push(`No astronomical night (sun reaches ${night.darkestSunAltitude.toFixed(1)}°)`)
  } else if (night.moonlessDark.length === 0) {
    lines.push('Moon up during astronomical night')
  } else if (night.coreDarkWindows.length > 0 && night.peakCore) {
    const w = night.coreDarkWindows[0]
    lines.push(
      `Core dark window ${formatClock(localMinutesOf(w.start, timeZone))}–${formatClock(localMinutesOf(w.end, timeZone))} (${formatDuration(night.totalCoreDarkMs)})`
    )
    lines.push(
      `Peak core ${formatClock(localMinutesOf(night.peakCore.utc, timeZone))} (${night.peakCore.altitude.toFixed(1)}° ${compassPoint(night.peakCore.azimuth)})`
    )
  } else {
    const w = night.moonlessDark[0]
    lines.push(
      `Moonless dark ${formatClock(localMinutesOf(w.start, timeZone))}–${formatClock(localMinutesOf(w.end, timeZone))} (${formatDuration(night.totalMoonlessDarkMs)}) · core below threshold`
    )
  }
  if (night.clouds) lines.push(`${night.clouds.label}: avg ${night.clouds.meanCloud}% cloud (best ${night.clouds.minCloud}%)`)
  if (night.peakCore || night.moonlessDark.length > 0) lines.push('Click to jump to peak core / dark window')
  return lines.join('\n')
}

function DayChip({
  day,
  astro,
  selected,
  forecast,
  timeZone,
  units,
  onPick,
  onSelectDate
}: {
  day: DayOutlook
  astro: AstroNight | null
  selected: boolean
  forecast: Forecast
  timeZone: string
  units: Units
  onPick: (utc: number) => void
  onSelectDate: (date: string) => void
}) {
  const strongWind = day.maxGust !== null && day.maxGust >= STRONG_GUST
  const notes = [day.morningFog.level === 'likely' ? 'fog' : day.morningFog.level === 'possible' ? 'fog?' : '', strongWind ? 'wind' : ''].filter(Boolean)
  const twilight = (kind: 'Sunrise' | 'Sunset', t: TwilightOutlook | null, azimuth: number) =>
    t ? (
      <button
        className={`glow-dot glow-${t.glow.rating}`}
        title={glowTitle(kind, t, timeZone, azimuth)}
        aria-label={`${kind} ${formatShortDate(day.date)}: ${RATING_LABEL[t.glow.rating]}`}
        onClick={() => onPick(t.utc)}
      >
        {kind === 'Sunrise' ? '↑' : '↓'}
      </button>
    ) : (
      <span className="glow-dot glow-none" aria-hidden="true">
        {kind === 'Sunrise' ? '↑' : '↓'}
      </span>
    )
  const astroJump = astro?.peakCore?.utc ?? astro?.moonlessDark[0]?.start ?? astro?.astroDark[0]?.start ?? null
  const fogTitle = day.morningFog.level !== 'low' ? `Fog ${day.morningFog.level} around sunrise (${day.morningFog.reason})` : ''
  const windTitle = day.maxGust !== null ? `Gusts up to ${formatSpeed(day.maxGust, units)} in daylight` : ''
  return (
    <div className={`forecast-day${selected ? ' selected' : ''}`} title={[fogTitle, windTitle].filter(Boolean).join('\n') || undefined}>
      <button
        type="button"
        className="forecast-day-label"
        aria-pressed={selected}
        title={`Switch to ${formatShortDate(day.date)} (keeps current time of day)`}
        onClick={() => onSelectDate(day.date)}
      >
        {weekday(day.date)} <span className="muted">{parseDate(day.date).day}</span>
      </button>
      <div className="forecast-day-glow">
        {twilight('Sunrise', day.sunrise, forecast.sunriseAzimuth)}
        {twilight('Sunset', day.sunset, forecast.sunsetAzimuth)}
        {astro && astroJump !== null ? (
          <button
            className={`glow-dot astro-dot astro-${astro.rating}`}
            title={astroTitle(astro, timeZone)}
            aria-label={`Astro night ${formatShortDate(day.date)}: ${RATING_LABEL[astro.rating]}`}
            onClick={() => onPick(astroJump)}
          >
            ✦
          </button>
        ) : (
          <span className="glow-dot glow-none" title={astro ? astroTitle(astro, timeZone) : undefined} aria-hidden="true">
            ✦
          </span>
        )}
      </div>
      <div className="forecast-day-note">{notes.join(' ') || '\u00a0'}</div>
    </div>
  )
}

function TwilightLine({ kind, t, timeZone, azimuth }: { kind: 'Sunrise' | 'Sunset'; t: TwilightOutlook; timeZone: string; azimuth: number }) {
  const g = t.glow
  return (
    <>
      <span className="muted">
        {kind} {formatClock(utcToZoned(t.utc, timeZone).minutes)}
      </span>
      <span className={`glow-rating glow-${g.rating}`} title={glowTitle(kind, t, timeZone, azimuth)}>
        {RATING_LABEL[g.rating]}
      </span>
      <span>{g.summary}</span>
    </>
  )
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v)}%`)

/**
 * Sunrise and sunset colour outlook for the next 16 days, and the clouds, visibility, wind and
 * fog risk at the selected hour.
 */
export function ForecastSection({
  date,
  minutes,
  timeZone,
  units,
  onPick
}: {
  date: string
  minutes: number
  timeZone: string
  units: Units
  onPick: (utc: number) => void
}) {
  const { usable: forecast, status, error } = useViewForecast()
  const enabled = useAppStore((s) => s.settings.forecast)
  const astroPrefs = useAppStore((s) => s.settings.astro)
  const days = useMemo(
    () => (forecast ? forecastDays(forecast, timeZone, utcToZoned(Date.now(), timeZone).date) : []),
    [forecast, timeZone]
  )
  const astroByDate = useMemo(() => {
    const map = new Map<string, AstroNight>()
    if (!forecast) return map
    const { latitude, longitude } = forecast.location
    const maxMoonIllumination = astroPrefs.allowLowMoon ? LOW_MOON_ILLUMINATION : 0
    for (const d of days) {
      map.set(
        d.date,
        astroNight(d.date, timeZone, latitude, longitude, {
          minCoreAltitude: astroPrefs.minCoreAltitude,
          maxMoonIllumination,
          weather: forecast.observer,
          stepMinutes: 10
        })
      )
    }
    return map
  }, [forecast, days, timeZone, astroPrefs.minCoreAltitude, astroPrefs.allowLowMoon])

  const turnOff = () => appState().patchSettings((d) => void (d.forecast = false))
  if (!enabled) {
    return (
      <div className="forecast-off">
        <span>
          Clouds, wind and fog for the next 16 days, and how colourful each sunrise and sunset could be.
          <span className="hint">Sends the coordinates of the view to Open-Meteo.</span>
        </span>
        <button className="btn primary" onClick={() => appState().patchSettings((d) => void (d.forecast = true))}>
          Show forecast
        </button>
      </div>
    )
  }
  if (!forecast) {
    return (
      <div className="forecast-off" role="status">
        {status === 'error' ? <span className="warn">Forecast unavailable{error ? `: ${error}` : ''}</span> : <span className="muted">Loading forecast…</span>}
        <div className="row">
          {status === 'error' && (
            <button type="button" className="btn" onClick={() => retryForecast()}>
              Retry
            </button>
          )}
          <button className="btn ghost" onClick={turnOff}>
            Turn off
          </button>
        </div>
      </div>
    )
  }

  const utc = zonedToUtc(date, minutes, timeZone)
  const hour = forecastHour(forecast.observer, utc)
  const today = days.find((d) => d.date === date)
  const todayDate = days[0]?.date ?? utcToZoned(Date.now(), timeZone).date
  const nightDate = minutes < 360 ? addDays(date, -1) : date
  const todayAstro = astroByDate.get(nightDate) ?? null
  const fog = hour ? fogRisk(hour) : null
  const wind = hour ? windLevel(hour.windSpeed, hour.windGusts) : null
  const dewSpread = hour && hour.temperature !== null && hour.dewPoint !== null ? hour.temperature - hour.dewPoint : null
  const dewRisk = dewSpread !== null && dewSpread <= 2
  const lastDate = days.length > 0 ? days[days.length - 1].date : null

  return (
    <div className="forecast">
      <div className="forecast-days" role="list" aria-label="Sunrise, sunset and astro night outlook by day">
        {days.map((d) => (
          <div role="listitem" key={d.date}>
            <DayChip
              day={d}
              astro={astroByDate.get(d.date) ?? null}
              selected={d.date === date}
              forecast={forecast}
              timeZone={timeZone}
              units={units}
              onPick={onPick}
              onSelectDate={(nextDate) => appState().patchSim({ date: nextDate })}
            />
          </div>
        ))}
      </div>
      {today || hour ? (
        <>
          <div className="forecast-detail">
            {today?.sunrise && <TwilightLine kind="Sunrise" t={today.sunrise} timeZone={timeZone} azimuth={forecast.sunriseAzimuth} />}
            {today?.sunset && <TwilightLine kind="Sunset" t={today.sunset} timeZone={timeZone} azimuth={forecast.sunsetAzimuth} />}
            {todayAstro?.clouds && (
              <>
                <span className="muted">Night</span>
                <span className={`glow-rating astro-${todayAstro.rating}`} title={astroTitle(todayAstro, timeZone)}>
                  {RATING_LABEL[todayAstro.rating]}
                </span>
                <span>
                  {todayAstro.clouds.label}, {todayAstro.clouds.meanCloud}% cloud
                  {todayAstro.moonlessDark.length === 0 && ', no moonless dark sky'}
                </span>
              </>
            )}
          </div>
          {hour && (
            <div className="forecast-hour">
              <span className="muted">At {formatClock(utcToZoned(hour.utc, timeZone).minutes)}</span>
              {hour.temperature !== null && (
                <span
                  title={
                    dewRisk
                      ? `Temperature ${formatTemperature(hour.temperature, units)}, dew point ${formatTemperature(hour.dewPoint, units)} (${dewSpread.toFixed(1)} °C spread): high risk of lens condensation / fogging`
                      : hour.dewPoint !== null
                        ? `Temperature ${formatTemperature(hour.temperature, units)}, dew point ${formatTemperature(hour.dewPoint, units)}`
                        : undefined
                  }
                >
                  <span className="muted">Temp</span> {formatTemperature(hour.temperature, units)}
                  {hour.dewPoint !== null && (
                    <>
                      {' '}
                      <span className={dewRisk ? 'warn' : 'muted'}>
                        (dew {formatTemperature(hour.dewPoint, units)}
                        {dewRisk ? ' · condensation' : ''})
                      </span>
                    </>
                  )}
                </span>
              )}
              <span title="Cloud cover: high (above ~6 km), mid (~2–6 km), low (below ~2 km), as in the bands under the time slider">
                <span className="muted">Cloud</span> {pct(hour.cloudHigh)} high, {pct(hour.cloudMid)} mid, {pct(hour.cloudLow)} low
              </span>
              <span title={wind?.note}>
                <span className="muted">Wind</span> {formatSpeed(hour.windSpeed, units)}
                {hour.windDirection !== null && ` ${compassPoint(hour.windDirection)}`}
                {hour.windGusts !== null && (
                  <>
                    , gusts <span className={wind?.level === 'strong' ? 'warn' : ''}>{formatSpeed(hour.windGusts, units)}</span>
                  </>
                )}
              </span>
              <span>
                <span className="muted">Visibility</span> {hour.visibility === null ? '—' : formatDistance(hour.visibility, units)}
              </span>
              <span>
                <span className="muted">Rain</span> {pct(hour.precipitationProbability)}
                {hour.precipitation !== null && hour.precipitation > 0 && ` (${formatPrecipitation(hour.precipitation, units)})`}
              </span>
              <span title={fog && fog.level !== 'low' ? fog.reason : 'Estimated from visibility, humidity, dew point and wind'}>
                <span className="muted">Fog</span>{' '}
                <span className={fog?.level === 'likely' ? 'warn' : ''}>{fog ? (fog.level === 'low' ? 'unlikely' : fog.level) : '—'}</span>
              </span>
            </div>
          )}
        </>
      ) : (
        <div className="muted">
          No forecast for {formatShortDate(date)}
          {lastDate ? `: it covers today to ${formatShortDate(lastDate)}.` : '.'}{' '}
          <button type="button" className="link-btn" onClick={() => appState().patchSim({ date: todayDate })}>
            Jump to today
          </button>
        </div>
      )}
      <div className="forecast-foot">
        <span title="Outlook for sunrise (↑) and sunset (↓) colour and the night sky (✦). Click one to go to it.">
          {(['poor', 'fair', 'good', 'great'] as const).map((r) => (
            <span key={r} className="legend-item">
              <span className={`legend-swatch glow-${r}`} aria-hidden="true" />
              {RATING_LABEL[r]}
            </span>
          ))}
        </span>
        {status === 'loading' && <span>Updating…</span>}
        {status === 'error' && (
          <>
            <span className="warn" title={error ?? undefined}>
              Update failed
            </span>
            <button type="button" className="link-btn" onClick={() => retryForecast()}>
              Retry
            </button>
          </>
        )}
        <span className="spacer" />
        <button className="link-btn" onClick={turnOff}>
          Turn off
        </button>
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
          Weather data by Open-Meteo.com
        </a>
      </div>
    </div>
  )
}
