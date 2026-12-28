import type { LightPollutionSourceId } from '@shared/types'
import { LIGHT_POLLUTION_SOURCE_LIST, lightPollutionSource, readoutSource } from '../lib/lightPollutionSources'
import { estimateFromZone, ratioToMpsas, rgbCss, ZONES, type SkyEstimate } from '../lib/skyBrightness'
import { useAppStore } from '../store/appStore'

const fmtMpsas = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '—')

/** Zone boundaries labeled under the legend: pristine, artificial = natural (4a), 6a, 7b. */
const LEGEND_TICKS = [0, 7, 11, 14].map((i) => ({
  at: i / ZONES.length,
  label: ratioToMpsas(ZONES[i].min).toFixed(2)
}))

function zoneTitle(i: number): string {
  const z = ZONES[i]
  const e = estimateFromZone(i)
  const [dark, bright] = e.mpsasRange!
  const range = Number.isFinite(bright) ? `${fmtMpsas(dark)}–${fmtMpsas(bright)}` : `< ${fmtMpsas(dark)}`
  const ratio = Number.isFinite(z.max) ? `${z.min}–${z.max}×` : `> ${z.min}×`
  return `Zone ${z.id}: ${range} mag/arcsec², artificial light ${ratio} the natural sky`
}

/** The atlas color scale: one chip per zone, zenith brightness under it. */
export function SkyBrightnessLegend() {
  return (
    <div className="lp-legend" aria-label="Light pollution zones, zenith sky brightness in mag/arcsec²">
      <div className="lp-zones">
        {ZONES.map((z, i) => (
          <div key={z.id} title={zoneTitle(i)}>
            <div className="lp-swatch" style={{ background: rgbCss(z.rgb) }} />
            {z.id}
          </div>
        ))}
      </div>
      <div className="lp-ticks">
        {LEGEND_TICKS.map((t) => (
          <span key={t.label} style={{ left: `${t.at * 100}%` }}>
            {t.label}
          </span>
        ))}
      </div>
    </div>
  )
}

/** The overlay's source, opacity and legend, under its switch in the Layers panel. */
export function LightPollutionOptions() {
  const lp = useAppStore((s) => s.settings.lightPollution)
  const patch = useAppStore((s) => s.patchSettings)
  const source = lightPollutionSource(lp.source)
  return (
    <>
      <select
        className="input"
        value={lp.source}
        aria-label="Light pollution source"
        onChange={(ev) => patch((d) => void (d.lightPollution.source = ev.target.value as LightPollutionSourceId))}
      >
        {LIGHT_POLLUTION_SOURCE_LIST.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <label className="slider-row">
        <span>Opacity</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={lp.opacity}
          aria-label="Light pollution opacity"
          onChange={(e) => patch((d) => void (d.lightPollution.opacity = Number(e.target.value)))}
        />
        <span className="value">{Math.round(lp.opacity * 100)}%</span>
      </label>
      {source.kind === 'sky-brightness' ? (
        <SkyBrightnessLegend />
      ) : (
        <div>
          <div className="legend-bar" style={{ background: 'linear-gradient(90deg, #000, #3a2a10 30%, #f0b45a 70%, #fff)' }} />
          <div className="legend-labels">
            <span>No light</span>
            <span>Bright</span>
          </div>
        </div>
      )}
      <div className="hint">
        {source.kind === 'sky-brightness'
          ? 'Sky brightness overhead on a clear, moonless night, in mag/arcsec²: higher is darker. Click the map for a point’s value. '
          : `Light sent upward, not sky brightness. Clicked points use the ${readoutSource(lp.source).label}. `}
        <a href={source.info} target="_blank" rel="noreferrer">
          About the data
        </a>
      </div>
    </>
  )
}

/** One line for the clipboard: "21.10 mag/arcsec² (estimate)". No unit setting applies to it. */
export function skySummary(e: SkyEstimate): string {
  return `${fmtMpsas(e.mpsas)} mag/arcsec² (estimate)`
}

/** Sky brightness at the inspected point. */
export function SkyReadout() {
  const sky = useAppStore((s) => s.sky)
  if (!sky) return null
  const e = sky.estimate
  let body
  if (sky.status === 'loading') body = <span className="faint">Night sky …</span>
  else if (sky.status === 'outside') body = <span className="small faint">No light pollution data beyond 65° S – 75° N.</span>
  else if (!e) body = <span className="small faint">Sky brightness data couldn’t be loaded.</span>
  else {
    const range = e.mpsasRange
    const ratio = e.ratio < 0.1 ? e.ratio.toFixed(3) : e.ratio < 3 ? e.ratio.toFixed(2) : e.ratio.toFixed(1)
    body = (
      <>
        <div
          className="sky-grid"
          title={`Estimate: modeled brightness overhead on a clear, moonless night (${sky.source}${e.precision === 'zone' ? ', from the map colors' : ''}). Light domes near the horizon don’t show in it.`}
        >
          <span className="k">Night sky</span>
          <span title="Total zenith brightness (natural 22.0 plus artificial), magnitudes per square arcsecond. Higher is darker.">
            {range
              ? Number.isFinite(range[1])
                ? `${fmtMpsas(range[0])}–${fmtMpsas(range[1])}`
                : `< ${fmtMpsas(range[0])}`
              : fmtMpsas(e.mpsas)}{' '}
            mag/arcsec²
          </span>
          <span className="k">Zone</span>
          <span>
            <span className="zone-chip" style={{ background: rgbCss(e.zone.rgb) }} /> {e.zone.id}
            <span className="faint">
              {' '}
              · artificial {e.precision === 'zone' ? '≈ ' : ''}
              {ratio}× natural
            </span>
          </span>
        </div>
      </>
    )
  }
  return <div className="sky-readout">{body}</div>
}
