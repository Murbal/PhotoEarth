import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { getEngine } from '../engine/instance'
import {
  dayWindows,
  FACE_ROWS,
  FACE_STEP,
  faceMatches,
  faceSeasons,
  gridDate,
  lightDirection,
  LOW_SUN_ALTITUDE,
  RAKING_ANGLE,
  type FaceFilters,
  type FaceGrid
} from '../lib/faceLight'
import { dayOfYear, formatClock, formatShortDate, parseDate, zonedToUtc } from '../lib/time'
import { compassPoint } from '../lib/units'
import { appState, useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { useSheet } from '../hooks/useSheets'

const FILTERS: ReadonlyArray<{ id: keyof FaceFilters; label: string; title: string }> = [
  { id: 'low', label: 'Low sun', title: `The sun is no more than ${LOW_SUN_ALTITUDE}° up: warm light` },
  { id: 'raking', label: 'Raking', title: `The light skims the surface at ${RAKING_ANGLE}° or less, which brings out its texture` },
  { id: 'side', label: 'From the side', title: 'The light comes from your left or right as you look at the face' }
]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

type Rgb = readonly [number, number, number]
/** One hue from barely to fully lit, per theme; `day` is daylight with the face in shade. */
const RAMPS: Record<'dark' | 'light', { from: Rgb; to: Rgb; day: string }> = {
  dark: { from: [92, 70, 26], to: [255, 201, 77], day: 'rgba(255,255,255,0.1)' },
  light: { from: [240, 214, 154], to: [150, 92, 0], day: 'rgba(20,22,26,0.09)' }
}

/** Rows (first, last + 1) that hold all direct light, with an hour around it, on whole even hours. */
function rowRange(grid: FaceGrid): [number, number] | null {
  let lo = FACE_ROWS
  let hi = -1
  for (let i = 0; i < grid.share.length; i++) {
    if (grid.share[i] === 0) continue
    lo = Math.min(lo, i % FACE_ROWS)
    hi = Math.max(hi, i % FACE_ROWS)
  }
  if (hi < 0) return null
  const two = 120 / FACE_STEP
  const hour = 60 / FACE_STEP
  return [Math.max(0, Math.floor((lo - hour) / two) * two), Math.min(FACE_ROWS, Math.ceil((hi + hour) / two) * two)]
}

/** Sun on a drawn mountain face or wall: a year by time of day, and the times of year with the wanted light. */
export function FaceLightPanel() {
  const open = useAppStore((s) => s.faceLight.open)
  return open ? <FaceLightBody /> : null
}

function FaceLightBody() {
  const sheet = useSheet('faceLight')
  const state = useAppStore((s) => s.faceLight)
  const hasIon = useAppStore((s) => !!s.keys.cesiumIonToken)
  const date = useAppStore((s) => s.sim.date)
  const patch = useAppStore((s) => s.patchFaceLight)
  const engine = getEngine()
  const { face, grid, filters, viewBearing } = state
  const viewer = viewBearing ?? face?.aspect ?? 0
  const steepEnough = !!face && face.slope >= 5
  const filtered = filters.low || filters.raking || filters.side

  const seasons = useMemo(() => (grid ? faceSeasons(grid, filters, viewer) : []), [grid, filters, viewer])
  const today = useMemo(
    () => (grid && parseDate(date).year === grid.year ? dayWindows(grid, dayOfYear(date) - 1, filters, viewer) : []),
    [grid, date, filters, viewer]
  )
  const jump = (day: number, minutes: number) => {
    if (grid) engine?.sun.setInstant(zonedToUtc(gridDate(grid, day), minutes, grid.timeZone), grid.timeZone)
  }

  return (
    <div {...sheet} className="panel tool-panel" role="region" aria-label="Face light">
      <div className="tool-head">
        <h2>Face light</h2>
        <span className="tool-sub">
          {state.status === 'loading' ? (
            <span role="status">Tracing the skyline… {Math.round(state.progress * 100)}%</span>
          ) : (
            face && (
              <span
                className="muted"
                title={
                  face.fromOutline
                    ? 'Slope and direction are from your outline: the terrain model doesn’t have this wall'
                    : 'Average slope and direction from Cesium World Terrain'
                }
              >
                {steepEnough ? `Faces ${compassPoint(face.aspect)}, ` : ''}
                {Math.round(face.slope)}° steep{face.fromOutline ? ' (from the outline)' : ''}
              </span>
            )
          )}
        </span>
        <button className={`btn ${state.picking ? 'active' : ''}`} aria-pressed={state.picking} title="Outline a mountain face, cliff or wall on the map" onClick={() => (state.picking ? engine?.faceLight.setPicking(false) : engine?.drawFace())}>
          <Icon name="area" size={14} />
          Draw face
        </button>
        {face && (
          <button className="btn" title="Fly to the face" onClick={() => void engine?.flyToFace()}>
            Go to it
          </button>
        )}
        <button className="icon-btn" title="Close" aria-label="Close face light" onClick={() => engine?.faceLight.close()}>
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
      {state.status === 'idle' && (
        <div className="muted">Outline a mountain face, cliff or wall to see when direct sun reaches it through the year, and at what angle.</div>
      )}

      {state.status === 'ready' && grid && face && (
        <>
          <div className="tool-row">
            <span className="field-inline">
              <span className="muted">Show</span>
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  className={`pill ${filters[f.id] ? 'active' : ''}`}
                  aria-pressed={filters[f.id]}
                  title={f.title}
                  onClick={() => patch({ filters: { ...filters, [f.id]: !filters[f.id] } })}
                >
                  {f.label}
                </button>
              ))}
            </span>
            <span className="field-inline" title="Where you look at the face from, for the direction of the light">
              <span className="muted">Seen from</span>
              <span className="segmented" role="group" aria-label="Seen from">
                <button className={viewBearing === null ? 'active' : ''} aria-pressed={viewBearing === null} onClick={() => engine?.faceLight.setViewer(false)}>
                  Straight on
                </button>
                <button
                  className={viewBearing !== null ? 'active' : ''}
                  aria-pressed={viewBearing !== null}
                  title="Where the camera is now. Click again after moving."
                  onClick={() => engine?.faceLight.setViewer(true)}
                >
                  {viewBearing === null ? 'This view' : `The ${compassPoint(viewBearing)}`}
                </button>
              </span>
            </span>
            <span className="spacer" />
            <span className="vs-legend" title="Share of the face in direct sun">
              Partly lit
              <span className="vs-legend-bar face" />
              fully
            </span>
          </div>
          <YearChart grid={grid} filters={filters} viewer={viewer} onPick={jump} />
          <div className="face-times">
            <div>
              <span className="muted">{formatShortDate(date)}</span>{' '}
              {today.length ? today.map(([a, b]) => `${formatClock(a)}–${formatClock(Math.min(b, 1439))}`).join(', ') : filtered ? 'no such light' : 'no direct sun'}
            </div>
            <div>
              <span className="muted">In {grid.year}</span>{' '}
              {seasons.length === 0
                ? filtered
                  ? 'Never. Try fewer filters.'
                  : 'This face never gets direct sun.'
                : seasons.map((s) => (
                    <button
                      key={s.from}
                      className="link-btn"
                      title={`Go to the day with the most of it, ${formatShortDate(gridDate(grid, s.best))} around ${formatClock(s.bestMinutes)}`}
                      onClick={() => jump(s.best, s.bestMinutes)}
                    >
                      {s.from === 0 && s.to === grid.days - 1 ? 'All year' : `${formatShortDate(gridDate(grid, s.from))} – ${formatShortDate(gridDate(grid, s.to))}`}
                    </button>
                  ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** The year from left to right, the day from top to bottom, tinted by how much of the face is lit. */
function YearChart({ grid, filters, viewer, onPick }: { grid: FaceGrid; filters: FaceFilters; viewer: number; onPick: (day: number, minutes: number) => void }) {
  const theme = useAppStore((s) => s.settings.theme)
  const sim = useAppStore((s) => s.sim)
  const ref = useRef<HTMLCanvasElement>(null)
  const [hover, setHover] = useState<{ day: number; row: number } | null>(null)
  const range = useMemo(() => rowRange(grid), [grid])

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !range) return
    const ramp = RAMPS[theme]
    canvas.width = grid.days
    canvas.height = range[1] - range[0]
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (let day = 0; day < grid.days; day++) {
      for (let row = range[0]; row < range[1]; row++) {
        const i = day * FACE_ROWS + row
        const share = grid.share[i]
        if (share > 0) {
          const c = ramp.from.map((v, k) => Math.round(v + (ramp.to[k] - v) * share))
          ctx.fillStyle = `rgba(${c.join()},${faceMatches(grid, i, filters, viewer) ? 1 : 0.22})`
        } else if (grid.altitude[i] > -0.833) ctx.fillStyle = ramp.day
        else continue
        ctx.fillRect(day, row - range[0], 1, 1)
      }
    }
  }, [grid, filters, viewer, theme, range])

  if (!range) return null
  const rows = range[1] - range[0]
  const at = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v * n)))
    return { day: clamp((e.clientX - r.left) / r.width, grid.days), row: range[0] + clamp((e.clientY - r.top) / r.height, rows) }
  }
  const x = (day: number) => `${(day / grid.days) * 100}%`
  const y = (minutes: number) => `${((minutes / FACE_STEP - range[0]) / rows) * 100}%`
  const hours = Array.from({ length: Math.floor((rows * FACE_STEP) / 240) + 1 }, (_, i) => (range[0] * FACE_STEP) / 60 + i * 4)
  const inYear = parseDate(sim.date).year === grid.year
  const inRows = sim.minutes >= range[0] * FACE_STEP && sim.minutes <= range[1] * FACE_STEP
  const i = hover ? hover.day * FACE_ROWS + hover.row : 0

  return (
    <div className="face-chart">
      <div className="face-hours" aria-hidden="true">
        {hours.map((h) => (
          <span key={h} style={{ top: y(h * 60) }}>
            {String(h).padStart(2, '0')}
          </span>
        ))}
      </div>
      <div
        className="face-plot"
        onPointerMove={(e) => setHover(at(e))}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => {
          const p = at(e as unknown as PointerEvent)
          onPick(p.day, p.row * FACE_STEP)
        }}
      >
        <canvas ref={ref} role="img" aria-label={`Direct sun on the face through ${grid.year}, by date and time of day. The times of year are listed below.`} />
        {inYear && <span className="face-now v" style={{ left: x(dayOfYear(sim.date) - 0.5) }} />}
        {inYear && inRows && <span className="face-now h" style={{ top: y(sim.minutes) }} />}
        {hover && (
          <div
            className="panel face-tip"
            style={{ left: x(hover.day), top: y(hover.row * FACE_STEP), transform: `translate(${hover.day > grid.days / 2 ? 'calc(-100% - 12px)' : '12px'}, -50%)` }}
          >
            <b>
              {formatShortDate(gridDate(grid, hover.day))}, {formatClock(hover.row * FACE_STEP)}
            </b>
            {grid.share[i] > 0 ? (
              <>
                <span>{Math.round(grid.share[i] * 100)}% in the sun</span>
                <span>
                  Light at {Math.round(grid.angle[i])}° to the surface, {sunHeight(grid.altitude[i])}
                </span>
                <span>{lightDirection(grid.azimuth[i], viewer).replace(/^l/, 'L')}</span>
              </>
            ) : (
              <span>{grid.altitude[i] > -0.833 ? 'In shade' : 'Sun is down'}</span>
            )}
          </div>
        )}
      </div>
      <div className="face-months" aria-hidden="true">
        {MONTHS.map((m, k) => (
          <span key={m} style={{ left: x(dayOfYear(`${grid.year}-${String(k + 1).padStart(2, '0')}-01`) - 1) }}>
            {m}
          </span>
        ))}
      </div>
    </div>
  )
}

function sunHeight(altitude: number): string {
  const deg = Math.round(altitude)
  return deg > 0 ? `sun ${deg}° up` : 'sun on the horizon'
}
