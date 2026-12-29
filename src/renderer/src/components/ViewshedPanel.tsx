import { useState } from 'react'
import { formatLatLon } from '@shared/coords'
import { VIEWSHED_OFFSET_RANGE } from '@shared/settings'
import type { Units, ViewshedSettings } from '@shared/types'
import { getEngine } from '../engine/instance'
import { compassPoint, FEET_PER_METER, formatDistance, formatElevation } from '../lib/units'
import {
  formatArea,
  VIEWSHED_RADII,
  viewshedRingInterval
} from '../lib/viewshed'
import { useAppStore, appState } from '../store/appStore'
import { Icon } from './Icon'
import { useSheet } from '../hooks/useSheets'

function formatRadiusLabel(meters: number, units: Units): string {
  if (units === 'imperial') return `${Math.round(meters / 1609.344)} mi`
  return `${Math.round(meters / 1000)} km`
}

/** Numeric offset input in current display units (meters or feet), committing back to meters. */
function OffsetField({
  meters,
  units,
  label,
  onCommit
}: {
  meters: number
  units: Units
  label: string
  onCommit: (meters: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const factor = units === 'imperial' ? FEET_PER_METER : 1
  const display = Math.round(meters * factor * 10) / 10
  const maxDisplay = Math.round(VIEWSHED_OFFSET_RANGE.max * factor)
  const commit = (text: string) => {
    const v = Number(text.replace(',', '.'))
    if (text.trim() === '' || !Number.isFinite(v)) return
    const m = v / factor
    if (m >= VIEWSHED_OFFSET_RANGE.min && m <= VIEWSHED_OFFSET_RANGE.max) onCommit(Math.round(m * 10) / 10)
  }
  return (
    <input
      className="input vs-num"
      type="number"
      inputMode="decimal"
      min={0}
      max={maxDisplay}
      step={units === 'imperial' ? 1 : 0.5}
      aria-label={label}
      value={draft ?? String(display)}
      onFocus={(e) => setDraft(e.target.value)}
      onChange={(e) => {
        setDraft(e.target.value)
        commit(e.target.value)
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(null)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}

/** The visible area (viewshed) around a target: its size, radius and display options. */
export function ViewshedPanel() {
  const sheet = useSheet('viewshed')
  const state = useAppStore((s) => s.viewshed)
  const settings = useAppStore((s) => s.settings.viewshed)
  const units = useAppStore((s) => s.settings.units)
  const coordFormat = useAppStore((s) => s.settings.coordFormat)
  const hasIon = useAppStore((s) => !!s.keys.cesiumIonToken)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const [options, setOptions] = useState(false)

  if (!state.open) return null

  const patch = (fn: (v: ViewshedSettings) => void) => patchSettings((d) => fn(d.viewshed))
  const engine = getEngine()
  const unitTag = units === 'imperial' ? 'ft' : 'm'
  const ringSpacing = viewshedRingInterval(settings.radius, units)
  const pct = state.stats ? `${(state.stats.visibleFraction * 100).toFixed(0)}%` : null
  const area = state.stats ? formatArea(state.stats.visibleAreaM2, units) : null
  const targetArea = state.target?.area ?? null

  return (
    <div {...sheet} className="panel tool-panel" role="region" aria-label="Visible area">
      <div className="tool-head">
        <h2>Visible area</h2>
        <span className="tool-sub">
          {state.status === 'loading' ? (
            <span role="status">
              Tracing terrain {state.loaded}/{state.levels}…
            </span>
          ) : state.stats && state.status !== 'error' ? (
            <span title={`Share of the terrain within ${formatDistance(settings.radius, units)} that can see ${targetArea ? 'any part of the target area' : 'the target'}`}>
              {area} can see it ({pct})
            </span>
          ) : null}
          {state.target && (
            <span className="muted" title={`${targetArea ? 'The middle of the target area' : 'The target'}, ${formatLatLon(state.target.latitude, state.target.longitude, coordFormat)}`}>
              {targetArea
                ? `Area ${Math.round(targetArea.lowMsl * (units === 'imperial' ? FEET_PER_METER : 1)).toLocaleString('en-US')}–${formatElevation(targetArea.highMsl, units)}`
                : `Target at ${formatElevation(state.target.groundMsl, units)}`}
            </span>
          )}
        </span>
        <button
          className={`btn ${state.picking === 'point' ? 'active' : ''}`}
          aria-pressed={state.picking === 'point'}
          title="Click a peak or landmark on the map as the target"
          onClick={() => engine?.pickViewshedTarget(state.picking === 'point' ? null : 'point')}
        >
          <Icon name="pin" size={14} />
          Pick point
        </button>
        <button
          className={`btn ${state.picking === 'area' ? 'active' : ''}`}
          aria-pressed={state.picking === 'area'}
          title="Outline an area on the map, such as a mountain face, as the target"
          onClick={() => engine?.pickViewshedTarget(state.picking === 'area' ? null : 'area')}
        >
          <Icon name="area" size={14} />
          Draw area
        </button>
        {targetArea && (
          <button className="btn" title="When direct sun reaches this area through the year, and at what angle" onClick={() => void engine?.faceLightFromViewshed()}>
            Light on it
          </button>
        )}
        {state.target && (
          <button className="btn" title="Fly to the target" onClick={() => void engine?.flyToViewshedTarget()}>
            Go to it
          </button>
        )}
        <button className={`icon-btn ${options ? 'active' : ''}`} title="Options" aria-label="Options" aria-expanded={options} onClick={() => setOptions(!options)}>
          <Icon name="options" size={16} />
        </button>
        <button className="icon-btn" title="Close" aria-label="Close visible area" onClick={() => engine?.viewshed.clear()}>
          <Icon name="close" size={15} />
        </button>
      </div>

      {state.status === 'error' && state.error && (
        <div className="notice row">
          <span className="grow">{state.error}</span>
          {!hasIon && (
            <button className="btn" onClick={() => appState().set({ settingsOpen: true })}>
              Settings
            </button>
          )}
        </div>
      )}

      {state.status !== 'error' && (
        <div className="tool-row">
          <span className="field-inline">
            <span className="muted">Within</span>
            <span className="segmented" role="group" aria-label="Radius">
              {VIEWSHED_RADII.map((r) => (
                <button key={r} className={settings.radius === r ? 'active' : ''} aria-pressed={settings.radius === r} onClick={() => patch((v) => void (v.radius = r))}>
                  {formatRadiusLabel(r, units)}
                </button>
              ))}
            </span>
          </span>
          <span className="spacer" />
          {targetArea ? (
            <span className="vs-legend" title="Terrain that can see the target area, tinted by how much of it is in view">
              Sees a little
              <span className="vs-legend-bar share" />
              all of it
            </span>
          ) : settings.colorMode === 'distance' ? (
            <span className="vs-legend" title="Terrain that can see the target, tinted by its distance from it">
              0
              <span className="vs-legend-bar" />
              {formatRadiusLabel(settings.radius, units)} away
            </span>
          ) : (
            <span className="vs-legend">
              <span className="vs-swatch" />
              Can see the target
            </span>
          )}
        </div>
      )}

      {options && state.status !== 'error' && (
        <div className="tool-options">
          <div className="field-inline" title="Height of the target above the ground: 0 for a peak, more for a tower or a drone">
            <span className="muted">Target height</span>
            <OffsetField meters={settings.targetOffset} units={units} label="Target height above ground" onCommit={(m) => patch((v) => void (v.targetOffset = m))} />
            <span className="muted">{unitTag}</span>
          </div>
          <div className="field-inline" title="Eye height of someone standing on the terrain around it">
            <span className="muted">Viewer height</span>
            <OffsetField meters={settings.viewerOffset} units={units} label="Viewer height above ground" onCommit={(m) => patch((v) => void (v.viewerOffset = m))} />
            <span className="muted">{unitTag}</span>
          </div>
          <label className="field-inline">
            <span className="muted">Opacity</span>
            <input
              type="range"
              min={0.05}
              max={0.95}
              step={0.05}
              value={settings.opacity}
              aria-label="Opacity"
              title={`${Math.round(settings.opacity * 100)}%`}
              onChange={(e) => patch((v) => void (v.opacity = Number(e.target.value)))}
              style={{ width: 96 }}
            />
          </label>
          {!targetArea && (
            <label className="switch">
              <input type="checkbox" checked={settings.colorMode === 'distance'} onChange={(e) => patch((v) => void (v.colorMode = e.target.checked ? 'distance' : 'solid'))} />
              Color by distance
            </label>
          )}
          <label className="switch" title={`Rings every ${formatDistance(ringSpacing, units)}`}>
            <input type="checkbox" checked={settings.showRings} onChange={(e) => patch((v) => void (v.showRings = e.target.checked))} />
            Distance rings
          </label>
        </div>
      )}
    </div>
  )
}

/** Line-of-sight readout shown inside InspectCard when a viewshed is active. */
export function ViewshedReadout() {
  const check = useAppStore((s) => s.inspectViewshed)
  const units = useAppStore((s) => s.settings.units)
  if (!check) return null
  const engine = getEngine()
  const pitchSign = check.pitchToTarget > 0 ? '+' : check.pitchToTarget < 0 ? '−' : ''
  const pitchText = `${pitchSign}${Math.abs(check.pitchToTarget).toFixed(1)}°`
  const isArea = check.share !== null
  const clearanceText = check.outsideRadius
    ? 'Outside the radius'
    : check.visible
      ? isArea
        ? null
        : Number.isFinite(check.clearanceM) && check.clearanceM > 0.5
        ? `Clears terrain by ${formatElevation(check.clearanceM, units)}`
        : 'Unobstructed line of sight'
      : `Blocked by ~${formatElevation(Math.max(1, -check.clearanceM), units)}`

  return (
    <div className="viewshed-readout">
      <div className="row" style={{ minHeight: 0, gap: 6 }}>
        <span className={`vs-dot ${check.visible ? 'visible' : 'hidden'}`} />
        <span style={{ fontWeight: 600 }}>
          {check.outsideRadius
            ? 'Too far from the target'
            : !check.visible
              ? `Can’t see the target${isArea ? ' area' : ''}`
              : check.share === null
                ? 'Can see the target'
                : check.share === 1
                  ? 'Can see all of the area'
                  : `Can see ${Math.round(check.share * 100)}% of the area`}
        </span>
        <span className="muted" style={{ marginLeft: 'auto' }}>
          {formatDistance(check.distance, units)}
        </span>
      </div>
      <div className="muted" style={{ marginTop: 2 }}>
        {Math.round(check.bearingToTarget)}° {compassPoint(check.bearingToTarget)} · {pitchText}
      </div>
      {clearanceText && <div className="muted">{clearanceText}</div>}
      <div className="row" style={{ marginTop: 6, minHeight: 0, gap: 6, flexWrap: 'wrap' }}>
        <button
          className="btn"
          title="Stand here at eye level looking at the target"
          onClick={() => void engine?.lookAtViewshedTarget(false)}
        >
          <Icon name="person" size={13} /> Look at target
        </button>
        <button
          className="btn"
          title="Stand here at eye level with the viewfinder aimed at the target"
          onClick={() => void engine?.lookAtViewshedTarget(true)}
        >
          <Icon name="viewfinder" size={13} /> Frame
        </button>
        <button
          className="btn"
          title="Open Shot alignment with this spot as Camera and the viewshed target as Subject"
          onClick={() => void engine?.alignFromViewshed()}
        >
          <Icon name="alignment" size={13} /> Plan alignment
        </button>
      </div>
    </div>
  )
}
