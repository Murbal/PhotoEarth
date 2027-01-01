import { rgbCss, type SkyEstimate } from '../lib/skyBrightness'
import { useAppStore } from '../store/appStore'

export const formatMpsas = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '—')

/** One line for the clipboard: "21.10 mag/arcsec² (estimate)". No unit setting applies to it. */
export function skySummary(e: SkyEstimate): string {
  return `${formatMpsas(e.mpsas)} mag/arcsec² (estimate)`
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
                ? `${formatMpsas(range[0])}–${formatMpsas(range[1])}`
                : `< ${formatMpsas(range[0])}`
              : formatMpsas(e.mpsas)}{' '}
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
