import { weatherModel } from '@shared/weatherGrid'
import { ELEVATION_GRADIENT, elevationLabels } from '../lib/elevation'
import { OVERLAY_LIST } from '../lib/layers'
import { estimateFromZone, rgbCss, ZONES } from '../lib/skyBrightness'
import { formatClock, formatShortDate, utcToZoned } from '../lib/time'
import { formatDistance } from '../lib/units'
import { WEATHER_MIN_AGL } from '../lib/weatherLayer'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { formatMpsas } from './LightPollution'

function zoneTitle(i: number): string {
  const z = ZONES[i]
  const [dark, bright] = estimateFromZone(i).mpsasRange!
  const range = Number.isFinite(bright) ? `${formatMpsas(dark)}–${formatMpsas(bright)}` : `< ${formatMpsas(dark)}`
  const ratio = Number.isFinite(z.max) ? `${z.min}–${z.max}×` : `> ${z.min}×`
  return `Zone ${z.id}: ${range} mag/arcsec², artificial light ${ratio} the natural sky`
}

function Legend() {
  const overlay = useAppStore((s) => s.settings.overlay)
  const units = useAppStore((s) => s.settings.units)
  const zones = useAppStore((s) => s.settings.lightPollution.source === 'atlas-2025')
  if (overlay === 'none' || overlay === 'slopes') return null
  const labels = {
    clouds: ['Low', 'Mid', 'High'],
    rain: units === 'imperial' ? ['0.01', '0.06', '0.2', '0.6 in/h'] : ['0.1', '1.5', '5', '15 mm/h'],
    'light-pollution': ['Dark', 'Bright'],
    elevation: elevationLabels(units)
  }[overlay]
  return (
    <span className="overlay-legend">
      {overlay === 'light-pollution' && zones ? (
        <span className="legend-bar zones">
          {ZONES.map((z, i) => (
            <span key={z.id} title={zoneTitle(i)} style={{ background: rgbCss(z.rgb) }} />
          ))}
        </span>
      ) : (
        <span className={`legend-bar ${overlay}`} style={overlay === 'elevation' ? { background: ELEVATION_GRADIENT } : undefined} />
      )}
      <span className="legend-labels">
        {labels.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </span>
    </span>
  )
}

/** What the forecast on the map is from, or why it isn't there. */
function useWeatherNote(): { text: string | null; title?: string; warn?: boolean } {
  const units = useAppStore((s) => s.settings.units)
  const timeZone = useAppStore((s) => s.sim.timeZone)
  const clouds = useAppStore((s) => s.settings.overlay === 'clouds')
  const { status, model: id, run } = useAppStore((s) => s.weatherLayer)
  const model = weatherModel(id)
  const started = run === null ? null : utcToZoned(run, timeZone)
  if (status === 'low') return { text: `shows above ${formatDistance(WEATHER_MIN_AGL, units)}`, title: 'One forecast cell would fill the view down here' }
  if (status === 'unavailable') return { text: 'couldn’t be loaded', title: 'Trying again every half minute', warn: true }
  if (status === 'no-forecast') return { text: 'no forecast for this time', title: 'It starts a few hours ago and reaches about two weeks ahead' }
  return {
    text: null,
    title:
      model && started
        ? `${model.source} ${model.label}, from ${formatShortDate(started.date)}, ${formatClock(started.minutes)}. Shows how much ${clouds ? 'cloud' : 'rain or snow'} to expect, not its exact shape.`
        : undefined
  }
}

/** The overlay that colors the ground, on the map itself: its legend, also with the Layers panel closed. */
export function OverlayChip() {
  const overlay = useAppStore((s) => OVERLAY_LIST.find((o) => o.id === s.settings.overlay))
  const loading = useAppStore((s) => s.weatherLayer.status === 'loading')
  const noHeights = useAppStore((s) => !s.tilesetReady && !s.terrainReady)
  const patch = useAppStore((s) => s.patchSettings)
  const weather = useWeatherNote()
  if (!overlay) return null
  const note =
    overlay.id === 'clouds' || overlay.id === 'rain'
      ? weather
      : overlay.id === 'elevation' && noHeights
        ? { text: 'no terrain loaded', title: 'Heights come from the 3D tiles or the terrain, which need a Cesium ion token (Settings)', warn: true }
        : { text: null, title: overlay.title }
  const busy = loading && note === weather
  return (
    <span className={`panel chip ${note.warn ? 'warn' : ''}`} role="status" title={note.title}>
      {busy ? <span className="spinner" role="img" aria-label="Loading" /> : <Icon name={note.warn ? 'warning' : 'layers'} size={14} />}
      {overlay.label}
      {note.text ? `: ${note.text}` : <Legend />}
      <button className="icon-btn small" aria-label={`Turn off ${overlay.label}`} title={`Turn off${overlay.keys ? ` (${overlay.keys})` : ''}`} onClick={() => patch((d) => void (d.overlay = 'none'))}>
        <Icon name="close" size={12} />
      </button>
    </span>
  )
}
