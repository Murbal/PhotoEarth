import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { getEngine } from '../engine/instance'
import { formatLatLon } from '@shared/coords'
import { placeInspectCard, type InspectCardBounds } from '../lib/inspectCard'
import { isTouchOnly, shortcutLabel } from '../lib/platform'
import { formatClock, formatDuration, formatShortDate, utcToZoned } from '../lib/time'
import { formatDistance, formatElevation, formatPointForClipboard } from '../lib/units'
import { appState, useAppStore, type SpotSunInfo, type ViewshedPicking } from '../store/appStore'
import { Icon } from './Icon'
import { SkyReadout, skySummary } from './LightPollution'
import { HomeRangeReadout } from './HomeRangePanel'
import { ViewshedReadout } from './ViewshedPanel'
import { WeatherLayerChip } from './WeatherLayer'

export function StatusChips() {
  const exaggeration = useAppStore((s) => s.settings.verticalExaggeration)
  const lighting = useAppStore((s) => s.settings.lighting)
  const eyeLevel = useAppStore((s) => s.eyeLevel)
  const flyMode = useAppStore((s) => s.flyMode)
  const trees = useAppStore((s) => s.trees)
  const treesAhead = useAppStore((s) => s.treesAhead)
  const units = useAppStore((s) => s.settings.units)
  const profileDrawing = useAppStore((s) => s.profile.active)
  const profilePoints = useAppStore((s) => s.profile.points.length)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const horizonOpen = useAppStore((s) => s.horizon.open)
  const alignPick = useAppStore((s) => (s.alignment.open ? s.alignment.pickMode : null))
  const viewshedPicking = useAppStore((s) => s.viewshed.picking)
  const pickingHome = useAppStore((s) => s.homeRange.picking)
  const pickingFace = useAppStore((s) => s.faceLight.picking)
  const faceCorners = useAppStore((s) => s.faceLight.corners)
  const viewshedCorners = useAppStore((s) => s.viewshed.corners)
  return (
    <div className="chip-row">
      {exaggeration !== 1 && (
        <span className="panel chip warn" title="Heights are exaggerated: don’t judge real scenery from this view">
          <Icon name="warning" size={14} /> Vertical exaggeration {exaggeration.toFixed(1)}×
          <button className="link-btn" onClick={() => patchSettings((d) => void (d.verticalExaggeration = 1))}>
            Reset
          </button>
        </span>
      )}
      {lighting === 'flat' && (
        <span className="panel chip">
          Flat lighting
          <button className="link-btn" onClick={() => patchSettings((d) => void (d.lighting = 'sun'))}>
            Sun lighting
          </button>
        </span>
      )}
      <WeatherLayerChip />
      {eyeLevel && !flyMode && (
        <span className="panel chip">
          Eye level: drag to look around, {isTouchOnly ? 'pinch to leave' : 'WASD to walk'}
          <button className="link-btn" title="Exit eye level (G)" onClick={() => void getEngine()?.toggleEyeLevel()}>
            Leave
          </button>
        </span>
      )}
      {eyeLevel && !treesAhead && trees === 'loading' && (
        <span className="panel chip" role="status">
          Loading trees…
        </span>
      )}
      {eyeLevel && !treesAhead && trees === 'unavailable' && (
        <span className="panel chip warn" title="Trying again every half minute">
          <Icon name="warning" size={14} /> Tree heights couldn’t be loaded: trees may be missing from this view
        </span>
      )}
      {eyeLevel && treesAhead && (
        <span className="panel chip warn" title="From tree height maps, which are estimates: check on site">
          <Icon name="warning" size={14} />
          {treesAhead.distance === 0
            ? `Among trees about ${formatDistance(treesAhead.height, units)} tall`
            : `Trees about ${formatDistance(treesAhead.height, units)} tall may block this view, ${formatDistance(treesAhead.distance, units)} ahead`}
        </span>
      )}
      {flyMode && <span className="panel chip">Fly mode: WASD to move · Q/E down/up · mouse to look · Esc to leave</span>}
      {profileDrawing && (
        <span className="panel chip" role="status">
          <Icon name="profile" size={14} />
          {isTouchOnly
            ? profilePoints === 0
              ? 'Elevation profile: tap the map to set the start point'
              : profilePoints === 1
                ? 'Start point set: tap a second point'
                : 'Tap to add points · double-tap to finish'
            : profilePoints === 0
              ? 'Elevation profile: click the map to set the start point'
              : profilePoints === 1
                ? 'Start point set: click a second point'
                : 'Click to add points · Enter or double-click to finish'}
          {profilePoints > 0 && (
            <>
              <button className="link-btn" title="Remove the last point (Backspace)" onClick={() => getEngine()?.profile.undo()}>
                Undo
              </button>
              <button className="link-btn" disabled={profilePoints < 2} title="Finish drawing the path (Enter)" onClick={() => getEngine()?.profile.finish()}>
                Done
              </button>
            </>
          )}
          <button
            className="icon-btn small"
            aria-label="Cancel"
            title="Cancel (Esc)"
            onClick={() => getEngine()?.profile.clear()}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      {alignPick && !profileDrawing && (
        <span className="panel chip" role="status">
          <Icon name="alignment" size={14} /> Shot alignment: {isTouchOnly ? 'tap' : 'click'} the map to place the {alignPick}
          <button
            className="icon-btn small"
            aria-label="Cancel"
            title="Cancel (Esc)"
            onClick={() => getEngine()?.alignment.setPickMode(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      {pickingHome && (
        <span className="panel chip" role="status">
          <Icon name="home" size={14} /> Home Range: {isTouchOnly ? 'tap' : 'click'} the map to set your home
          <button className="icon-btn small" aria-label="Cancel" title="Cancel (Esc)" onClick={() => getEngine()?.homeRange.setPicking(false)}>
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      {horizonOpen && !profileDrawing && !alignPick && !viewshedPicking && !pickingHome && !pickingFace && (
        <span className="panel chip" role="status">
          {isTouchOnly ? 'Horizon: tap the map to move the observer' : 'Horizon: click the map to move the observer'}
        </span>
      )}
      {viewshedPicking && !profileDrawing && !alignPick && (
        <span className="panel chip" role="status">
          <Icon name="viewshed" size={14} /> Visible area: {viewshedHint(viewshedPicking, viewshedCorners)}
          {viewshedPicking === 'area' && viewshedCorners > 0 && (
            <>
              <button className="link-btn" title="Remove the last corner (Backspace)" onClick={() => getEngine()?.viewshed.undoCorner()}>
                Undo
              </button>
              <button className="link-btn" disabled={viewshedCorners < 3} title="Use this area (Enter)" onClick={() => void getEngine()?.finishViewshedArea()}>
                Done
              </button>
            </>
          )}
          <button
            className="icon-btn small"
            aria-label="Cancel"
            title="Cancel (Esc)"
            onClick={() => getEngine()?.pickViewshedTarget(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      {pickingFace && !profileDrawing && (
        <span className="panel chip" role="status">
          <Icon name="faceLight" size={14} /> Face light: {viewshedHint('area', faceCorners)}
          {faceCorners > 0 && (
            <>
              <button className="link-btn" title="Remove the last corner (Backspace)" onClick={() => getEngine()?.faceLight.undoCorner()}>
                Undo
              </button>
              <button className="link-btn" disabled={faceCorners < 3} title="Use this face (Enter)" onClick={() => void getEngine()?.faceLight.finishArea()}>
                Done
              </button>
            </>
          )}
          <button className="icon-btn small" aria-label="Cancel" title="Cancel (Esc)" onClick={() => getEngine()?.faceLight.setPicking(false)}>
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      <DestinationChip />
    </div>
  )
}

function viewshedHint(picking: ViewshedPicking, corners: number): string {
  const click = isTouchOnly ? 'tap' : 'click'
  if (picking === 'point') return `${click} a peak or landmark${isTouchOnly ? '' : ' · Esc cancels'}`
  if (corners === 0) return `${click} the corners of a mountain face or other area${isTouchOnly ? '' : ' · Esc cancels'}`
  if (corners < 3) return `${click} the next corner`
  return `${click} more corners, or ${isTouchOnly ? 'double-tap' : 'double-click'} to finish`
}

/** Names where the last search landed, matching the pin on the map. */
function DestinationChip() {
  const destination = useAppStore((s) => s.destination)
  const format = useAppStore((s) => s.settings.coordFormat)
  if (!destination) return null
  const coords = formatLatLon(destination.latitude, destination.longitude, format)
  const showCoords = coords !== destination.name
  return (
    <span className="panel chip destination" role="status" aria-label={`Search result: ${destination.name}${destination.detail ? `, ${destination.detail}` : ''}`}>
      <button
        type="button"
        className="chip-body"
        title="Click to re-center"
        onClick={() => void getEngine()?.flyToDestination()}
      >
        <Icon name="pin" size={14} style={{ color: '#ff5d5d', flex: 'none' }} />
        <span className="name">{destination.name}</span>
        {destination.detail && <span className="detail">{destination.detail}</span>}
        {showCoords && <span className="faint">{coords}</span>}
      </button>
      <button className="icon-btn small" aria-label="Remove search pin" title="Remove search pin (Esc)" onClick={() => getEngine()?.searchMarker.clear()}>
        <Icon name="close" size={12} />
      </button>
    </span>
  )
}

export function FpsIndicator() {
  const show = useAppStore((s) => s.settings.quality.showFps)
  const fps = useAppStore((s) => s.fps)
  // The count changes with almost every frame while tiles load: only follow it when it shows.
  const pending = useAppStore((s) => (s.settings.quality.showFps ? s.pendingTiles : 0))
  if (!show) return null
  return (
    <div className="panel fps" title="Frames per second (0 = idle: rendering only on change) and tiles loading">
      {fps ? `${fps} fps` : 'idle'} · {pending} tiles
    </div>
  )
}

export function LoadingBar() {
  const loading = useAppStore((s) => s.pendingTiles > 0)
  return loading ? <div className="loading-bar" aria-label="Loading tiles" /> : null
}

export function Crosshair() {
  const flyMode = useAppStore((s) => s.flyMode)
  const timeDetails = useAppStore((s) => s.panels.time && s.timeTab !== null)
  const top = useAppStore((s) => `calc(50% - ${s.viewCut / 2}px)`)
  if (flyMode) return <div className="crosshair" style={{ top }} />
  // The point the times in the open tab are for (the view center).
  return timeDetails ? <div className="sun-target" style={{ top }} aria-hidden="true" /> : null
}

export function Toast() {
  const toast = useAppStore((s) => s.toast)
  return toast ? (
    <div className="panel toast" role="status" aria-live="polite">
      {toast.message}
    </div>
  ) : null
}

function inspectBounds(): InspectCardBounds {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const status = document.querySelector<HTMLElement>('.statusbar')
  const statusH = status ? status.getBoundingClientRect().height : 28
  return { left: 92, right: vw - 72, top: 12, bottom: vh - statusH - 12 }
}

/** The clicked point: where it is, when the sun reaches it, and what to do from there. */
export function InspectCard() {
  const inspect = useAppStore((s) => s.inspect)
  const units = useAppStore((s) => s.settings.units)
  const format = useAppStore((s) => s.settings.coordFormat)
  const sky = useAppStore((s) => s.sky?.estimate ?? null)
  const cardRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 272, height: 220 })
  const [bounds, setBounds] = useState<InspectCardBounds>(inspectBounds)
  const visible = !!(inspect && inspect.screen)

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!visible || !el) return
    const measure = () => {
      const nextW = el.offsetWidth || 272
      const nextH = el.offsetHeight || 220
      setSize((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }))
      setBounds(inspectBounds())
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [visible])

  if (!inspect || !inspect.screen) return null
  const placement = placeInspectCard(inspect.screen, size, bounds)
  const copy = () => {
    const text = formatPointForClipboard(inspect.latitude, inspect.longitude, sky ? [skySummary(sky)] : [])
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(
        () => appState().showToast('Copied to clipboard'),
        () => appState().showToast('Could not copy to clipboard')
      )
  }
  const align = () => {
    const role = appState().alignment.camera && !appState().alignment.subject ? 'subject' : 'camera'
    getEngine()?.useActivePinForAlignment(role)
  }
  const style = {
    left: placement.left,
    top: placement.top,
    '--arrow-x': `${placement.arrowX}px`
  } as CSSProperties
  return (
    <div ref={cardRef} className="panel inspect-card" data-below={placement.below ? '' : undefined} style={style}>
      <div className="inspect-head">
        <span className="coords">{formatLatLon(inspect.latitude, inspect.longitude, format)}</span>
        <button className="icon-btn small" title={sky ? 'Copy coordinates and sky brightness' : 'Copy coordinates'} aria-label="Copy" onClick={copy}>
          <Icon name="copy" size={14} />
        </button>
        <button className="icon-btn small" title="Remove marker (Esc)" aria-label="Remove marker" onClick={() => getEngine()?.inspector.clear()}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="inspect-elevation">
        <span className="muted">Elevation</span> {formatElevation(inspect.elevation, units)}
        {inspect.loading && <span className="faint"> …</span>}
      </div>
      <ViewshedReadout />
      <HomeRangeReadout />
      <SpotSunTimes />
      <SkyReadout />
      <div className="inspect-actions" role="group" aria-label="From this point">
        <button title="See the view from here at eye level (G)" onClick={() => void getEngine()?.toggleEyeLevel()}>
          <Icon name="person" size={16} />
          Stand here
        </button>
        <button title="The skyline from here, with the sun and moon (H)" onClick={() => void getEngine()?.openHorizon()}>
          <Icon name="panorama" size={16} />
          Horizon
        </button>
        <button title={`Everywhere this point can be seen from (${shortcutLabel('Shift+V')})`} onClick={() => void getEngine()?.openViewshed()}>
          <Icon name="viewshed" size={16} />
          Visible area
        </button>
        <button title="Use this point as the camera or subject in Shot alignment" onClick={align}>
          <Icon name="alignment" size={16} />
          Align
        </button>
      </div>
    </div>
  )
}

const SPOT_SUN_NOTES: Partial<Record<SpotSunInfo['status'], string>> = {
  'no-terrain': 'Add a Cesium ion token for sun times that account for the terrain.',
  unavailable: 'Terrain heights could not be loaded here.'
}

/** When the sun reaches the inspected point past the terrain, next to the flat-horizon times. */
function SpotSunTimes() {
  const spot = useAppStore((s) => s.spotSun)
  if (!spot) return null
  const clock = (utc: number | null): string => {
    if (utc === null) return '—'
    const z = utcToZoned(utc, spot.timeZone)
    return z.date === spot.date ? formatClock(z.minutes) : '—'
  }
  const ready = spot.status === 'ready'
  const noSun = ready && spot.spans.length === 0
  const allDay = ready && spot.spans.length === 1 && spot.firstLight === null && spot.lastLight === null
  const terrain = (utc: number | null, label: string) => {
    if (spot.status === 'loading') return <span className="faint">…</span>
    if (!ready || utc === null) return <span className="faint">—</span>
    return (
      <button
        className="time-link"
        title={`${label} on this spot. Click to set the time to ${clock(utc)}.`}
        onClick={() => getEngine()?.sun.setInstant(utc, spot.timeZone)}
      >
        {clock(utc)}
      </button>
    )
  }
  const flatRise = spot.polar === 'day' ? 'polar day' : spot.polar === 'night' ? 'polar night' : clock(spot.sunrise)
  const flatSet = spot.polar ? '—' : clock(spot.sunset)
  const periods = spot.spans.length
  const note = SPOT_SUN_NOTES[spot.status]
    ?? (noSun
      ? 'No direct sun on this date: the terrain hides it all day.'
      : allDay
        ? 'Direct sun all day.'
        : ready
          ? `${formatDuration(spot.sunlitMs)} of direct sun${periods > 1 ? ` in ${periods} periods` : ''}`
          : null)
  const spans = spot.spans.map((p) => `${clock(p.start)}–${clock(p.end)}`).join(', ')
  return (
    <div className="spot-sun">
      <div className="spot-sun-grid">
        <span className="k">{formatShortDate(spot.date)}</span>
        <span
          className="k"
          title="When the center of the sun clears, or drops behind, the real skyline seen from this point: terrain out to 80 km, with earth curvature and refraction, as in the terrain shadows."
        >
          This spot
        </span>
        <span
          className="k"
          title="SunCalc sunrise and sunset: the sun's upper edge on a flat, sea-level horizon. Ignores mountains."
        >
          Flat horizon
        </span>
        <span className="k">Sunrise</span>
        {terrain(spot.firstLight, 'First light')}
        <span className="muted">{flatRise}</span>
        <span className="k">Sunset</span>
        {terrain(spot.lastLight, 'Last light')}
        <span className="muted">{flatSet}</span>
      </div>
      {note && (
        <div className="hint" title={periods > 1 ? `Direct sun ${spans}` : undefined}>
          {note}
        </div>
      )}
    </div>
  )
}
