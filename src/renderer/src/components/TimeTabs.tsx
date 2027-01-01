import { useMemo, useState, type ReactNode } from 'react'
import { NIGHT_SKY_BRIGHTNESS_RANGE } from '@shared/settings'
import { getEngine } from '../engine/instance'
import { archFramingLabel, astroNight, coreVisibilityStatus, galacticCoreEventsInWindow, LOW_MOON_ILLUMINATION } from '../lib/milkyWay'
import { nextTargetTransit, skyTargetReadings } from '../lib/nightSky'
import { seasonEvents } from '../lib/seasons'
import { LIGHT_WINDOWS, lightWindows, markerMinutes, type BandSegment, type LightWindow, type LightWindowDef } from '../lib/sun'
import {
  addDays,
  dateFromDayOfYear,
  dayOfYear,
  daysInYear,
  formatClock,
  formatDuration,
  formatShortDate,
  localMinutesOf,
  parseDate,
  utcToZoned,
  withYear,
  zonedToUtc
} from '../lib/time'
import { compassPoint } from '../lib/units'
import { useAppStore } from '../store/appStore'
import { useViewForecast } from './Forecast'
import { Icon } from './Icon'
import { MoonDisc } from './MoonDisc'
import { TrackSlider, type SliderMarker } from './Slider'
import { BAND_COLORS } from './skyColors'

const jump = (utc: number) => getEngine()?.sun.setInstant(utc)

/** A labelled value; with `utc`, a click sets the time to it. */
function Stat({ label, utc, title, children }: { label: string; utc?: number | null; title?: string; children: ReactNode }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      {utc != null ? (
        <button className="stat-value link" title={title ?? 'Go to this time'} onClick={() => jump(utc)}>
          {children}
        </button>
      ) : (
        <span className="stat-value" title={title}>
          {children}
        </span>
      )}
    </div>
  )
}

/** An event's time on the simulated day, or "—" when it falls outside it. */
function DayTime({ label, utc, title }: { label: string; utc: number | null; title?: string }) {
  const date = useAppStore((s) => s.sim.date)
  const timeZone = useAppStore((s) => s.sim.timeZone)
  const minutes = markerMinutes(utc, date, timeZone)
  return (
    <Stat label={label} utc={minutes === null ? null : utc} title={title}>
      {minutes === null ? '—' : formatClock(minutes)}
    </Stat>
  )
}

const direction = (azimuth: number) => `${Math.round(azimuth)}° ${compassPoint(azimuth)}`
const height = (altitude: number) => `${Math.abs(altitude).toFixed(1)}° ${altitude < 0 ? 'below' : 'up'}`

/** Where a body is now: its compass direction and height over the horizon. */
function Position({ body }: { body: { azimuth: number; altitude: number } | null }) {
  if (!body) return null
  return (
    <span className="sky-now" title={`Azimuth ${body.azimuth.toFixed(1)}°, altitude ${body.altitude.toFixed(1)}°`}>
      {direction(body.azimuth)} · {height(body.altitude)}
    </span>
  )
}

/** Shows or hides the line on the map toward a body. */
function LineOnMap({ setting, toward }: { setting: 'showSunIndicator' | 'showMoonIndicator' | 'showMilkyWayIndicator'; toward: string }) {
  const on = useAppStore((s) => s.settings[setting])
  const patchSettings = useAppStore((s) => s.patchSettings)
  return (
    <button type="button" className={`pill small ${on ? 'active' : ''}`} aria-pressed={on} title={`A line on the map toward ${toward}`} onClick={() => patchSettings((d) => void (d[setting] = !on))}>
      Line on map
    </button>
  )
}

