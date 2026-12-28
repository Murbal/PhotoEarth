import type { ReactNode } from 'react'
import { MAX_EXAGGERATION, MIN_EXAGGERATION, NIGHT_SKY_BRIGHTNESS_RANGE } from '@shared/settings'
import type { Settings } from '@shared/types'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { LightPollutionOptions } from './LightPollution'
import { useSheet } from '../hooks/useSheets'

/** A layer's name with its switch; `children` (its options) show while it is on. */
function Toggle({
  label,
  keys,
  title,
  checked,
  disabled,
  onChange,
  children
}: {
  label: string
  keys?: string
  title?: string
  checked: boolean
  disabled?: boolean
  onChange: (draft: Settings, on: boolean) => void
  children?: ReactNode
}) {
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <>
      <label className="switch toggle-row" title={title}>
        <span className="grow">{label}</span>
        {keys && <span className="kbd">{keys}</span>}
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => patch((d) => onChange(d, e.target.checked))} />
      </label>
      {checked && children && <div className="toggle-options">{children}</div>}
    </>
  )
}

const SHADOW_NOTES: Record<'off' | 'loading' | 'ready' | 'unavailable', string> = {
  ready: 'Mountain and valley shadows are traced on real terrain out to about 80 km, off-screen ridges included.',
  loading: 'Loading terrain heights around the view…',
  unavailable: 'Terrain heights couldn’t be loaded: shadows of distant and off-screen ridges may be missing.',
  off: 'Add a Cesium ion token for accurate shadows of distant and off-screen ridges.'
}

/** Everything the map can show: overlays, light and shadows, the night sky and direction lines. */
export function LayersPanel() {
  const sheet = useSheet('layers')
  const open = useAppStore((s) => s.panels.layers)
  const s = useAppStore((s) => s.settings)
  const terrainShadows = useAppStore((st) => st.terrainShadows)
  const patch = useAppStore((st) => st.patchSettings)
  const togglePanel = useAppStore((st) => st.togglePanel)
  if (!open) return null
  const simulated = s.lighting === 'sun'
  const arrows = [
    ['Sun', 'showSunIndicator', !simulated],
    ['Moon', 'showMoonIndicator', false],
    ['Milky Way', 'showMilkyWayIndicator', false]
  ] as const

  return (
    <div {...sheet} className="panel side-panel" role="region" aria-label="Layers">
      <div className="panel-header">
        <h2>Layers</h2>
        <button className="icon-btn small" title="Close (L)" aria-label="Close layers" onClick={() => togglePanel('layers', false)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="panel-body scroll">
        <div className="section">
          <Toggle
            label="Place names"
            keys="M"
            title={s.googleNames ? undefined : 'Google place names are off in Settings'}
            checked={s.placeLabels}
            disabled={!s.googleNames}
            onChange={(d, on) => void (d.placeLabels = on)}
          />
          <Toggle label="Saved locations" checked={s.showLocationMarkers} onChange={(d, on) => void (d.showLocationMarkers = on)} />
          <Toggle label="Light pollution" keys="K" checked={s.lightPollution.enabled} onChange={(d, on) => void (d.lightPollution.enabled = on)}>
            <LightPollutionOptions />
          </Toggle>
        </div>

        <div className="section">
          <h3>Light</h3>
          <Toggle label="Sunlight for the time of day" checked={simulated} onChange={(d, on) => void (d.lighting = on ? 'sun' : 'flat')} />
          <Toggle
            label="Shadows"
            title={SHADOW_NOTES[terrainShadows]}
            checked={s.shadows}
            disabled={!simulated}
            onChange={(d, on) => void (d.shadows = on)}
          />
          {simulated && s.shadows && (
            <>
              <Toggle
                label="Shadows of buildings and trees"
                title="Close to the camera, with the photorealistic 3D view"
                checked={s.detailShadows}
                onChange={(d, on) => void (d.detailShadows = on)}
              />
              {terrainShadows !== 'ready' && <div className="hint">{SHADOW_NOTES[terrainShadows]}</div>}
            </>
          )}
        </div>

        <div className="section">
          <h3>Night sky</h3>
          <Toggle
            label="Stars and Milky Way"
            title="Gaia DR2 Milky Way, over 5,000 Hipparcos stars and the planets, placed for the simulated time. Visible after sunset."
            checked={s.nightSky.enabled}
            disabled={!simulated}
            onChange={(d, on) => void (d.nightSky.enabled = on)}
          />
          {s.nightSky.enabled && (
            <>
              <Toggle label="Constellations" checked={s.nightSky.constellations} onChange={(d, on) => void (d.nightSky.constellations = on)} />
              <Toggle label="Star and planet names" checked={s.nightSky.labels} onChange={(d, on) => void (d.nightSky.labels = on)} />
            </>
          )}
          <Toggle label="Moon label" checked={s.nightSky.moonLabel} onChange={(d, on) => void (d.nightSky.moonLabel = on)} />
          {s.nightSky.enabled && (
            <label className="slider-row">
              <span>Brightness</span>
              <input
                type="range"
                min={NIGHT_SKY_BRIGHTNESS_RANGE.min}
                max={NIGHT_SKY_BRIGHTNESS_RANGE.max}
                step={0.05}
                value={s.nightSky.brightness}
                aria-label="Night sky brightness"
                onChange={(e) => patch((d) => void (d.nightSky.brightness = Number(e.target.value)))}
              />
              <span className="value">{s.nightSky.brightness.toFixed(2)}×</span>
            </label>
          )}
        </div>

        <div className="section">
          <h3>Direction lines</h3>
          <div className="pill-row" role="group" aria-label="Direction lines">
            {arrows.map(([label, key, disabled]) => (
              <button
                key={key}
                className={`pill ${s[key] ? 'active' : ''}`}
                aria-pressed={s[key]}
                disabled={disabled}
                title={`A line on the map toward the ${label === 'Milky Way' ? 'Milky Way core' : label.toLowerCase()}`}
                onClick={() => patch((d) => void (d[key] = !d[key]))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="section">
          <h3>Terrain</h3>
          <label className="slider-row">
            <span>Height</span>
            <input
              type="range"
              min={MIN_EXAGGERATION}
              max={MAX_EXAGGERATION}
              step={0.1}
              value={s.verticalExaggeration}
              aria-label="Vertical exaggeration"
              onChange={(e) => patch((d) => void (d.verticalExaggeration = Number(e.target.value)))}
            />
            <span className="value" style={{ color: s.verticalExaggeration !== 1 ? 'var(--warn)' : undefined }}>
              {s.verticalExaggeration.toFixed(1)}×
            </span>
          </label>
        </div>
      </div>
    </div>
  )
}
