import { useMemo, useState, type ReactNode } from 'react'
import { formatLatLon } from '@shared/coords'
import { getEngine } from '../engine/instance'
import {
  computeFramingCoverage,
  findAlignments,
  type AlignmentMatch,
  type MoonSkyFilter
} from '../lib/alignment'
import { findCoreAlignments, horizonAtCamera, type CoreAlignmentNight, type CoreAlignmentResult } from '../lib/coreAlignment'
import { formatFocal, lensView } from '../lib/lens'
import { LOW_MOON_ILLUMINATION } from '../lib/milkyWay'
import type { SkyBand } from '../lib/sun'
import { addDays, formatClock, formatDuration, formatLongDate, formatShortDate, localMinutesOf, parseDate, zoneAbbreviation, zonedToUtc } from '../lib/time'
import { lookupTimeZone } from '../lib/timezone'
import { compassPoint, FEET_PER_METER, formatDistance, formatElevation } from '../lib/units'
import { useAppStore, type AlignmentFilters, type AlignmentRangePreset } from '../store/appStore'
import { Icon } from './Icon'
import { MoonDisc } from './MoonDisc'
import { NumberField } from './NumberField'
import { StandSection } from './StandSection'
import { useSheet } from '../hooks/useSheets'

const RANGE_DAYS: Record<Exclude<AlignmentRangePreset, 'custom'>, number> = {
  '30d': 30,
  '90d': 90,
  '1y': 365,
  '2y': 730
}

const SKY_FILTER_OPTIONS: ReadonlyArray<{ id: MoonSkyFilter; label: string }> = [
  { id: 'any', label: 'Any sky' },
  { id: 'golden-blue', label: 'Golden and blue hour' },
  { id: 'golden', label: 'Golden hour' },
  { id: 'blue', label: 'Blue hour' },
  { id: 'twilight', label: 'Twilight' },
  { id: 'night', label: 'Night' },
  { id: 'day', label: 'Daylight' }
]

const BODY_OPTIONS: ReadonlyArray<{ id: AlignmentFilters['bodies']; label: string; title?: string }> = [
  { id: 'both', label: 'Both', title: 'Sun and moon' },
  { id: 'sun', label: 'Sun' },
  { id: 'moon', label: 'Moon' },
  { id: 'core', label: 'Milky Way', title: 'The Milky Way’s bright core above the subject' }
]

const ILLUM_PRESETS = [0, 25, 50, 75, 90, 95] as const

const SKY_BAND_LABEL: Record<SkyBand, string> = {
  night: 'night',
  astronomical: 'late twilight',
  nautical: 'twilight',
  blue: 'blue hour',
  goldenTwilight: 'golden hour',
  golden: 'golden hour',
  day: 'daylight'
}

function signedDeg(v: number, digits = 2): string {
  const sign = v > 0 ? '+' : v < 0 ? '−' : ''
  return `${sign}${Math.abs(v).toFixed(digits)}°`
}

/** How far off the exact line, in words: "0.3° right". */
function missLabel(deg: number, positive: string, negative: string): string {
  const size = Math.abs(deg).toFixed(1)
  return size === '0.0' ? '' : `${size}° ${deg > 0 ? positive : negative}`
}

const missLabels = (m: AlignmentMatch) => [missLabel(m.deltaAz, 'right', 'left'), missLabel(m.deltaAlt, 'high', 'low')].filter(Boolean).join(', ') || 'Exact'

function signedElev(meters: number, units: 'metric' | 'imperial'): string {
  const sign = meters > 0 ? '+' : meters < 0 ? '−' : ''
  return `${sign}${formatElevation(Math.abs(meters), units)}`
}

function formatLinearSize(meters: number, units: 'metric' | 'imperial'): string {
  if (!Number.isFinite(meters) || meters <= 0) return '—'
  if (units === 'imperial') {
    const ft = meters * FEET_PER_METER
    if (ft < 10) return `${ft.toFixed(1)} ft`
    if (ft < 5280 * 0.25) return `${Math.round(ft).toLocaleString('en-US')} ft`
    return `${(meters / 1609.344).toFixed(2)} mi`
  }
  if (meters < 10) return `${meters.toFixed(1)} m`
  if (meters < 1000) return `${Math.round(meters).toLocaleString('en-US')} m`
  return `${(meters / 1000).toFixed(2)} km`
}

