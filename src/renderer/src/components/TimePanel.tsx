import { useMemo, useRef, useState } from 'react'
import { getEngine } from '../engine/instance'
import { PLAYBACK_SPEEDS } from '../engine/SunController'
import { sunlitBands } from '../lib/horizon'
import { lightAt, markerMinutes, type BandSegment, type SkyBand } from '../lib/sun'
import { addDays, formatClock, formatDuration, formatLongDate, formatOffset, formatTimeZoneLabel, parseClock } from '../lib/time'
import { useAppStore, type PlaybackSpeedId, type TimeTab } from '../store/appStore'
import { CloudLanes, ForecastSection, useViewForecast } from './Forecast'
import { Icon } from './Icon'
import { TrackSlider, type SliderMarker } from './Slider'
import { NightTab, SeasonTab, SunMoonTab } from './TimeTabs'
import { BAND_COLORS } from './skyColors'
import { useSheet } from '../hooks/useSheets'

const SPOT_SUN = '#a9d1f2'
const SPOT_SHADE = '#1f2b55'

/** Two tones only, sun on the marker or not: twilight and golden hour are flat-horizon ideas. */
function sunlitGradient(bands: Array<[number, number]>): string {
  if (bands.length === 0) return SPOT_SHADE
  const pct = (m: number) => `${((m / 1440) * 100).toFixed(2)}%`
  const stops: string[] = []
  let at = 0
  for (const [start, end] of bands) {
    stops.push(`${SPOT_SHADE} ${pct(at)}`, `${SPOT_SHADE} ${pct(start)}`, `${SPOT_SUN} ${pct(start)}`, `${SPOT_SUN} ${pct(end)}`)
    at = end
  }
  stops.push(`${SPOT_SHADE} ${pct(at)}`, `${SPOT_SHADE} 100%`)
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

/** Hard-edged bands, so the start and end of each window can be read off the slider. */
function dayGradient(bands: readonly BandSegment[]): string {
  if (bands.length === 0) return 'var(--panel-hover)'
  const pct = (m: number) => `${((m / 1440) * 100).toFixed(3)}%`
  const stops = bands.map((b) => `${BAND_COLORS[b.band]} ${pct(b.start)} ${pct(b.end)}`)
  return `linear-gradient(90deg, ${stops.join(', ')})`
}

/** The swatch beside the light's name; golden hour spans two bands and shows the brighter. */
const lightColor = (band: SkyBand) => BAND_COLORS[band === 'goldenTwilight' ? 'golden' : band]

/** ~100 m precision: plenty for sun times. */
function shortLatLon(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(3)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(3)}° ${lon < 0 ? 'W' : 'E'}`
}

const NO_BANDS: BandSegment[] = []

const TABS: Array<[TimeTab, string]> = [
  ['sun', 'Sun & moon'],
  ['night', 'Milky Way'],
  ['weather', 'Weather'],
  ['season', 'Season']
]

/** The clock: shows the simulated time, and takes a typed one ("17:45", "1745", "5:45 pm"). */
function ClockField({ minutes, onCommit }: { minutes: number; onCommit: (minutes: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  return (
    <input
      className="time-clock"
      aria-label="Local time"
      title="Type a time, e.g. 17:45"
      spellCheck={false}
      value={draft ?? formatClock(minutes)}
      onFocus={(e) => {
        cancelled.current = false
        setDraft(e.target.value)
        e.target.select()
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const typed = draft === null || cancelled.current ? null : parseClock(draft)
        if (typed !== null && typed !== Math.floor(minutes)) onCommit(typed)
        setDraft(null)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        cancelled.current = e.key === 'Escape'
        e.stopPropagation()
        e.currentTarget.blur()
      }}
    />
  )
}

/** The date in words over a native date input: a click opens its calendar, and typing works too. */
function DateField({ date, onCommit }: { date: string; onCommit: (date: string) => void }) {
  return (
    <span className="time-date-field" title="Pick a date">
      <span aria-hidden="true">{formatLongDate(date)}</span>
      <input
        type="date"
        aria-label="Date"
        value={date}
        onChange={(e) => e.target.value && onCommit(e.target.value)}
        onClick={(e) => {
          try {
            e.currentTarget.showPicker()
          } catch {
            // The input still takes a typed date.
          }
        }}
      />
    </span>
  )
}

/** The clock, date and day slider, with the details one tab at a time underneath. */
export function TimePanel() {
  const sheet = useSheet('time')
  const open = useAppStore((s) => s.panels.time)
  const tab = useAppStore((s) => s.timeTab)
  const sim = useAppStore((s) => s.sim)
  const sun = useAppStore((s) => s.sun)
  const units = useAppStore((s) => s.settings.units)
  const set = useAppStore((s) => s.set)
  const patchSim = useAppStore((s) => s.patchSim)
  const togglePanel = useAppStore((s) => s.togglePanel)
  const target = useAppStore((s) => s.target)
  const spotSun = useAppStore((s) => s.spotSun)
  const inspect = useAppStore((s) => s.inspect)
  const { usable: forecast } = useViewForecast()

  // `sun` is replaced every playback frame; these only change with the date and place.
  const sunrise = sun?.sunrise ?? null
  const solarNoon = sun?.solarNoon ?? null
  const sunset = sun?.sunset ?? null
  const dayMarkers = useMemo(() => {
    const rise = markerMinutes(sunrise, sim.date, sim.timeZone)
    const noon = markerMinutes(solarNoon, sim.date, sim.timeZone)
    const down = markerMinutes(sunset, sim.date, sim.timeZone)
    const markers: SliderMarker[] = []
    if (rise !== null) markers.push({ value: rise, label: `↑ ${formatClock(rise)}`, title: 'Sunrise' })
    if (noon !== null) markers.push({ value: noon, label: `noon ${formatClock(noon)}`, title: 'Solar noon' })
    if (down !== null) markers.push({ value: down, label: `↓ ${formatClock(down)}`, title: 'Sunset' })
    return markers
  }, [sunrise, solarNoon, sunset, sim.date, sim.timeZone])
  const bands = sun?.bands ?? NO_BANDS
  const dayBackground = useMemo(() => dayGradient(bands), [bands])

  // With a marker whose terrain sun times are known, show direct sun on it alongside the sky light bar.
  const spot = spotSun?.status === 'ready' && spotSun.date === sim.date && spotSun.timeZone === sim.timeZone ? spotSun : null
  const spotSlider = useMemo(() => {
    if (!spot) return null
    const spotBands = sunlitBands(spot.spans, spot.date, spot.timeZone)
    const markers: SliderMarker[] = []
    const rise = markerMinutes(spot.firstLight, spot.date, spot.timeZone)
    const down = markerMinutes(spot.lastLight, spot.date, spot.timeZone)
    if (rise !== null) markers.push({ value: rise, label: `↑ ${formatClock(rise)}`, title: 'First light on the pin', className: 'spot' })
    if (down !== null) markers.push({ value: down, label: `↓ ${formatClock(down)}`, title: 'Last light on the pin', className: 'spot' })
    const summary =
      spotBands.length === 0
        ? 'No direct sun at the pin on this date'
        : rise === null && down === null && spotBands.length === 1
          ? 'Direct sun at the pin all day'
          : `Direct sun at the pin: ${formatDuration(spot.sunlitMs)}${spotBands.length > 1 ? ` in ${spotBands.length} periods` : ''}`
    const shortSummary =
      spotBands.length === 0
        ? 'Pin: in shade all day'
        : rise === null && down === null && spotBands.length === 1
          ? 'Pin: sun all day'
          : `Pin: ${formatDuration(spot.sunlitMs)} sun${spotBands.length > 1 ? ` (${spotBands.length}×)` : ''}`
    return { background: sunlitGradient(spotBands), markers, summary, shortSummary }
  }, [spot])

  if (!open) return null
  const engine = getEngine()
  const light = lightAt(bands, sim.minutes)
  const offsetText = formatOffset(sun?.offsetMinutes ?? 0)
  const zoneBadge = sun?.zoneName || offsetText
  const placeZoneLabel = formatTimeZoneLabel(sim.timeZone, sun?.offsetMinutes ?? 0)

  return (
    <div {...sheet} className="panel time-panel" role="region" aria-label="Time and light">
      <div className="time-head">
        <div className="time-clock-group">
          <ClockField minutes={sim.minutes} onCommit={(minutes) => patchSim({ minutes })} />
          <span className="badge time-zone-badge" title={`${sim.timeZone} (${offsetText})`}>
            {zoneBadge}
          </span>
        </div>
        <div className="time-date">
          <button className="icon-btn small" title="Previous day" aria-label="Previous day" onClick={() => patchSim({ date: addDays(sim.date, -1) })}>
            <Icon name="chevronLeft" size={14} />
          </button>
          <DateField date={sim.date} onCommit={(date) => patchSim({ date })} />
          <button className="icon-btn small" title="Next day" aria-label="Next day" onClick={() => patchSim({ date: addDays(sim.date, 1) })}>
            <Icon name="chevronRight" size={14} />
          </button>
        </div>
        {(light || (spotSlider && inspect)) && (
          <div className="time-light">
            {light && (
              <span className="time-light-phase">
                <span className="light-key" style={{ background: lightColor(light.band) }} aria-hidden="true" />
                <span>{light.name}</span>
                {light.until !== null && <span className="muted">until {formatClock(light.until)}</span>}
              </span>
            )}
            {spotSlider && inspect && (
              <span
                className="time-light-spot"
                title={`${spotSlider.summary} at ${shortLatLon(inspect.latitude, inspect.longitude)} (light: direct sun, dark: terrain shade).`}
              >
                <span className="spot-key" aria-hidden="true" />
                <span>{spotSlider.shortSummary}</span>
              </span>
            )}
          </div>
        )}
        <div className="time-play">
          <button className="btn ghost" onClick={() => engine?.sun.setNow()} title="Back to the current time">
            Now
          </button>
          <button
            className="icon-btn"
            title={sim.playing ? 'Pause (Space)' : 'Play the day (Space)'}
            aria-label={sim.playing ? 'Pause' : 'Play'}
            onClick={() => engine?.sun.togglePlay()}
          >
            <Icon name={sim.playing ? 'pause' : 'play'} size={16} />
          </button>
          <select
            className="input quiet"
            value={sim.speed}
            aria-label="Playback speed"
            title="Playback speed"
            onChange={(e) => patchSim({ speed: e.target.value as PlaybackSpeedId })}
          >
            {Object.entries(PLAYBACK_SPEEDS).map(([id, s]) => (
              <option key={id} value={id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <button className="icon-btn small" title="Close (T)" aria-label="Close time" onClick={() => togglePanel('time', false)}>
          <Icon name="close" size={14} />
        </button>
      </div>

      <div className="time-slider">
        <TrackSlider
          ariaLabel="Time of day"
          min={0}
          max={1439}
          step={1}
          value={Math.min(1439, sim.minutes)}
          valueText={formatClock(sim.minutes)}
          onChange={(minutes) => patchSim({ minutes })}
          background={dayBackground}
          markers={dayMarkers}
        />
        {spotSlider && inspect && (
          <div
            className="spot-sun-lane"
            role="group"
            aria-label={spotSlider.summary}
            title={`${spotSlider.summary} at ${shortLatLon(inspect.latitude, inspect.longitude)} (light: direct sun, dark: terrain shade)`}
          >
            <span className="spot-lane-dot" aria-hidden="true" />
            <div className="spot-sun-track" style={{ background: spotSlider.background }}>
              {spotSlider.markers.map((m, i) => (
                <button
                  key={i}
                  type="button"
                  className="spot-sun-tick"
                  style={{ left: `${(Math.min(1439, Math.max(0, m.value)) / 1439) * 100}%` }}
                  title={`${m.title}: ${formatClock(m.value)} · Click to jump`}
                  aria-label={`${m.title}: ${formatClock(m.value)}`}
                  onClick={() => patchSim({ minutes: Math.min(1439, Math.max(0, Math.round(m.value))) })}
                />
              ))}
            </div>
          </div>
        )}
        {tab === 'weather' && forecast && <CloudLanes forecast={forecast} date={sim.date} timeZone={sim.timeZone} />}
        <div className="slider-ticks">
          {['00', '03', '06', '09', '12', '15', '18', '21', '24'].map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>

      <div className="time-foot">
        <div className="time-tabs" role="group" aria-label="Details">
          {TABS.map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} aria-expanded={tab === id} onClick={() => set({ timeTab: tab === id ? null : id })}>
              {label}
            </button>
          ))}
        </div>
        <span
          className="time-place"
          title={`Everything here is calculated for the ground at the center of the view (the ring on the map while a tab is open)${target ? `: ${shortLatLon(target.latitude, target.longitude)}` : ''}. Time zone: ${sim.timeZone} (${offsetText}). Pan the map to move it.`}
        >
          Center of the view · {placeZoneLabel}
        </span>
      </div>

      {tab && (
        <div className="time-body">
          {tab === 'sun' && <SunMoonTab />}
          {tab === 'night' && <NightTab />}
          {tab === 'weather' && (
            <ForecastSection date={sim.date} minutes={sim.minutes} timeZone={sim.timeZone} units={units} onPick={(utc) => engine?.sun.setInstant(utc)} />
          )}
          {tab === 'season' && <SeasonTab />}
        </div>
      )}
    </div>
  )
}
