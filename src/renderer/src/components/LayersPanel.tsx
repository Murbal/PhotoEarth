import { MAX_EXAGGERATION, MIN_EXAGGERATION, NIGHT_SKY_BRIGHTNESS_RANGE } from '@shared/settings'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { LightPollutionSection } from './LightPollution'
import { ViewshedSection } from './ViewshedPanel'
import { useSheet } from '../hooks/useSheets'

function NightSkySection() {
  const ns = useAppStore((s) => s.settings.nightSky)
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <div className="section night-sky-section">
      <div className="row">
        <label className="switch grow">
          <input type="checkbox" checked={ns.enabled} onChange={(ev) => patch((d) => void (d.nightSky.enabled = ev.target.checked))} />
          Night sky (Milky Way &amp; stars)
        </label>
      </div>
      <div className="row" style={{ marginTop: 6, gap: 14, flexWrap: 'wrap' }}>
        <label className="switch small">
          <input
            type="checkbox"
            checked={ns.constellations}
            disabled={!ns.enabled}
            onChange={(ev) => patch((d) => void (d.nightSky.constellations = ev.target.checked))}
          />
          Constellations
        </label>
        <label className="switch small">
          <input
            type="checkbox"
            checked={ns.labels}
            disabled={!ns.enabled}
            onChange={(ev) => patch((d) => void (d.nightSky.labels = ev.target.checked))}
          />
          Sky labels
        </label>
        <label className="switch small" title="Show a label and subtle ring on the Moon once it is dark">
          <input
            type="checkbox"
            checked={ns.moonLabel}
            onChange={(ev) => patch((d) => void (d.nightSky.moonLabel = ev.target.checked))}
          />
          Moon label
        </label>
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <span className="grow small muted">Sky exposure</span>
        <span className="mono small">{ns.brightness.toFixed(2)}×</span>
      </div>
      <input
        type="range"
        min={NIGHT_SKY_BRIGHTNESS_RANGE.min}
        max={NIGHT_SKY_BRIGHTNESS_RANGE.max}
        step={0.05}
        value={ns.brightness}
        disabled={!ns.enabled}
        aria-label="Night sky exposure"
        onChange={(ev) => patch((d) => void (d.nightSky.brightness = Number(ev.target.value)))}
      />
      <div className="small faint" style={{ marginTop: 4 }}>
        Simulated in true J2000 &amp; Galactic coordinates (Gaia DR2 Milky Way, 5,000+ Hipparcos stars, planets &amp; 88 IAU constellations). Visible after sunset in Simulated sun mode.
      </div>
    </div>
  )
}

/** Map layers and terrain tools: vertical exaggeration, viewshed, night sky and light pollution. */
export function LayersPanel() {
  const sheet = useSheet('layers')
  const open = useAppStore((s) => s.panels.layers)
  const exaggeration = useAppStore((s) => s.settings.verticalExaggeration)
  const patch = useAppStore((s) => s.patchSettings)
  const togglePanel = useAppStore((s) => s.togglePanel)
  if (!open) return null

  return (
    <div {...sheet} className="panel side-panel right">
      <div className="panel-header">
        Layers <span className="spacer" />
        <button className="icon-btn small" title="Close" onClick={() => togglePanel('layers', false)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="panel-body scroll">
        <div className="section">
          <div className="row">
            <span className="grow muted">Vertical exaggeration</span>
            <span className="mono" style={{ color: exaggeration !== 1 ? 'var(--warn)' : undefined }}>
              {exaggeration.toFixed(1)}×
            </span>
          </div>
          <input
            type="range"
            min={MIN_EXAGGERATION}
            max={MAX_EXAGGERATION}
            step={0.1}
            value={exaggeration}
            aria-label="Vertical exaggeration"
            onChange={(ev) => patch((d) => void (d.verticalExaggeration = Number(ev.target.value)))}
          />
        </div>
        <NightSkySection />
        <ViewshedSection />
        <LightPollutionSection />
      </div>
    </div>
  )
}