export function AlignmentPanel() {
  const open = useAppStore((s) => s.alignment.open)
  return open ? <AlignmentPanelBody /> : null
}

/** One date: a click sets the time, the figure beside it also stands at the camera. */
function ResultRow({
  active,
  title,
  lookLabel,
  icon,
  date,
  time,
  onSelect,
  children
}: {
  active: boolean
  title: string
  lookLabel: string
  icon: ReactNode
  date: string
  time: string
  onSelect: (look: boolean) => void
  children: ReactNode
}) {
  return (
    <div className={`align-result ${active ? 'active' : ''}`} role="listitem">
      <button className="align-result-main" onClick={() => onSelect(false)} title={title}>
        <span className="align-body-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="align-result-info">
          <span className="align-result-top">
            <span className="align-result-date">{date}</span>
            <span className="align-result-time">{time}</span>
          </span>
          <span className="align-result-sub muted">{children}</span>
        </span>
      </button>
      <button className="icon-btn small align-result-look" title="Set the time and look from the camera" aria-label={lookLabel} onClick={() => onSelect(true)}>
        <Icon name="person" size={13} />
      </button>
    </div>
  )
}

/** "Sat, Jun 12–13, 2027": the night that starts on `date`. */
function formatNight(date: string): string {
  const next = addDays(date, 1)
  const until = parseDate(next).day === 1 ? formatShortDate(next) : String(parseDate(next).day)
  return formatLongDate(date).replace(/, (-?\d+)$/, `–${until}, $1`)
}

/** Why the finder has no Milky Way nights. */
function coreEmptyReason(result: CoreAlignmentResult, minAbove: number, maxAbove: number, fullYear: boolean): string {
  if (result.unreachable === 'path') {
    const at = result.aboveInDirection
    if (!at) return 'The Milky Way core never passes in this direction from this camera spot.'
    const low = Math.round(at.min)
    const high = Math.round(at.max)
    const where =
      at.max <= 0
        ? 'stays below the subject’s height'
        : at.max < minAbove
          ? `gets no more than ${at.max.toFixed(1)}° above it`
          : at.min > maxAbove
            ? `is ${low === high ? low : `${low}–${high}`}° above it`
            : 'only passes lower and higher'
    return `The Milky Way core never stands ${minAbove}–${maxAbove}° above this subject from this camera spot. In this direction, it ${where}.`
  }
  if (result.unreachable === 'terrain') return 'The Milky Way core passes there, but always behind terrain from this camera spot.'
  if (result.darkNights === 0) return `The Milky Way core does stand there, but never while the sky is fully dark${fullYear ? ', at any time of year.' : ' in this date range. Try a longer one.'}`
  return `The Milky Way core does stand there in a dark sky on ${result.darkNights} ${result.darkNights === 1 ? 'night' : 'nights'} in this date range, but always with the moon up.`
}

