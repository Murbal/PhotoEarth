import { useCallback, useMemo, useState } from 'react'
import { getEngine } from '../engine/instance'
import { defaultProfileName, saveProfile } from '../lib/locations'
import { nearestSampleIndex } from '../lib/profile'
import { FEET_PER_METER, formatDistance, formatElevation } from '../lib/units'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { useSheet } from '../hooks/useSheets'

const H = 150
const PAD = { left: 52, right: 12, top: 10, bottom: 22 }

export function ProfilePanel() {
  const sheet = useSheet('profile')
  const profile = useAppStore((s) => s.profile)
  const units = useAppStore((s) => s.settings.units)
  // Drawn at the size it is shown, so the labels aren't stretched or squashed.
  const [W, setWidth] = useState(820)
  const svgRef = useCallback((svg: SVGSVGElement | null) => {
    if (!svg) return
    const observer = new ResizeObserver(() => svg.clientWidth > 0 && setWidth(svg.clientWidth))
    observer.observe(svg)
    return () => observer.disconnect()
  }, [])
  const savedName = useAppStore((s) => s.profiles.find((p) => p.id === s.profile.savedId)?.name ?? null)
  const [saving, setSaving] = useState(false)
  const { samples, stats, hoverIndex } = profile

  const geometry = useMemo(() => {
    if (!stats || samples.length < 2) return null
    const conv = (m: number) => (units === 'imperial' ? m * FEET_PER_METER : m)
    const lo = conv(stats.min)
    const hi = conv(stats.max)
    const span = Math.max(hi - lo, 10)
    const yMin = lo - span * 0.08
    const yMax = hi + span * 0.08
    const total = stats.distance || 1
    const x = (d: number) => PAD.left + (d / total) * (W - PAD.left - PAD.right)
    const y = (e: number) => PAD.top + (1 - (conv(e) - yMin) / (yMax - yMin)) * (H - PAD.top - PAD.bottom)
    let line = ''
    let started = false
    for (const s of samples) {
      if (s.elevation === null) {
        started = false
        continue
      }
      line += `${started ? 'L' : 'M'}${x(s.distance).toFixed(1)},${y(s.elevation).toFixed(1)}`
      started = true
    }
    const valid = samples.filter((s) => s.elevation !== null)
    const area =
      valid.length > 1
        ? `M${x(valid[0].distance)},${H - PAD.bottom}` +
          valid.map((s) => `L${x(s.distance).toFixed(1)},${y(s.elevation as number).toFixed(1)}`).join('') +
          `L${x(valid[valid.length - 1].distance)},${H - PAD.bottom}Z`
        : ''
    const ticks = Array.from({ length: 4 }, (_, i) => yMin + ((i + 0.5) / 4) * (yMax - yMin))
    return { x, y, line, area, ticks, yMin, yMax, total }
  }, [samples, stats, units, W])

  if (!profile.active && samples.length === 0 && !profile.loading && profile.points.length < 2) return null

  const hover = hoverIndex !== null ? samples[hoverIndex] : null
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geometry) return
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    const d = ((px - PAD.left) / (W - PAD.left - PAD.right)) * geometry.total
    getEngine()?.profile.setHover(nearestSampleIndex(samples, Math.max(0, Math.min(geometry.total, d))))
  }

  return (
    <div {...sheet} className="panel tool-panel profile-panel" role="region" aria-label="Elevation profile">
      <div className="tool-head">
        <h2>Elevation profile</h2>
        <span className="tool-sub">
          {savedName && <span>{savedName}</span>}
          {profile.loading && <span className="muted">Reading heights…</span>}
          {profile.source && !profile.loading && (
            <span className="faint" title="Where the heights come from">
              {profile.source === 'terrain' ? 'Cesium World Terrain' : '3D Tiles surface'}
            </span>
          )}
        </span>
        {profile.active ? (
          <>
            <button className="btn ghost" onClick={() => getEngine()?.profile.undo()} title="Remove last point (Backspace)">
              <Icon name="undo" size={14} /> Undo
            </button>
            <button
              className="btn primary"
              onClick={() => getEngine()?.profile.finish()}
              disabled={profile.points.length < 2}
              title={profile.points.length < 2 ? 'Add at least two points to finish' : 'Finish (Enter)'}
            >
              Finish
            </button>
          </>
        ) : (
          <>
            {!profile.savedId && profile.points.length > 1 && !saving && (
              <button className="btn" onClick={() => setSaving(true)} title="Keep this path to reopen later, on its own or with a saved location">
                Save path
              </button>
            )}
            <button className="btn" onClick={() => getEngine()?.startProfile()}>
              New path
            </button>
          </>
        )}
        <button className="icon-btn" title="Close and remove the path" aria-label="Close elevation profile" onClick={() => getEngine()?.profile.clear()}>
          <Icon name="close" size={15} />
        </button>
      </div>
      {saving && !profile.active && <SaveProfileForm onDone={() => setSaving(false)} />}
      {profile.error && <div className="notice">{profile.error}</div>}
      {!geometry && !profile.error && (
        <div className="muted" style={{ padding: '14px 0' }}>
          {profile.points.length === 0
            ? 'Click at least two points on the map to draw a path across the terrain.'
            : profile.points.length === 1
              ? 'Start point set. Click a second point on the map to draw the path.'
              : 'Sampling elevations…'}
        </div>
      )}
      {geometry && stats && (
        <>
          <svg
            ref={svgRef}
            className="profile-chart"
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            onPointerMove={onMove}
            onPointerLeave={() => getEngine()?.profile.setHover(null)}
            role="img"
            aria-label="Elevation profile chart"
          >
            {geometry.ticks.map((t) => {
              const yy = PAD.top + (1 - (t - geometry.yMin) / (geometry.yMax - geometry.yMin)) * (H - PAD.top - PAD.bottom)
              return (
                <g key={t}>
                  <line x1={PAD.left} x2={W - PAD.right} y1={yy} y2={yy} stroke="currentColor" strokeOpacity="0.08" />
                  <text x={PAD.left - 6} y={yy + 3} textAnchor="end" fontSize="10" fill="var(--text-faint)">
                    {Math.round(t).toLocaleString('en-US')}
                  </text>
                </g>
              )
            })}
            <text x={PAD.left} y={H - 6} fontSize="10" fill="var(--text-faint)">
              0
            </text>
            <text x={W - PAD.right} y={H - 6} fontSize="10" fill="var(--text-faint)" textAnchor="end">
              {formatDistance(geometry.total, units)}
            </text>
            <path d={geometry.area} fill="var(--accent)" fillOpacity="0.16" />
            <path d={geometry.line} fill="none" stroke="var(--accent)" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
            {hover && hover.elevation !== null && (
              <g>
                <line x1={geometry.x(hover.distance)} x2={geometry.x(hover.distance)} y1={PAD.top} y2={H - PAD.bottom} stroke="#ffd54f" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                <circle cx={geometry.x(hover.distance)} cy={geometry.y(hover.elevation)} r="3.5" fill="#ffd54f" />
              </g>
            )}
          </svg>
          <div className="profile-stats">
            <span>
              <span className="k">Distance</span>
              <span>{formatDistance(stats.distance, units)}</span>
            </span>
            <span>
              <span className="k">Lowest</span>
              <span>{formatElevation(stats.min, units)}</span>
            </span>
            <span>
              <span className="k">Highest</span>
              <span>{formatElevation(stats.max, units)}</span>
            </span>
            <span>
              <span className="k">Ascent</span>
              <span>{formatElevation(stats.ascent, units)}</span>
            </span>
            <span>
              <span className="k">Descent</span>
              <span>{formatElevation(stats.descent, units)}</span>
            </span>
            {hover && (
              <span style={{ marginLeft: 'auto' }}>
                <span className="k">At {formatDistance(hover.distance, units)}</span>
                <span>{formatElevation(hover.elevation, units)}</span>
              </span>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** Name the drawn path and choose where it belongs: on its own, or with a saved location. */
function SaveProfileForm({ onDone }: { onDone: () => void }) {
  const bookmarks = useAppStore((s) => s.bookmarks)
  const active = useAppStore((s) => s.activeLocation)
  const [name, setName] = useState(defaultProfileName)
  const [locationId, setLocationId] = useState<string>(active ?? '')
  const submit = () => void saveProfile(name.trim() || defaultProfileName(), locationId || null).then((saved) => saved && onDone())
  return (
    <form
      className="row save-profile"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <input
        className="input grow"
        aria-label="Profile name"
        autoFocus
        value={name}
        maxLength={200}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          onDone()
        }}
      />
      <select className="input" aria-label="Save with" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
        <option value="">On its own</option>
        {[...bookmarks].reverse().map((b) => (
          <option key={b.id} value={b.id}>
            With {b.name}
          </option>
        ))}
      </select>
      <button className="btn primary" type="submit">
        Save
      </button>
      <button className="btn ghost" type="button" onClick={onDone}>
        Cancel
      </button>
    </form>
  )
}
