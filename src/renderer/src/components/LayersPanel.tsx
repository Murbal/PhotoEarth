import type { OverlayId, Settings } from '@shared/types'
import { getEngine } from '../engine/instance'
import { TREES_MAX_AGL } from '../engine/trees/TreeLayer'
import { useSheet } from '../hooks/useSheets'
import { LAYERS, OVERLAY_LIST, setLighting, toggleOverlay, type Layer } from '../lib/layers'
import { PATHS_MAX_AGL, pathsHeight } from '../lib/paths'
import { formatDistance } from '../lib/units'
import { useAppStore, type AppState } from '../store/appStore'
import { Icon } from './Icon'

/** Why a layer that is on doesn't show, or not all of it. */
function problem(layer: Layer, s: AppState): string | null {
  const below = (agl: number) => `Shows below ${formatDistance(agl, s.settings.units)}`
  const agl = pathsHeight(s.camera, s.target) ?? 0
  switch (layer.command) {
    case 'toggle-paths':
      return agl > PATHS_MAX_AGL ? below(PATHS_MAX_AGL) : null
    case 'toggle-trees':
      if (s.trees === 'far' || agl > TREES_MAX_AGL) return below(TREES_MAX_AGL)
      if (s.trees === 'no-terrain') return 'Needs a Cesium ion token (Settings)'
      return s.trees === 'unavailable' ? 'Some couldn’t be loaded. Trying again shortly' : null
    case 'toggle-shadows':
      if (s.terrainShadows === 'off') return 'Distant ridges need a Cesium ion token (Settings)'
      return s.terrainShadows === 'unavailable' ? 'Shadows of distant ridges may be missing' : null
    default:
      return null
  }
}

function LayerSwitch({ layer }: { layer: Layer }) {
  const on = useAppStore((s) => layer.on(s.settings))
  const note = useAppStore((s) => (layer.on(s.settings) ? problem(layer, s) : null))
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <label className="switch toggle-row" title={layer.title}>
      <span className="grow">
        {layer.label}
        {note && <small role="status">{note}</small>}
      </span>
      {layer.keys && <span className="kbd">{layer.keys}</span>}
      <input type="checkbox" checked={on} onChange={(e) => patch((d) => layer.set(d, e.target.checked))} />
    </label>
  )
}

const TILES: ReadonlyArray<{ id: OverlayId; label: string; title?: string; keys?: string }> = [{ id: 'none', label: 'None' }, ...OVERLAY_LIST]

/** One overlay at a time, with the options of the one that shows. Its legend is on the map (OverlayChip). */
function OverlayPicker() {
  const s = useAppStore((st) => st.settings)
  const patch = useAppStore((st) => st.patchSettings)
  const shown = OVERLAY_LIST.find((o) => o.id === s.overlay)
  // Its forecast may be wanted next: this loads what it always needs.
  const prepare = (id: OverlayId) => (id === 'clouds' || id === 'rain') && getEngine()?.weather.prepare()
  return (
    <div className="section">
      <div className="overlay-tiles" role="group" aria-label="Overlay">
        {TILES.map((o) => (
          <button
            key={o.id}
            className="overlay-tile"
            aria-pressed={s.overlay === o.id}
            aria-keyshortcuts={o.keys}
            title={o.title && o.keys ? `${o.title} (${o.keys})` : o.title}
            onPointerEnter={() => prepare(o.id)}
            onFocus={() => prepare(o.id)}
            onClick={() => patch((d) => toggleOverlay(d, o.id))}
          >
            <span className={`overlay-swatch ${o.id}`} aria-hidden="true" />
            {o.label}
          </button>
        ))}
      </div>
      {shown && (
        <div className="toggle-options">
          {shown.options && (
            <div className="pill-row" role="group" aria-label={shown.label}>
              {shown.options.map((option) => (
                <button
                  key={option.command}
                  className={`pill ${option.on(s) ? 'active' : ''}`}
                  aria-pressed={option.on(s)}
                  title={option.title}
                  onClick={() => patch(option.set)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {shown.opacity && <Opacity label={shown.label} value={shown.opacity.get(s)} onChange={shown.opacity.set} />}
        </div>
      )}
    </div>
  )
}

function Opacity({ label, value, onChange }: { label: string; value: number; onChange: (d: Settings, opacity: number) => void }) {
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <label className="slider-row">
      <span>Opacity</span>
      <input type="range" min={0} max={1} step={0.05} value={value} aria-label={`${label} opacity`} onChange={(e) => patch((d) => onChange(d, Number(e.target.value)))} />
      <span className="value">{Math.round(value * 100)}%</span>
    </label>
  )
}

const LIGHTING = [
  ['sun', 'Time of day', 'Sunlight for the date and time of the slider'],
  ['flat', 'Even', 'The same light everywhere, at any time: no shadows and no night']
] as const

/** What is drawn on the map, and the light and sky over it. */
export function LayersPanel() {
  const sheet = useSheet('layers')
  const open = useAppStore((s) => s.panels.layers)
  const lighting = useAppStore((s) => s.settings.lighting)
  const patch = useAppStore((s) => s.patchSettings)
  const togglePanel = useAppStore((s) => s.togglePanel)
  if (!open) return null
  const switches = (section: Layer['section']) => LAYERS.filter((l) => l.section === section).map((l) => <LayerSwitch key={l.command} layer={l} />)
  return (
    <div {...sheet} className="panel side-panel" role="region" aria-label="Layers">
      <div className="panel-header">
        <h2>Layers</h2>
        <button className="icon-btn small" title="Close (L)" aria-label="Close layers" onClick={() => togglePanel('layers', false)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="panel-body scroll">
        <OverlayPicker />
        <div className="section">
          <h3>On the map</h3>
          {switches('map')}
        </div>
        <div className="section">
          <h3>Light and sky</h3>
          <div className="light-row">
            <span>Light</span>
            <div className="segmented" role="group" aria-label="Light">
              {LIGHTING.map(([id, label, title]) => (
                <button key={id} className={lighting === id ? 'active' : ''} aria-pressed={lighting === id} title={title} onClick={() => patch((d) => setLighting(d, id))}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {switches('sky')}
        </div>
      </div>
    </div>
  )
}