function AlignmentPanelBody() {
  const sheet = useSheet('alignment')
  const state = useAppStore((s) => s.alignment)
  const units = useAppStore((s) => s.settings.units)
  const coordFormat = useAppStore((s) => s.settings.coordFormat)
  const vfSettings = useAppStore((s) => s.settings.viewfinder)
  const vfActive = useAppStore((s) => s.viewfinder)
  const hasActivePin = useAppStore((s) => !!(s.inspect || s.destination))
  const allowLowMoon = useAppStore((s) => s.settings.astro.allowLowMoon)
  const horizonState = useAppStore((s) => s.horizon)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const patchAlignment = useAppStore((s) => s.patchAlignment)
  const patchFilters = useAppStore((s) => s.patchAlignmentFilters)

  const [options, setOptions] = useState(false)
  const engine = getEngine()
  const { camera, subject, geometry, manualDirection, los, losLoading, losSource, filters, pickMode, eyeHeight, selectedMatchId } = state

  const targetAz = geometry ? geometry.bearing : manualDirection?.azimuth ?? null
  const targetAlt = geometry ? geometry.elevationAngle : manualDirection?.altitude ?? null

  const timeZone = useMemo(
    () => (camera ? lookupTimeZone(camera.latitude, camera.longitude) : 'UTC'),
    [camera]
  )

  const effectiveEndDate = useMemo(() => {
    if (filters.rangePreset !== 'custom') return addDays(filters.startDate, RANGE_DAYS[filters.rangePreset])
    // Cap custom span at 5 years to keep synchronous search responsive.
    const maxEnd = addDays(filters.startDate, 365 * 5)
    return filters.endDate > maxEnd ? maxEnd : filters.endDate < filters.startDate ? filters.startDate : filters.endDate
  }, [filters.rangePreset, filters.startDate, filters.endDate])

  const searchResult = useMemo(() => {
    if (!camera || targetAz === null || targetAlt === null || filters.bodies === 'core') return null
    return findAlignments({
      latitude: camera.latitude,
      longitude: camera.longitude,
      timeZone,
      targetAzimuth: targetAz,
      targetAltitude: targetAlt,
      startDate: filters.startDate,
      endDate: effectiveEndDate,
      bodies: filters.bodies,
      azimuthTolerance: filters.azimuthTolerance,
      altitudeTolerance: filters.altitudeTolerance,
      minMoonIllumination: filters.minMoonIllumination,
      moonSkyFilter: filters.moonSkyFilter
    })
  }, [
    camera,
    targetAz,
    targetAlt,
    timeZone,
    filters.startDate,
    effectiveEndDate,
    filters.bodies,
    filters.azimuthTolerance,
    filters.altitudeTolerance,
    filters.minMoonIllumination,
    filters.moonSkyFilter
  ])

  // The line of sight ends at the subject. What stands behind it is known only from a horizon traced at the camera.
  const traced = camera && horizonState.open && horizonState.observer ? horizonAtCamera(horizonState.observer, horizonState.horizon, camera, eyeHeight) : null
  const skyline = traced?.sameSpot && traced.sameEye && horizonState.status === 'ready' ? horizonState.horizon : null
  const maxMoonIllumination = filters.coreAnyMoon ? 1 : allowLowMoon ? LOW_MOON_ILLUMINATION : 0

  const coreResult = useMemo(() => {
    if (!camera || targetAz === null || targetAlt === null || filters.bodies !== 'core') return null
    return findCoreAlignments({
      latitude: camera.latitude,
      longitude: camera.longitude,
      timeZone,
      targetAzimuth: targetAz,
      targetAltitude: targetAlt,
      startDate: filters.startDate,
      endDate: effectiveEndDate,
      azimuthTolerance: filters.coreAzimuthTolerance,
      minAbove: filters.coreMinAbove,
      maxAbove: filters.coreMaxAbove,
      maxMoonIllumination,
      horizon: skyline
    })
  }, [
    camera,
    targetAz,
    targetAlt,
    timeZone,
    filters.startDate,
    effectiveEndDate,
    filters.bodies,
    filters.coreAzimuthTolerance,
    filters.coreMinAbove,
    filters.coreMaxAbove,
    maxMoonIllumination,
    skyline
  ])

  const lens = useMemo(() => lensView(vfSettings), [vfSettings])
  const selectedMatch = useMemo(
    () => searchResult?.matches.find((m) => m.id === selectedMatchId) ?? null,
    [searchResult, selectedMatchId]
  )
  const framing = useMemo(() => {
    if (!geometry || !(geometry.slopeDistance > 0)) return null
    const moonDeg = selectedMatch?.body === 'moon' ? selectedMatch.angularDiameterDeg : undefined
    return computeFramingCoverage(geometry.slopeDistance, lens, moonDeg)
  }, [geometry, lens, selectedMatch])

  const tzLabel = useMemo(() => {
    if (!camera) return 'UTC'
    const mid = zonedToUtc(filters.startDate, 720, timeZone)
    return zoneAbbreviation(mid, timeZone) || timeZone
  }, [camera, filters.startDate, timeZone])

  const selectMatch = (match: AlignmentMatch | CoreAlignmentNight, look: boolean) => {
    patchAlignment({ selectedMatchId: match.id })
    engine?.sun.setInstant(match.utc, timeZone)
    if (look) void engine?.lookAlongAlignment()
  }

  const eyeValue = units === 'imperial' ? Number((eyeHeight * FEET_PER_METER).toFixed(1)) : Number(eyeHeight.toFixed(1))
  const setEyeFromUi = (val: number) => {
    if (!Number.isFinite(val) || val < 0) return
    engine?.alignment.setEyeHeight(units === 'imperial' ? val / FEET_PER_METER : val)
  }

  const setRangePreset = (preset: AlignmentRangePreset) => {
    if (preset === 'custom') {
      patchFilters({ rangePreset: 'custom', endDate: effectiveEndDate })
    } else {
      patchFilters({ rangePreset: preset, endDate: addDays(filters.startDate, RANGE_DAYS[preset]) })
    }
  }

  const setStartDate = (startDate: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return
    if (filters.rangePreset === 'custom') {
      patchFilters({ startDate, endDate: filters.endDate < startDate ? startDate : filters.endDate })
    } else {
      patchFilters({ startDate, endDate: addDays(startDate, RANGE_DAYS[filters.rangePreset]) })
    }
  }

  const canLook = !!(camera && (geometry || manualDirection))
  const canFrame = !!(camera || subject)

  const eyeUnit = units === 'imperial' ? 'ft' : 'm'
  const pinButtons = (role: 'camera' | 'subject') => {
    const picking = pickMode === role
    return (
      <div className="align-pin-actions">
        <button
          className={`btn ${picking ? 'active' : ''}`}
          aria-pressed={picking}
          onClick={() => engine?.alignment.setPickMode(picking ? null : role)}
        >
          {picking ? 'Click the map…' : 'Pick on map'}
        </button>
        {hasActivePin && (
          <button className="btn" title="Use the inspected point or search result" onClick={() => engine?.useActivePinForAlignment(role)}>
            Use pin
          </button>
        )}
        {role === 'camera' && (
          <button className="btn" title="Where the view is now" onClick={() => engine?.useCurrentCameraForAlignment()}>
            Use view
          </button>
        )}
      </div>
    )
  }

  return (
    <div {...sheet} className="panel side-panel alignment-panel" role="region" aria-label="Shot alignment">
      <div className="panel-header">
        <h2>Shot alignment</h2>
        <button className="icon-btn small" title="Close (X)" aria-label="Close shot alignment" onClick={() => engine?.alignment.close()}>
          <Icon name="close" size={14} />
        </button>
      </div>

      <div className="panel-body scroll">
        <div className="section">
          <div className="align-pin">
            <div className="align-pin-title">
              <span className="align-dot camera" />
              <h3>Camera</h3>
              {(camera || subject) && (
                <button className="icon-btn small" title="Swap camera and subject" aria-label="Swap camera and subject" onClick={() => engine?.alignment.swapPins()}>
                  <Icon name="swap" size={14} />
                </button>
              )}
            </div>
            <div className="align-pin-meta">
              {camera ? (
                <>
                  {camera.label && <span>{camera.label}</span>}
                  <span className={camera.label ? 'muted' : ''}>
                    {formatLatLon(camera.latitude, camera.longitude, coordFormat)}, {formatElevation(camera.msl, units)}
                  </span>
                </>
              ) : (
                <span className="muted">Where you will stand</span>
              )}
            </div>
            {pinButtons('camera')}
            {camera && (
              <div className="field-inline">
                <label className="muted" htmlFor="align-eye-height">
                  Camera height
                </label>
                <NumberField
                  id="align-eye-height"
                  className="input align-num"
                  value={eyeValue}
                  min={0}
                  max={units === 'imperial' ? 1640 : 500}
                  step={0.1}
                  commitOn="blur"
                  onCommit={setEyeFromUi}
                />
                <span className="muted">{eyeUnit}</span>
              </div>
            )}
          </div>

          <div className="align-pin">
            <div className="align-pin-title">
              <span className="align-dot subject" />
              <h3>Subject</h3>
            </div>
            <div className="align-pin-meta">
              {subject ? (
                <>
                  {subject.label && <span>{subject.label}</span>}
                  <span className={subject.label ? 'muted' : ''}>
                    {formatLatLon(subject.latitude, subject.longitude, coordFormat)}, {formatElevation(subject.msl, units)}
                  </span>
                </>
              ) : manualDirection ? (
                <span>
                  Direction {manualDirection.azimuth.toFixed(1)}° {compassPoint(manualDirection.azimuth)}, {signedDeg(manualDirection.altitude, 1)} high
                </span>
              ) : (
                <span className="muted">The peak, building or landmark to shoot</span>
              )}
            </div>
            {pinButtons('subject')}
          </div>

          {(canFrame || manualDirection) && (
            <div className="align-pin-actions">
              <button className="btn" disabled={!canLook} title="Stand at the camera, facing the subject" onClick={() => void engine?.lookAlongAlignment()}>
                <Icon name="person" size={14} /> Look
              </button>
              <button
                className="btn"
                disabled={!canLook}
                title="Stand at the camera, facing the subject in the viewfinder"
                onClick={() => void engine?.lookAlongAlignment({ enableViewfinder: true })}
              >
                <Icon name="viewfinder" size={14} /> Frame
              </button>
              <button className="btn" disabled={!canFrame} title="Fit both pins on the map" onClick={() => void engine?.frameAlignment()}>
                Show both
              </button>
              <button className="btn ghost" onClick={() => engine?.alignment.clearPins()}>
                Clear
              </button>
            </div>
          )}
        </div>

        {geometry && (
          <div className="section">
            <dl className="facts">
              <dt>Line of sight</dt>
              <dd role="status">
                {losLoading ? (
                  <span className="muted">Checking…</span>
                ) : los?.status === 'clear' ? (
                  <span className="ok" title={`Closest terrain ${formatElevation(los.minClearance, units)} below the line, ${formatDistance(los.minClearanceDistance ?? 0, units)} away${losSource ? ` (${losSource})` : ''}`}>
                    Clear
                  </span>
                ) : los?.status === 'obstructed' && los.obstruction ? (
                  <span className="error" title={losSource ?? undefined}>
                    Blocked by {formatElevation(los.obstruction.intrusion, units)} at {formatDistance(los.obstruction.distance, units)}
                  </span>
                ) : (
                  <span className="muted">Needs terrain or 3D tiles</span>
                )}
              </dd>
              <dt>Bearing</dt>
              <dd title={`From the subject back to the camera: ${geometry.reverseBearing.toFixed(1)}° ${compassPoint(geometry.reverseBearing)}`}>
                {geometry.bearing.toFixed(1)}° {compassPoint(geometry.bearing)}
              </dd>
              <dt>Height in the sky</dt>
              <dd title="Angle above the horizontal, with earth curvature and refraction, as for the sun and moon">
                {signedDeg(geometry.elevationAngle, 2)} ({signedElev(geometry.elevationDiff, units)})
              </dd>
              <dt>Distance</dt>
              <dd title={`Along the line of sight ${formatDistance(geometry.slopeDistance, units)}`}>{formatDistance(geometry.horizontalDistance, units)}</dd>
              <dt>Sun and moon size there</dt>
              <dd title={`Moon ${formatLinearSize(geometry.moonDiscMinM, units)} to ${formatLinearSize(geometry.moonDiscMaxM, units)}, by its distance from the earth`}>
                {formatLinearSize(geometry.sunDiscWidthM, units)} wide
              </dd>
              {framing && (
                <>
                  <dt>Frame at {formatFocal(vfSettings.focalLength)}</dt>
                  <dd title={`The sun or moon fills ${framing.sunHeightPct.toFixed(1)}% of the frame height (${lens.sensor.short})`}>
                    {formatLinearSize(framing.frameWidthM, units)} × {formatLinearSize(framing.frameHeightM, units)}
                  </dd>
                </>
              )}
            </dl>
            {!vfActive && (
              <button className="link-btn" onClick={() => void engine?.lookAlongAlignment({ enableViewfinder: true })}>
                Frame it in the viewfinder
              </button>
            )}
          </div>
        )}

        <StandSection skyLabels={SKY_BAND_LABEL} />

        <div className="section">
          <div className="align-find">
            <h3>Dates</h3>
            {searchResult && (
              <span className="muted">
                {searchResult.matches.length}
                {searchResult.truncated ? '+' : ''} found{camera ? `, times in ${tzLabel}` : ''}
              </span>
            )}
            {coreResult && (
              <span className="muted">
                {coreResult.nights.length}
                {coreResult.truncated ? '+' : ''} {coreResult.nights.length === 1 ? 'night' : 'nights'}, times in {tzLabel}
              </span>
            )}
          </div>

          <div className="align-filters">
            <div className="segmented" role="group" aria-label="Sun, moon or Milky Way">
              {BODY_OPTIONS.map((b) => (
                <button key={b.id} title={b.title} className={filters.bodies === b.id ? 'active' : ''} aria-pressed={filters.bodies === b.id} onClick={() => patchFilters({ bodies: b.id })}>
                  {b.label}
                </button>
              ))}
            </div>
            <select className="input grow" aria-label="Date range" value={filters.rangePreset} onChange={(e) => setRangePreset(e.target.value as AlignmentRangePreset)}>
              <option value="30d">30 days</option>
              <option value="90d">90 days</option>
              <option value="1y">1 year</option>
              <option value="2y">2 years</option>
              <option value="custom">Custom…</option>
            </select>
            <button className={`icon-btn ${options ? 'active' : ''}`} title="More filters" aria-label="More filters" aria-expanded={options} onClick={() => setOptions(!options)}>
              <Icon name="options" size={16} />
            </button>
          </div>

          {(options || filters.rangePreset === 'custom') && (
            <div className="align-options">
              <label htmlFor="align-start-date">From</label>
              <input id="align-start-date" className="input" type="date" value={filters.startDate} onChange={(e) => setStartDate(e.target.value)} />
              {filters.rangePreset === 'custom' && (
                <>
                  <label htmlFor="align-end-date">To</label>
                  <input
                    id="align-end-date"
                    className="input"
                    type="date"
                    value={effectiveEndDate}
                    min={filters.startDate}
                    max={addDays(filters.startDate, 365 * 5)}
                    onChange={(e) => /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && patchFilters({ endDate: e.target.value })}
                  />
                </>
              )}
              {options && filters.bodies === 'core' && (
                <>
                  <span title="How far above the subject the core may stand">Above subject</span>
                  <span className="field-inline">
                    <NumberField
                      className="input align-num"
                      label="Lowest height of the core above the subject in degrees"
                      min={0}
                      max={89}
                      step={1}
                      value={filters.coreMinAbove}
                      commitOn="blur"
                      onCommit={(v) => patchFilters({ coreMinAbove: v, coreMaxAbove: Math.max(filters.coreMaxAbove, v + 1) })}
                    />
                    <span className="muted">° to</span>
                    <NumberField
                      className="input align-num"
                      label="Greatest height of the core above the subject in degrees"
                      min={1}
                      max={90}
                      step={1}
                      value={filters.coreMaxAbove}
                      commitOn="blur"
                      onCommit={(v) => patchFilters({ coreMaxAbove: v, coreMinAbove: Math.min(filters.coreMinAbove, v - 1) })}
                    />
                    <span className="muted">°</span>
                  </span>
                  <span title="How far the core may be to the left or right of the subject">Within</span>
                  <span className="field-inline">
                    <NumberField
                      className="input align-num"
                      label="Sideways tolerance in degrees"
                      min={1}
                      max={30}
                      step={1}
                      value={filters.coreAzimuthTolerance}
                      commitOn="blur"
                      onCommit={(v) => patchFilters({ coreAzimuthTolerance: v })}
                    />
                    <span className="muted">° sideways</span>
                  </span>
                  <label htmlFor="align-core-moon">Moon</label>
                  <select
                    id="align-core-moon"
                    className="input"
                    title={`Down is below the horizon, thin is ${LOW_MOON_ILLUMINATION * 100}% lit or less (the Milky Way tab’s “Allow thin moon”)`}
                    value={filters.coreAnyMoon ? 'any' : allowLowMoon ? 'thin' : 'down'}
                    onChange={(e) => {
                      const moon = e.target.value
                      patchFilters({ coreAnyMoon: moon === 'any' })
                      if (moon !== 'any') patchSettings((d) => void (d.astro.allowLowMoon = moon === 'thin'))
                    }}
                  >
                    <option value="down">Down</option>
                    <option value="thin">Down or thin</option>
                    <option value="any">Any</option>
                  </select>
                </>
              )}
              {options && filters.bodies !== 'core' && (
                <>
                  <span title="How far the sun or moon may be from the exact direction: sideways, and up or down">Within</span>
                  <span className="field-inline">
                    <NumberField
                      className="input align-num"
                      label="Sideways tolerance in degrees"
                      min={0.1}
                      max={15}
                      step={0.1}
                      value={filters.azimuthTolerance}
                      commitOn="blur"
                      onCommit={(v) => patchFilters({ azimuthTolerance: v })}
                    />
                    <span className="muted">° sideways,</span>
                    <NumberField
                      className="input align-num"
                      label="Height tolerance in degrees"
                      min={0.1}
                      max={15}
                      step={0.1}
                      value={filters.altitudeTolerance}
                      commitOn="blur"
                      onCommit={(v) => patchFilters({ altitudeTolerance: v })}
                    />
                    <span className="muted">° up</span>
                  </span>
                  {filters.bodies !== 'sun' && (
                    <>
                      <label htmlFor="align-moon-illum">Moon lit</label>
                      <select
                        id="align-moon-illum"
                        className="input"
                        value={filters.minMoonIllumination}
                        onChange={(e) => patchFilters({ minMoonIllumination: Number(e.target.value) })}
                      >
                        {ILLUM_PRESETS.map((p) => (
                          <option key={p} value={p}>
                            {p === 0 ? 'Any amount' : `At least ${p}%`}
                          </option>
                        ))}
                      </select>
                      <label htmlFor="align-moon-sky">Moon during</label>
                      <select
                        id="align-moon-sky"
                        className="input"
                        value={filters.moonSkyFilter}
                        onChange={(e) => patchFilters({ moonSkyFilter: e.target.value as MoonSkyFilter })}
                      >
                        {SKY_FILTER_OPTIONS.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {coreResult && coreResult.unreachable !== 'path' && (
            <div className="muted align-empty">
              Core {filters.coreMinAbove}–{filters.coreMaxAbove}° above the subject at astronomical night, {filters.coreAnyMoon ? 'with any moon' : allowLowMoon ? 'with the moon down or thin' : 'with the moon down'}.{' '}
              {skyline ? (
                'Terrain behind the subject is taken into account, buildings and trees are not.'
              ) : traced?.sameSpot && horizonState.status === 'loading' ? (
                'Checking the terrain behind the subject…'
              ) : traced?.sameSpot && horizonState.status === 'ready' ? (
                'Terrain behind the subject isn’t checked: the open horizon is for another camera height.'
              ) : (
                <>
                  Terrain behind the subject isn’t checked.{' '}
                  <button
                    className="link-btn"
                    title="Trace the horizon from the camera, to leave out times when the core is behind terrain"
                    onClick={() => void engine?.openHorizonAtAlignment()}
                  >
                    Check it
                  </button>
                </>
              )}
            </div>
          )}

          {/* Results list */}
          {coreResult ? (
            coreResult.nights.length === 0 ? (
              <div className="muted align-empty" role="status">
                {coreEmptyReason(coreResult, filters.coreMinAbove, filters.coreMaxAbove, effectiveEndDate >= addDays(filters.startDate, 365))}{' '}
                {!coreResult.unreachable && coreResult.darkNights > 0 && (
                  <button className="link-btn" onClick={() => patchFilters({ coreAnyMoon: true })}>
                    Show them
                  </button>
                )}
              </div>
            ) : (
              <div className="align-results" role="list" aria-label="Milky Way nights">
                {coreResult.nights.map((n) => {
                  const lit = Math.round(n.moon.illumination * 100)
                  const usable = n.windows.reduce((ms, w) => ms + w.end - w.start, 0)
                  const side = missLabel(n.deltaAz, 'right', 'left')
                  return (
                    <ResultRow
                      key={n.id}
                      active={n.id === selectedMatchId}
                      title={`Set the time to the best moment, ${formatLongDate(n.bestDate)} ${formatClock(n.bestMinutes, true)} (${tzLabel})`}
                      lookLabel={`Look at the shot on ${n.bestDate} ${formatClock(n.bestMinutes)}`}
                      icon={<span className="body-key milky-way" />}
                      date={formatNight(n.date)}
                      time={formatClock(n.bestMinutes)}
                      onSelect={(look) => selectMatch(n, look)}
                    >
                      <span title={`Usable for ${formatDuration(usable)}. At the best moment, the core is ${n.above.toFixed(1)}° above the subject${side ? `, ${side}` : ''}`}>
                        {n.windows.map((w) => `${formatClock(localMinutesOf(w.start, timeZone))}–${formatClock(localMinutesOf(w.end, timeZone))}`).join(', ')}, {n.above.toFixed(0)}° above
                      </span>
                      <span title={`${n.moon.phaseName}, ${lit}% lit, at the best moment`}>{n.moonUp ? `Moon up, ${lit}% lit` : 'Moon down'}</span>
                    </ResultRow>
                  )
                })}
              </div>
            )
          ) : !searchResult ? (
            <div className="muted align-empty">
              Set a camera and a subject to see {filters.bodies === 'core' ? 'when the Milky Way stands above it.' : 'when the sun and moon line up with them.'}
            </div>
          ) : searchResult.matches.length === 0 ? (
            <div className="muted align-empty">
              {filters.bodies === 'sun' && searchResult.unreachable.sun ? (
                'The sun never passes behind this subject at this latitude.'
              ) : filters.bodies === 'moon' && searchResult.unreachable.moon ? (
                'The moon never passes behind this subject at this latitude.'
              ) : filters.bodies === 'both' && searchResult.unreachable.sun && searchResult.unreachable.moon ? (
                'Neither the sun nor the moon passes behind this subject at this latitude.'
              ) : (
                'No dates in this range. Try a longer one, or loosen the filters.'
              )}
            </div>
          ) : (
            <div className="align-results" role="list" aria-label="Alignment dates">
              {searchResult.matches.map((m) => (
                <ResultRow
                  key={m.id}
                  active={m.id === selectedMatchId}
                  title={`Set the time to ${formatLongDate(m.date)} ${formatClock(m.minutes, true)} (${tzLabel})`}
                  lookLabel={`Look at the shot on ${m.date} ${formatClock(m.minutes)}`}
                  icon={
                    m.body === 'sun' ? (
                      <span className="align-sun-dot" />
                    ) : (
                      <MoonDisc
                        illumination={m.moonIllumination ?? 0.5}
                        brightLimb={m.moonBrightLimb ?? 90}
                        size={16}
                        label={`${m.moonPhaseName ?? 'Moon'}, ${Math.round((m.moonIllumination ?? 0) * 100)}%`}
                      />
                    )
                  }
                  date={formatLongDate(m.date)}
                  time={formatClock(m.minutes)}
                  onSelect={(look) => selectMatch(m, look)}
                >
                  <span title="From the exact line: sideways, and up or down">{missLabels(m)}</span>
                  {m.body === 'moon' && m.moonIllumination !== undefined && (
                    <span>
                      {Math.round(m.moonIllumination * 100)}% lit, {SKY_BAND_LABEL[m.skyBand]}
                    </span>
                  )}
                </ResultRow>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