/** Swatch for a light window: its bands side by side. */
function windowSwatch(def: LightWindowDef): string {
  const colors = def.bands.map((b) => BAND_COLORS[b])
  if (colors.length === 1) return colors[0]
  const stops = colors.map((c, i) => `${c} ${(i / colors.length) * 100}%, ${c} ${((i + 1) / colors.length) * 100}%`)
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

const formatDegrees = (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}°`

function windowRange(w: LightWindow): string {
  return `${w.fromPreviousDay ? '…' : formatClock(w.start)}–${w.intoNextDay ? '…' : formatClock(w.end)}`
}

function windowTitle(def: LightWindowDef, w: LightWindow): string {
  const notes = [`${def.label}: ${formatClock(w.start)}–${formatClock(w.end)} (${formatDuration((w.end - w.start) * 60000)})`]
  if (w.fromPreviousDay) notes.push('started the previous day')
  if (w.intoNextDay) notes.push('continues into the next day')
  if (w.kind === 'span') notes.push('the sun does not pass through it')
  return notes.join(' · ')
}

/**
 * Morning and evening times of golden hour, blue hour and the three twilights, one row each.
 * The rows the sun is in right now are highlighted.
 */
function LightWindowsTable({ bands, minutes }: { bands: readonly BandSegment[]; minutes: number }) {
  const patchSim = useAppStore((s) => s.patchSim)
  const windows = useMemo(() => lightWindows(bands), [bands])
  // From the bands themselves, so the highlight flips exactly where the slider shading does.
  const current = bands.find((b) => minutes >= b.start && minutes < b.end)?.band ?? null
  const cell = (def: LightWindowDef, list: LightWindow[]) =>
    list.length === 0
      ? '—'
      : list.map((w, i) => (
          <span key={i}>
            {i > 0 ? ', ' : ''}
            <button
              type="button"
              className="stat-value link"
              title={`${windowTitle(def, w)} · Click to jump to start`}
              onClick={() => patchSim({ minutes: Math.min(1439, Math.max(0, w.start)) })}
            >
              {windowRange(w)}
            </button>
          </span>
        ))
  return (
    <div className="light-windows" role="table" aria-label="Golden hour, blue hour and twilight times">
      <div role="row">
        <span role="columnheader" />
        <span role="columnheader" className="stat-label">
          Morning
        </span>
        <span role="columnheader" className="stat-label">
          Evening
        </span>
      </div>
      {LIGHT_WINDOWS.map((def) => {
        const list = windows[def.id]
        const spans = list.filter((w) => w.kind === 'span')
        // A window the sun never passes through (it peaks or bottoms out inside it) fills both columns.
        const whole = spans.length > 0 && spans.length === list.length
        return (
          <div key={def.id} role="row" className={current && def.bands.includes(current) ? 'now' : ''}>
            <span role="rowheader" title={`Sun between ${formatDegrees(def.from)} and ${formatDegrees(def.to)}`}>
              <span className="light-key" style={{ background: windowSwatch(def) }} aria-hidden="true" />
              {def.label}
            </span>
            {whole ? (
              <span role="cell" className="whole">
                {spans.length === 1 && spans[0].fromPreviousDay && spans[0].intoNextDay ? 'all day' : cell(def, spans)}
              </span>
            ) : (
              <>
                <span role="cell">{cell(def, list.filter((w) => w.kind !== 'evening'))}</span>
                <span role="cell">{cell(def, list.filter((w) => w.kind === 'evening'))}</span>
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** "today 14:05" or "Nov 24 14:05" for an instant. */
function eventTime(utc: number | null, date: string, timeZone: string): string {
  if (utc === null) return '—'
  const local = utcToZoned(utc, timeZone)
  return `${local.date === date ? 'today' : formatShortDate(local.date)} ${formatClock(local.minutes)}`
}

const NO_BANDS: BandSegment[] = []

/** Sun and moon times and positions, and the day's golden hour, blue hour and twilights. */
export function SunMoonTab() {
  const sim = useAppStore((s) => s.sim)
  const sun = useAppStore((s) => s.sun)
  const moon = useAppStore((s) => s.moon)
  const imperial = useAppStore((s) => s.settings.units === 'imperial')
  if (!sun) return null
  const dayLength = sun.sunrise && sun.sunset ? formatDuration(sun.sunset - sun.sunrise) : sun.polar === 'day' ? '24 h' : sun.polar === 'night' ? '0 h' : '—'
  const lit = moon ? Math.round(moon.illumination * 100) : 0
  // Soonest first: the full moon while waxing, the new moon while waning.
  const phases = moon
    ? [
        { label: 'Full', utc: moon.nextFullMoon },
        { label: 'New', utc: moon.nextNewMoon }
      ].sort((a, b) => (a.utc ?? Infinity) - (b.utc ?? Infinity))
    : []
  return (
    <div className="sun-moon">
      <div className="sky-body">
        <div className="sky-title">
          <span className="body-key sun" aria-hidden="true" />
          Sun
          <Position body={sun} />
          <LineOnMap setting="showSunIndicator" toward="the sun" />
        </div>
        <div className="stats">
          {sun.polar ? (
            <Stat label="Sunrise and sunset">{sun.polar === 'day' ? 'Up all day' : 'Down all day'}</Stat>
          ) : (
            <>
              <DayTime label="Sunrise" utc={sun.sunrise} />
              <DayTime label="Sunset" utc={sun.sunset} />
            </>
          )}
          <DayTime label="Noon" utc={sun.solarNoon} title="Solar noon, the sun's highest point" />
          <Stat label="Day length">{dayLength}</Stat>
        </div>
      </div>
      {moon && (
        <div className="sky-body">
          <div className="sky-title">
            <MoonDisc illumination={moon.illumination} brightLimb={moon.brightLimb} size={16} label={`${moon.phaseName}, ${lit}% illuminated`} />
            Moon
            <Position body={moon} />
            <LineOnMap setting="showMoonIndicator" toward="the moon" />
          </div>
          <div className="stats">
            {moon.polar ? (
              <Stat label="Moonrise and moonset">{moon.polar === 'up' ? 'Up all day' : 'Down all day'}</Stat>
            ) : (
              <>
                <DayTime label="Moonrise" utc={moon.rise} />
                <DayTime label="Moonset" utc={moon.set} />
              </>
            )}
            <DayTime
              label="Highest"
              utc={moon.transit}
              title={moon.transitAltitude != null ? `${moon.transitAltitude.toFixed(1)}° up` : 'Not on this date'}
            />
            <Stat
              label="Phase"
              title={`${phases.map((e) => `${e.label} moon ${eventTime(e.utc, sim.date, sim.timeZone)}`).join(' · ')} · distance ${
                imperial ? `${Math.round(moon.distanceKm / 1.609344).toLocaleString('en-US')} mi` : `${Math.round(moon.distanceKm).toLocaleString('en-US')} km`
              }`}
            >
              {moon.phaseName}, {lit}%
            </Stat>
          </div>
        </div>
      )}
      <LightWindowsTable bands={sun.bands ?? NO_BANDS} minutes={sim.minutes} />
    </div>
  )
}

const MIN_ALT_OPTIONS = [0, 5, 10, 15, 20] as const

/** Renders each time span in a list as its own clickable jump button. */
function SpanLinks({
  spans,
  timeZone,
  totalMs
}: {
  spans: ReadonlyArray<{ start: number; end: number }>
  timeZone: string
  totalMs: number
}) {
  const clock = (t: number) => formatClock(localMinutesOf(t, timeZone))
  return (
    <span className="span-links">
      {spans.map((w, i) => (
        <span key={w.start}>
          {i > 0 ? ', ' : ''}
          <button
            type="button"
            className="stat-value link"
            title={`${clock(w.start)}–${clock(w.end)} (${formatDuration(w.end - w.start)}${spans.length > 1 ? `, ${formatDuration(totalMs)} total` : ''}). Go to its start`}
            onClick={() => jump(w.start)}
          >
            {clock(w.start)}–{clock(w.end)}
          </button>
        </span>
      ))}
    </span>
  )
}

/** Tonight's dark sky and Milky Way core, and a finder for other night-sky targets. */
export function NightTab() {
  const sim = useAppStore((s) => s.sim)
  const sunUtc = useAppStore((s) => s.sun?.utc ?? null)
  const moon = useAppStore((s) => s.moon)
  const milkyWay = useAppStore((s) => s.milkyWay)
  const horizonState = useAppStore((s) => s.horizon)
  const target = useAppStore((s) => s.target)
  const prefs = useAppStore((s) => s.settings.astro)
  const starBrightness = useAppStore((s) => (s.settings.lighting === 'sun' && s.settings.nightSky.enabled ? s.settings.nightSky.brightness : null))
  const forecastEnabled = useAppStore((s) => s.settings.forecast)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const { usable: forecast } = useViewForecast()
  const [targetId, setTargetId] = useState('orion')

  // Before 06:00 local, show the night that started the previous evening so clicking a post-midnight peak stays on the same night.
  const nightDate = sim.minutes < 360 ? addDays(sim.date, -1) : sim.date
  // While the horizon panorama is open, its observer and skyline.
  const skyline = horizonState.open && horizonState.horizon !== null && horizonState.observer !== null ? horizonState : null
  const latitude = skyline ? skyline.observer!.latitude : (target?.latitude ?? 0)
  const longitude = skyline ? skyline.observer!.longitude : (target?.longitude ?? 0)
  const horizon = skyline ? skyline.horizon : null
  const weather = forecast?.observer ?? null
  const minCoreAltitude = prefs.minCoreAltitude
  const maxMoonIllumination = prefs.allowLowMoon ? LOW_MOON_ILLUMINATION : 0
  const night = useMemo(
    () => astroNight(nightDate, sim.timeZone, latitude, longitude, { minCoreAltitude, maxMoonIllumination, horizon, weather }),
    [nightDate, sim.timeZone, latitude, longitude, minCoreAltitude, maxMoonIllumination, horizon, weather]
  )
  // Align Core rise / highest / set with the nightStart..nightEnd window (12:00 → 12:00 next day).
  const nightCore = useMemo(
    () => galacticCoreEventsInWindow(night.nightStart, night.nightEnd, latitude, longitude),
    [night.nightStart, night.nightEnd, latitude, longitude]
  )
  const utc = sunUtc ?? zonedToUtc(sim.date, sim.minutes, sim.timeZone)
  const readings = useMemo(() => skyTargetReadings(utc, latitude, longitude), [utc, latitude, longitude])
  const selected = readings.find((r) => r.id === targetId) ?? readings[0]
  const polar = nightCore.polar ?? milkyWay?.polar
  const status = coreVisibilityStatus(utc, latitude, longitude, {
    minCoreAltitude,
    maxMoonIllumination,
    horizon,
    polar,
    corePos: milkyWay ?? undefined,
    moonAlt: moon?.altitude,
    moonIllumination: moon?.illumination
  })

  const clock = (t: number) => formatClock(localMinutesOf(t, sim.timeZone))
  const nightEventTitle = (t: number | null, extra?: string) => {
    if (t === null) return extra
    const local = utcToZoned(t, sim.timeZone)
    const parts = [`${formatShortDate(local.date)} ${formatClock(local.minutes)}`]
    if (extra) parts.push(extra)
    parts.push('Go to this time')
    return parts.join(' · ')
  }
  const headline =
    night.astroDark.length === 0
      ? `It doesn’t get fully dark (the sun reaches ${night.darkestSunAltitude.toFixed(1)}°)`
      : night.moonlessDark.length === 0
        ? 'The moon is up all night'
        : night.coreDarkWindows.length > 0
          ? 'The Milky Way core is visible in a dark sky'
          : polar === 'down'
            ? 'Dark sky, but the core never rises here'
            : `Dark sky, but the core stays below ${night.skylineAware ? 'the skyline or ' : ''}${minCoreAltitude}°`
  const clouds = night.clouds

  return (
    <div className="night-tab">
      <div className="sky-title">
        <span className="body-key milky-way" aria-hidden="true" />
        <span>
          <span className="muted">
            Night of {formatShortDate(night.date)}–{parseDate(addDays(night.date, 1)).day}:
          </span>{' '}
          {headline}
        </span>
        {night.skylineAware && (
          <span className="badge ok" title="Core visibility is clipped against the traced Horizon skyline">
            Skyline-aware
          </span>
        )}
        <LineOnMap setting="showMilkyWayIndicator" toward="the Milky Way core" />
      </div>
      <div className="stats wide">
        {night.moonlessDark.length > 0 ? (
          <Stat label={prefs.allowLowMoon ? 'Dark sky' : 'Dark, no moon'}>
            <SpanLinks spans={night.moonlessDark} timeZone={sim.timeZone} totalMs={night.totalMoonlessDarkMs} />
          </Stat>
        ) : (
          night.astroDark.length > 0 && (
            <Stat label="Night">
              <SpanLinks spans={night.astroDark} timeZone={sim.timeZone} totalMs={night.totalAstroDarkMs} />
            </Stat>
          )
        )}
        {night.coreDarkWindows.length > 0 && (
          <Stat label="Core visible">
            <SpanLinks spans={night.coreDarkWindows} timeZone={sim.timeZone} totalMs={night.totalCoreDarkMs} />
          </Stat>
        )}
        {night.peakCore && (
          <Stat label="Core at its best" utc={night.peakCore.utc} title={`${night.peakCore.altitude.toFixed(1)}° up toward ${compassPoint(night.peakCore.azimuth)}`}>
            {clock(night.peakCore.utc)}, {Math.round(night.peakCore.altitude)}° up
          </Stat>
        )}
        {clouds && (
          <Stat
            label="Clouds"
            utc={clouds.bestUtc}
            title={`${clouds.meanCloud}% cover on average, ${clouds.minCloud}% at best.${clouds.bestUtc !== null ? ' Go to the clearest sky' : ''}`}
          >
            {clouds.label}, {clouds.meanCloud}%
          </Stat>
        )}
        {!nightCore.polar && (
          <>
            <Stat label="Core rises" utc={nightCore.rise} title={nightEventTitle(nightCore.rise)}>
              {nightCore.rise !== null ? clock(nightCore.rise) : '—'}
            </Stat>
            <Stat
              label="Core highest"
              utc={nightCore.transit}
              title={nightEventTitle(nightCore.transit, nightCore.transitAltitude != null ? `${nightCore.transitAltitude.toFixed(1)}° up` : undefined)}
            >
              {nightCore.transit !== null ? clock(nightCore.transit) : '—'}
            </Stat>
            <Stat label="Core sets" utc={nightCore.set} title={nightEventTitle(nightCore.set)}>
              {nightCore.set !== null ? clock(nightCore.set) : '—'}
            </Stat>
          </>
        )}
        {milkyWay && (
          <Stat
            label="Core now"
            title={`Azimuth ${milkyWay.azimuth.toFixed(1)}°, altitude ${milkyWay.altitude.toFixed(1)}°. The arch peaks ${milkyWay.archElevation.toFixed(0)}° up toward ${compassPoint(milkyWay.archApexAzimuth)}, tilted ${milkyWay.coreTilt.toFixed(0)}° at the core: ${archFramingLabel(milkyWay.framing)}.`}
          >
            {status.label}, {direction(milkyWay.azimuth)}
          </Stat>
        )}
      </div>
      {!forecastEnabled && (
        <div className="hint night-weather-hint">
          Cloud cover isn’t shown because Weather forecast is off.{' '}
          <button type="button" className="link-btn" onClick={() => patchSettings((d) => void (d.forecast = true))}>
            Enable forecast
          </button>
        </div>
      )}
      <div className="night-foot">
        {selected && (
          <div className="night-find">
            <label className="muted" htmlFor="sky-target">
              Find
            </label>
            <select id="sky-target" className="input" value={selected.id} onChange={(e) => setTargetId(e.target.value)}>
              {readings.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <Position body={selected} />
            <button
              className="btn"
              title={`Look toward ${selected.name} from eye level`}
              onClick={() => void getEngine()?.lookAtSky(selected.azimuth, Math.max(0, selected.altitude))}
            >
              Look
            </button>
            <button
              className="btn"
              title={`Go to the next time ${selected.name} is highest in the sky`}
              onClick={() => {
                const t = nextTargetTransit(selected, utc, latitude, longitude)
                if (t !== null) jump(t)
              }}
            >
              Next peak
            </button>
          </div>
        )}
        <label className="night-pref" title="How high the core must be to count as visible">
          <span className="muted">Core above</span>
          <select className="input" value={minCoreAltitude} onChange={(e) => patchSettings((d) => void (d.astro.minCoreAltitude = Number(e.target.value)))}>
            {MIN_ALT_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v}°
              </option>
            ))}
          </select>
        </label>
        <label className="switch night-pref" title="Count the sky as dark with a thin moon (10% lit or less)">
          <span className="muted">Allow thin moon</span>
          <input type="checkbox" checked={prefs.allowLowMoon} onChange={(e) => patchSettings((d) => void (d.astro.allowLowMoon = e.target.checked))} />
        </label>
        {starBrightness !== null && (
          <label className="night-pref" title="How bright the stars and the Milky Way are drawn on the map">
            <span className="muted">Star brightness</span>
            <input
              type="range"
              min={NIGHT_SKY_BRIGHTNESS_RANGE.min}
              max={NIGHT_SKY_BRIGHTNESS_RANGE.max}
              step={0.05}
              value={starBrightness}
              onChange={(e) => patchSettings((d) => void (d.nightSky.brightness = Number(e.target.value)))}
            />
          </label>
        )}
      </div>
    </div>
  )
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The day of the year, with the equinoxes and solstices, and the year. */
export function SeasonTab() {
  const date = useAppStore((s) => s.sim.date)
  const timeZone = useAppStore((s) => s.sim.timeZone)
  const patchSim = useAppStore((s) => s.patchSim)
  const { year } = parseDate(date)
  const markers = useMemo<SliderMarker[]>(
    () =>
      seasonEvents(year).map((e) => {
        const local = utcToZoned(e.utc, timeZone)
        return { value: dayOfYear(local.date), label: `${e.id.endsWith('equinox') ? 'Equinox' : 'Solstice'} ${formatShortDate(local.date)}`, className: 'season', title: `${e.label}: ${local.date} ${formatClock(local.minutes)}` }
      }),
    [year, timeZone]
  )
  return (
    <div className="season-tab">
      <div className="grow">
        <TrackSlider
          ariaLabel="Day of year"
          min={1}
          max={daysInYear(year)}
          step={1}
          value={dayOfYear(date)}
          valueText={date}
          onChange={(d) => patchSim({ date: dateFromDayOfYear(year, d) })}
          background="linear-gradient(90deg, #2b4058, #4c7381 25%, #6a9360 45%, #86a05c 55%, #4c7381 75%, #2b4058)"
          markers={markers}
        />
        <div className="slider-ticks months">
          {MONTHS.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
      </div>
      <div className="season-year">
        <button className="icon-btn small" title="Previous year" aria-label="Previous year" onClick={() => patchSim({ date: withYear(date, year - 1) })}>
          <Icon name="chevronLeft" size={14} />
        </button>
        {year}
        <button className="icon-btn small" title="Next year" aria-label="Next year" onClick={() => patchSim({ date: withYear(date, year + 1) })}>
          <Icon name="chevronRight" size={14} />
        </button>
      </div>
    </div>
  )
}
