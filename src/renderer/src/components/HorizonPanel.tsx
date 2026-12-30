import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getEngine } from '../engine/instance'
import { formatLatLon } from '@shared/coords'
import {
  aboveSkyline,
  azDelta,
  bodyPath,
  horizonAt,
  horizonRange,
  MOON_RADIUS,
  pathRuns,
  sampleIndex,
  skylineCrossings,
  SUN_RADIUS,
  wrap360,
  type Horizon,
  type PathPoint,
  type SkylineDay
} from '../lib/panorama'
import { moonPhase, moonPosition } from '../lib/moon'
import {
  astroNight,
  galacticCorePosition,
  galacticCoreState,
  LOW_MOON_ILLUMINATION,
  milkyWayArch,
  type AstroNight,
  type GalacticCoreState,
  type MilkyWayArchPoint
} from '../lib/milkyWay'
import { skyTargetReadings, type SkyTargetReading } from '../lib/nightSky'
import { sunDay, sunPosition } from '../lib/sun'
import { addDays, formatClock, formatDuration, localMinutesOf, utcToZoned, zoneAbbreviation, zonedToUtc } from '../lib/time'
import { lookupTimeZone } from '../lib/timezone'
import { compassPoint, formatDistance, formatElevation } from '../lib/units'
import { appState, useAppStore, type HorizonPeak } from '../store/appStore'
import { Icon } from './Icon'
import { useSheet } from '../hooks/useSheets'

const HEIGHT = 210
const PAD = { left: 36, right: 10, top: 8, bottom: 20 }
const MIN_SPAN = 6
/** Span of the sunrise / sunset close-ups, degrees. */
const CLOSE_UP = 40
const PATH_STEP_MS = 4 * 60000
const HIT_PX = 10
const LABEL_ROW = 13

type Scale = 'fit' | 'true'

interface View {
  center: number
  span: number
}

interface BodySky {
  path: PathPoint[]
  hours: Array<PathPoint & { label: string }>
  day: SkylineDay
  radius: number
}

interface Sky {
  start: number
  end: number
  sun: BodySky
  moon: BodySky | null
  milkyWay: BodySky | null
  sunrise: number | null
  sunset: number | null
  moonPhase: ReturnType<typeof moonPhase>
}

const clock = (utc: number, timeZone: string) => formatClock(localMinutesOf(utc, timeZone))

function niceStep(range: number, maxTicks: number, steps: number[]): number {
  return steps.find((s) => range / s <= maxTicks) ?? steps[steps.length - 1]
}

const CARDINALS: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' }

function bodySky(h: Horizon, at: (utc: number) => { azimuth: number; altitude: number }, date: string, timeZone: string, start: number, end: number, radius: number): BodySky {
  const hours: BodySky['hours'] = []
  for (let hr = 0; hr < 24; hr++) {
    const utc = zonedToUtc(date, hr * 60, timeZone)
    // Clock changes repeat or skip an hour.
    if (utc < start || utc >= end || hours.some((p) => p.utc === utc)) continue
    hours.push({ utc, ...at(utc), label: String(hr).padStart(2, '0') })
  }
  return { path: bodyPath(at, start, end, PATH_STEP_MS), hours, day: skylineCrossings(h, at, start, end, radius), radius }
}

/** The horizon panorama: skyline altitude against azimuth with the sun and moon paths. */
export function HorizonPanel() {
  const open = useAppStore((s) => s.horizon.open)
  return open ? <HorizonPanelBody /> : null
}

function HorizonPanelBody() {
  const sheet = useSheet('horizon')
  const state = useAppStore((s) => s.horizon)
  const sunUtc = useAppStore((s) => s.sun?.utc ?? null)
  const units = useAppStore((s) => s.settings.units)
  const coordFormat = useAppStore((s) => s.settings.coordFormat)
  const prefs = useAppStore((s) => s.settings.horizon)
  const astroPrefs = useAppStore((s) => s.settings.astro)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const { horizon, observer } = state
  // The observer's own day and clock, which may differ from the view center's.
  const timeZone = useMemo(() => (observer ? lookupTimeZone(observer.latitude, observer.longitude) : 'UTC'), [observer])
  const localNow = utcToZoned(sunUtc ?? Date.now(), timeZone)
  const date = localNow.date
  const nightDate = localNow.minutes < 360 ? addDays(localNow.date, -1) : localNow.date

  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(820)
  const [view, setView] = useState<View>(() => ({ center: (observer?.latitude ?? 0) >= 0 ? 180 : 0, span: 360 }))
  const [scale, setScale] = useState<Scale>('fit')
  const [options, setOptions] = useState(false)
  const selected = state.selectedAzimuth
  const drag = useRef<{ x: number; center: number; moved: boolean } | null>(null)

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => setWidth(Math.max(320, Math.round(el.clientWidth)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const sky = useMemo((): Sky | null => {
    if (!horizon || !observer) return null
    const { latitude, longitude } = observer
    const start = zonedToUtc(date, 0, timeZone)
    const end = zonedToUtc(addDays(date, 1), 0, timeZone)
    const sun = bodySky(horizon, (t) => sunPosition(t, latitude, longitude), date, timeZone, start, end, SUN_RADIUS)
    const moon = prefs.moon ? bodySky(horizon, (t) => moonPosition(t, latitude, longitude), date, timeZone, start, end, MOON_RADIUS) : null
    const milkyWay = prefs.milkyWay ? bodySky(horizon, (t) => galacticCorePosition(t, latitude, longitude), date, timeZone, start, end, 0) : null
    const day = sunDay(date, timeZone, latitude, longitude)
    return { start, end, sun, moon, milkyWay, sunrise: day.sunrise, sunset: day.sunset, moonPhase: moonPhase((start + end) / 2) }
  }, [horizon, observer, date, timeZone, prefs.moon, prefs.milkyWay])

  const milkyWayInstant = useMemo((): { arch: MilkyWayArchPoint[]; core: GalacticCoreState; targets: SkyTargetReading[] } | null => {
    if (!prefs.milkyWay || !observer || sunUtc === null) return null
    return {
      arch: milkyWayArch(sunUtc, observer.latitude, observer.longitude, 4),
      core: galacticCoreState(sunUtc, observer.latitude, observer.longitude),
      targets: skyTargetReadings(sunUtc, observer.latitude, observer.longitude).filter((t) => t.showOnHorizon)
    }
  }, [prefs.milkyWay, observer, sunUtc])

  const horizonAstro = useMemo((): AstroNight | null => {
    if (!prefs.milkyWay || !horizon || !observer) return null
    return astroNight(nightDate, timeZone, observer.latitude, observer.longitude, {
      minCoreAltitude: astroPrefs.minCoreAltitude,
      maxMoonIllumination: astroPrefs.allowLowMoon ? LOW_MOON_ILLUMINATION : 0,
      horizon,
      stepMinutes: 5
    })
  }, [prefs.milkyWay, horizon, observer, nightDate, timeZone, astroPrefs.minCoreAltitude, astroPrefs.allowLowMoon])

  const plotW = width - PAD.left - PAD.right
  const plotH = HEIGHT - PAD.top - PAD.bottom

  const frame = useMemo(() => {
    if (!horizon) return null
    const { center, span } = view
    const range = horizonRange(horizon, center, span)
    const low = Math.min(Number.isFinite(range.min) ? range.min : 0, 0)
    const high = Number.isFinite(range.max) ? range.max : 1
    let lo: number
    let hi: number
    if (scale === 'true') {
      // One degree is as tall as it is wide, as in a photograph.
      const total = plotH / (plotW / span)
      lo = Math.max(-90, low - Math.min(2, total * 0.12))
      hi = Math.min(90, lo + total)
    } else {
      const pad = Math.max(0.6, (high - low) * 0.22)
      lo = low - pad
      hi = Math.max(high + pad * 1.6, lo + 4)
    }
    const x = (az: number) => PAD.left + ((azDelta(az, center) + span / 2) / span) * plotW
    const y = (alt: number) => PAD.top + ((hi - alt) / (hi - lo)) * plotH
    const pxPerDegX = plotW / span
    const pxPerDegY = plotH / (hi - lo)
    return { lo, hi, x, y, pxPerDegX, pxPerDegY, exaggeration: pxPerDegY / pxPerDegX }
  }, [horizon, view, scale, plotW, plotH])

  // Skyline, grid and labels: everything that doesn't change while hovering.
  const terrain = useMemo(() => {
    if (!horizon || !frame) return null
    const { center, span } = view
    const n = horizon.altitude.length
    const step = horizon.step
    const left = center - span / 2
    const startIndex = sampleIndex(horizon, left)
    const offset0 = azDelta(startIndex * step, left)
    const count = Math.min(n, Math.ceil(span / step) + 2)
    const bins = ['', '', '', '']
    const binOf = (d: number) => (d < 4000 ? 0 : d < 15000 ? 1 : d < 50000 ? 2 : 3)
    let line = ''
    let area = ''
    let first: number | null = null
    let lastX = 0
    let prev: { x: number; y: number; bin: number } | null = null
    for (let k = 0; k <= count; k++) {
      const i = (startIndex + k) % n
      const alt = horizon.altitude[i]
      const px = PAD.left + ((offset0 + k * step) / span) * plotW
      if (!Number.isFinite(alt)) {
        prev = null
        continue
      }
      const py = frame.y(alt)
      const bin = binOf(horizon.distance[i])
      line += `${prev ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`
      if (first === null) {
        first = px
        area += `M${px.toFixed(1)},${HEIGHT - PAD.bottom}`
      }
      area += `L${px.toFixed(1)},${py.toFixed(1)}`
      lastX = px
      if (prev) bins[prev.bin] += `M${prev.x.toFixed(1)},${prev.y.toFixed(1)}L${px.toFixed(1)},${py.toFixed(1)}`
      prev = { x: px, y: py, bin }
    }
    if (first !== null) area += `L${lastX.toFixed(1)},${HEIGHT - PAD.bottom}Z`

    const altStep = niceStep(frame.hi - frame.lo, 5, [0.5, 1, 2, 5, 10, 15, 30, 45])
    const altTicks: number[] = []
    for (let a = Math.ceil(frame.lo / altStep) * altStep; a <= frame.hi; a += altStep) altTicks.push(Math.round(a * 10) / 10)
    const azStep = niceStep(span, Math.max(2, plotW / 60), [1, 2, 5, 10, 15, 30, 45, 90])
    const azTicks: number[] = []
    // The full circle's last tick would repeat its first.
    const end = left + span + (span >= 360 ? -1e-6 : 1e-6)
    for (let a = Math.ceil(left / azStep) * azStep; a <= end; a += azStep) azTicks.push(wrap360(a))
    return { line, area, bins, altTicks, azTicks }
  }, [horizon, frame, view, plotW])

  const peakLabels = useMemo(() => {
    if (!frame || !horizon) return []
    const placed: Array<{ peak: HorizonPeak; x: number; y: number; row: number; text: string }> = []
    const rows: Array<Array<[number, number]>> = [[], [], []]
    // What stands highest on the chart first: it has the least room above it.
    for (const peak of [...state.peaks].sort((a, b) => b.altitude - a.altitude)) {
      if (Math.abs(azDelta(peak.azimuth, view.center)) > view.span / 2) continue
      const x = frame.x(peak.azimuth)
      const y = frame.y(Math.max(peak.altitude, horizonAt(horizon, peak.azimuth)))
      const text = `${peak.name} ${formatElevation(peak.heightMsl, units)}`
      const w = text.length * 5.6 + 8
      for (let row = 0; row < rows.length; row++) {
        const ly = PAD.top + 10 + row * LABEL_ROW
        if (ly > y - 10) break
        const a = x - w / 2
        const b = x + w / 2
        if (a < PAD.left - 4 || b > width - PAD.right + 4) break
        if (rows[row].some(([p, q]) => a < q + 6 && b > p - 6)) continue
        rows[row].push([a, b])
        placed.push({ peak, x, y, row, text })
        break
      }
    }
    return placed
  }, [state.peaks, frame, horizon, view, units, width])

  // Non-passive, so the wheel zooms the chart instead of scrolling anything.
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const fx = Math.min(1, Math.max(0, (e.clientX - r.left - PAD.left) / plotW))
      setView((v) => {
        const span = Math.min(360, Math.max(MIN_SPAN, v.span * Math.exp(e.deltaY * 0.0015)))
        const at = v.center + (fx - 0.5) * v.span
        return { center: span >= 360 ? v.center : wrap360(at - (fx - 0.5) * span), span }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [plotW, horizon])

  const engine = getEngine()
  const hoverAz = state.hoverAzimuth
  const setSelected = (az: number | null) => {
    if (engine) engine.horizon.setSelected(az)
    else appState().patchHorizon({ selectedAzimuth: az })
  }
  const azAt = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect()
    return wrap360(view.center + ((clientX - r.left - PAD.left) / plotW - 0.5) * view.span)
  }

  /** The path point (sun or moon) under the pointer, if any. */
  const pathHit = (clientX: number, clientY: number): PathPoint | null => {
    if (!sky || !frame) return null
    const r = svgRef.current!.getBoundingClientRect()
    const px = clientX - r.left
    const py = clientY - r.top
    let best: PathPoint | null = null
    let bestD = HIT_PX
    for (const body of [sky.sun, sky.moon, sky.milkyWay]) {
      if (!body) continue
      for (const p of body.path) {
        if (Math.abs(azDelta(p.azimuth, view.center)) > view.span / 2) continue
        const d = Math.hypot(frame.x(p.azimuth) - px, frame.y(p.altitude) - py)
        if (d < bestD) {
          bestD = d
          best = p
        }
      }
    }
    return best
  }

  const zoomTo = (azimuth: number | null) => {
    if (azimuth === null) return
    setView({ center: wrap360(azimuth), span: CLOSE_UP })
    setSelected(wrap360(azimuth))
  }
  const firstRise = sky?.sun.day.events.find((e) => e.kind === 'rise') ?? null
  const lastSet = sky ? [...sky.sun.day.events].reverse().find((e) => e.kind === 'set') ?? null : null
  const fallbackAz = (utc: number | null) => (utc !== null && observer ? sunPosition(utc, observer.latitude, observer.longitude).azimuth : null)

  const lookAz = selected ?? hoverAz
  const look = () => {
    if (!horizon) return
    const az = lookAz ?? (sunUtc !== null && observer ? sunPosition(sunUtc, observer.latitude, observer.longitude).azimuth : view.center)
    void engine?.lookFromHorizon(az, Math.max(-10, Math.min(30, horizonAt(horizon, az) || 0)))
  }

  const alignFromHorizon = () => {
    if (!horizon || !observer) return
    const az = lookAz ?? view.center
    const i = sampleIndex(horizon, az)
    const alt = horizonAt(horizon, az)
    const dist = horizon.distance[i]
    const skyH = horizon.height[i]
    const eyeEllip = horizon.eye
    const groundEllip = eyeEllip - 1.7
    const peak = state.peaks.find((p) => Math.abs(azDelta(p.azimuth, az)) < 1.2)
    engine?.alignment.openFromHorizon(
      { longitude: observer.longitude, latitude: observer.latitude, groundHeight: groundEllip, eyeHeight: 1.7 },
      az,
      Number.isFinite(alt) ? alt : 0,
      dist > 10 && Number.isFinite(skyH) ? { distance: dist, height: skyH, label: peak?.name } : undefined
    )
  }

  const pickSkylineEvent = (utc: number, azimuth: number) => {
    const az = wrap360(azimuth)
    engine?.sun.setInstant(utc)
    setSelected(az)
    setView((v) => (v.span < 360 && Math.abs(azDelta(az, v.center)) > v.span / 2 ? { ...v, center: az } : v))
  }

  const loading = state.status === 'loading'
  const hover = hoverAz !== null && horizon ? hoverInfo(horizon, hoverAz, sky, state.geoid) : null
  const readoutAz = hoverAz ?? selected
  const readout = readoutAz !== null && horizon ? hoverInfo(horizon, readoutAz, sky, state.geoid) : null

  return (
    <div {...sheet} className="panel tool-panel horizon-panel" role="region" aria-label="Horizon">
      <div className="tool-head">
        <h2>Horizon</h2>
        <span className="tool-sub">
          {observer && (
            <span className="muted" title="Where the skyline is seen from: click the map to move it">
              From {formatLatLon(observer.latitude, observer.longitude, coordFormat)}
              {Number.isFinite(observer.eyeMsl) && `, ${formatElevation(observer.eyeMsl, units)}`}
            </span>
          )}
          {(loading || state.peakStatus === 'loading') && (
            <span className="muted" role="status">
              {loading ? `Loading terrain ${state.loaded}/${state.levels}…` : 'Naming peaks…'}
            </span>
          )}
        </span>
        <div className="segmented" role="group" aria-label="Zoom">
          <button className={view.span >= 360 ? 'active' : ''} aria-pressed={view.span >= 360} onClick={() => setView((v) => ({ center: v.center, span: 360 }))}>
            360°
          </button>
          <button disabled={!sky} onClick={() => zoomTo(firstRise?.azimuth ?? fallbackAz(sky?.sunrise ?? null))} title="Close-up on where the sun first clears the skyline">
            Sunrise
          </button>
          <button disabled={!sky} onClick={() => zoomTo(lastSet?.azimuth ?? fallbackAz(sky?.sunset ?? null))} title="Close-up on where the sun disappears behind the skyline">
            Sunset
          </button>
        </div>
        <button className="btn" disabled={!horizon} onClick={look} title="Stand there at eye level, facing the selected direction (or the sun)">
          <Icon name="person" size={14} /> Look
        </button>
        <button className="btn" disabled={!horizon} onClick={alignFromHorizon} title="Find dates when the sun or moon is in the selected direction">
          <Icon name="alignment" size={14} /> Align
        </button>
        <button className={`icon-btn ${options ? 'active' : ''}`} title="Options" aria-label="Options" aria-expanded={options} onClick={() => setOptions(!options)}>
          <Icon name="options" size={16} />
        </button>
        <button className="icon-btn" title="Close (H)" aria-label="Close horizon" onClick={() => engine?.horizon.close()}>
          <Icon name="close" size={15} />
        </button>
      </div>

      {options && (
        <div className="tool-options">
          <label className="switch">
            <input type="checkbox" checked={prefs.moon} onChange={(e) => patchSettings((d) => void (d.horizon.moon = e.target.checked))} />
            Moon
          </label>
          <label className="switch" title="Milky Way arch and core">
            <input type="checkbox" checked={prefs.milkyWay} onChange={(e) => patchSettings((d) => void (d.horizon.milkyWay = e.target.checked))} />
            Milky Way
          </label>
          <label className="switch" title="Names from OpenStreetMap">
            <input type="checkbox" checked={prefs.peakNames} onChange={(e) => patchSettings((d) => void (d.horizon.peakNames = e.target.checked))} />
            Peak names
          </label>
          <label className="switch" title="A degree as tall as it is wide, as in a photo. Off: the skyline is stretched to fill the chart.">
            <input type="checkbox" checked={scale === 'true'} onChange={(e) => setScale(e.target.checked ? 'true' : 'fit')} />
            True proportions
          </label>
        </div>
      )}

      {state.error && <div className="notice">{state.error}</div>}

      <div ref={wrapRef} className="horizon-chart-wrap">
        {!horizon && !state.error && <div className="muted horizon-empty">Loading terrain around the observer…</div>}
        {horizon && frame && terrain && (
          <svg
            ref={svgRef}
            className="horizon-chart"
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            role="img"
            aria-label="Skyline altitude by compass direction, with the sun, moon and Milky Way paths"
            tabIndex={0}
            data-arrow-keys=""
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { x: e.clientX, center: view.center, moved: false }
            }}
            onPointerMove={(e) => {
              const d = drag.current
              if (d) {
                const dx = e.clientX - d.x
                if (Math.abs(dx) > 3) d.moved = true
                // Dragging turns the panorama (at 360° too: it moves the seam).
                if (d.moved) setView((v) => ({ ...v, center: wrap360(d.center - (dx / plotW) * v.span) }))
              }
              engine?.horizon.setHover(azAt(e.clientX))
            }}
            onPointerUp={(e) => {
              const d = drag.current
              drag.current = null
              if (e.pointerType !== 'mouse') engine?.horizon.setHover(null)
              if (!d || d.moved) return
              const hit = pathHit(e.clientX, e.clientY)
              if (hit) engine?.sun.setInstant(hit.utc)
              else setSelected(azAt(e.clientX))
            }}
            onPointerCancel={() => {
              drag.current = null
              engine?.horizon.setHover(null)
            }}
            onPointerLeave={() => engine?.horizon.setHover(null)}
            onDoubleClick={() => setView((v) => ({ center: v.center, span: 360 }))}
            onKeyDown={(e) => {
              const stepDeg = e.shiftKey ? 10 : 1
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault()
                e.stopPropagation()
                const next = wrap360((selected ?? view.center) + (e.key === 'ArrowLeft' ? -stepDeg : stepDeg))
                setSelected(next)
                if (Math.abs(azDelta(next, view.center)) > view.span / 2) setView((v) => ({ ...v, center: next }))
              } else if (e.key === '+' || e.key === '=' || e.key === '-') {
                e.preventDefault()
                e.stopPropagation()
                const f = e.key === '-' ? 1.5 : 1 / 1.5
                setView((v) => ({ center: selected ?? v.center, span: Math.min(360, Math.max(MIN_SPAN, v.span * f)) }))
              }
            }}
          >
            <defs>
              <clipPath id="horizon-plot">
                <rect x={PAD.left} y={PAD.top} width={plotW} height={plotH} />
              </clipPath>
              <linearGradient id="horizon-ground" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--text)" stopOpacity="0.2" />
                <stop offset="1" stopColor="var(--text)" stopOpacity="0.07" />
              </linearGradient>
            </defs>

            {terrain.altTicks.map((a) => (
              <g key={`alt${a}`}>
                <line x1={PAD.left} x2={width - PAD.right} y1={frame.y(a)} y2={frame.y(a)} stroke="currentColor" strokeOpacity={a === 0 ? 0.28 : 0.07} strokeDasharray={a === 0 ? '4 3' : undefined} />
                <text x={PAD.left - 5} y={frame.y(a) + 3} textAnchor="end" fontSize="10" fill="var(--text-faint)">
                  {a}°
                </text>
              </g>
            ))}
            {terrain.azTicks.map((a) => {
              const x = frame.x(a)
              const cardinal = CARDINALS[Math.round(a) % 360]
              return (
                <g key={`az${a}`}>
                  <line x1={x} x2={x} y1={PAD.top} y2={HEIGHT - PAD.bottom} stroke="currentColor" strokeOpacity={cardinal ? 0.12 : 0.05} />
                  <text x={x} y={HEIGHT - 6} textAnchor="middle" fontSize="10" fontWeight={cardinal ? 600 : 400} fill={cardinal ? 'var(--text-muted)' : 'var(--text-faint)'}>
                    {cardinal ?? `${Math.round(a)}°`}
                  </text>
                </g>
              )
            })}

            <g clipPath="url(#horizon-plot)">
              <path d={terrain.area} fill="url(#horizon-ground)" />
              {/* Nearer ridges stronger, distant ones fainter: atmospheric perspective. */}
              {terrain.bins.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="var(--text)" strokeOpacity={[0.95, 0.75, 0.55, 0.4][i]} strokeWidth={1.4} strokeLinejoin="round" />
              ))}

              {milkyWayInstant && (
                <MilkyWayArchLayer arch={milkyWayInstant.arch} horizon={horizon} frame={frame} view={view} plotW={plotW} />
              )}
              {sky?.milkyWay && (
                <BodyLayer body={sky.milkyWay} horizon={horizon} frame={frame} view={view} plotW={plotW} color="var(--milky-way)" timeZone={timeZone} small />
              )}
              {sky?.moon && <BodyLayer body={sky.moon} horizon={horizon} frame={frame} view={view} plotW={plotW} color="var(--moon)" timeZone={timeZone} small />}
              {sky && <BodyLayer body={sky.sun} horizon={horizon} frame={frame} view={view} plotW={plotW} color="var(--sun)" timeZone={timeZone} />}
              {milkyWayInstant && (
                <CoreMarker pos={milkyWayInstant.core} frame={frame} view={view} color="var(--milky-way)" />
              )}
              {milkyWayInstant && (
                <HorizonSkyTargets targets={milkyWayInstant.targets} horizon={horizon} frame={frame} view={view} />
              )}
              {sky?.moon && sunUtc !== null && observer && sunUtc >= sky.start && sunUtc < sky.end && (
                <Disc pos={moonPosition(sunUtc, observer.latitude, observer.longitude)} radius={MOON_RADIUS} frame={frame} view={view} color="var(--moon)" />
              )}
              {sky && sunUtc !== null && observer && sunUtc >= sky.start && sunUtc < sky.end && (
                <Disc pos={sunPosition(sunUtc, observer.latitude, observer.longitude)} radius={SUN_RADIUS} frame={frame} view={view} color="var(--sun)" glow />
              )}

              {peakLabels.map(({ peak, x, y, row, text }) => {
                const ly = PAD.top + 10 + row * LABEL_ROW
                return (
                  <g key={peak.id} className="horizon-peak">
                    <line x1={x} x2={x} y1={ly + 3} y2={y - 3} stroke="var(--text-faint)" strokeOpacity="0.7" strokeWidth="0.8" />
                    <path d={`M${x - 3},${y - 1}L${x},${y - 6}L${x + 3},${y - 1}Z`} fill="var(--text-muted)" />
                    <text x={x} y={ly} textAnchor="middle" fontSize="10.5" fill="var(--text)" stroke="var(--panel-solid)" strokeWidth="3" paintOrder="stroke">
                      {text}
                    </text>
                  </g>
                )
              })}

              {selected !== null && Math.abs(azDelta(selected, view.center)) <= view.span / 2 && (
                <g pointerEvents="none">
                  <line x1={frame.x(selected)} x2={frame.x(selected)} y1={PAD.top} y2={HEIGHT - PAD.bottom} stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="3 3" />
                  {!hover && Number.isFinite(horizonAt(horizon, selected)) && (
                    <circle cx={frame.x(selected)} cy={frame.y(horizonAt(horizon, selected))} r="3.5" fill="#ffd54f" />
                  )}
                </g>
              )}
              {hover && (
                <g pointerEvents="none">
                  <line x1={frame.x(hover.azimuth)} x2={frame.x(hover.azimuth)} y1={PAD.top} y2={HEIGHT - PAD.bottom} stroke="#ffd54f" strokeWidth="1" />
                  {Number.isFinite(hover.altitude) && <circle cx={frame.x(hover.azimuth)} cy={frame.y(hover.altitude)} r="3.5" fill="#ffd54f" />}
                </g>
              )}
            </g>
            {scale === 'fit' && frame.exaggeration > 1.5 && (
              <text x={width - PAD.right - 2} y={PAD.top + 10} textAnchor="end" fontSize="10" fill="var(--text-faint)">
                vertical ×{frame.exaggeration < 10 ? frame.exaggeration.toFixed(1) : Math.round(frame.exaggeration)}
              </text>
            )}
          </svg>
        )}
      </div>

      {sky && horizon && (
        <div className="horizon-stats">
          <SunSummary sky={sky} timeZone={timeZone} onPick={pickSkylineEvent} />
          {sky.moon && <MoonSummary sky={sky} timeZone={timeZone} onPick={pickSkylineEvent} />}
          {sky.milkyWay && (
            <MilkyWaySummary
              body={sky.milkyWay}
              core={milkyWayInstant?.core ?? null}
              astro={horizonAstro}
              timeZone={timeZone}
              onPick={(utc) => engine?.sun.setInstant(utc)}
              onPickEvent={pickSkylineEvent}
            />
          )}
          {state.peakStatus === 'unavailable' && prefs.peakNames && <span className="faint">Peak names couldn’t be loaded. Check the connection.</span>}
          <span className="faint" title={timeZone}>
            {zoneAbbreviation(sky.start + 12 * 3600000, timeZone) || timeZone}
          </span>
          {readout && (
            <span className="horizon-hover">
              <span>
                {readout.azimuth.toFixed(1)}° {compassPoint(readout.azimuth)}
              </span>
              <span className="k">skyline</span>
              <span>{Number.isFinite(readout.altitude) ? `${readout.altitude >= 0 ? '+' : ''}${readout.altitude.toFixed(2)}°` : '—'}</span>
              {readout.distance > 0 && (
                <>
                  <span>{formatDistance(readout.distance, units)}</span>
                  <span>{formatElevation(readout.heightMsl, units)}</span>
                </>
              )}
              {readout.sunTime !== null && (
                <>
                  <span className="k">sun here</span>
                  <span>{clock(readout.sunTime, timeZone)}</span>
                </>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

interface Frame {
  lo: number
  hi: number
  x: (az: number) => number
  y: (alt: number) => number
  pxPerDegX: number
  pxPerDegY: number
}

function hoverInfo(h: Horizon, azimuth: number, sky: Sky | null, geoid: number) {
  const i = sampleIndex(h, azimuth)
  // When the sun passes this azimuth (above −2°), for "sun here at …".
  let sunTime: number | null = null
  if (sky) {
    const path = sky.sun.path
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1]
      const b = path[k]
      const da = azDelta(azimuth, a.azimuth)
      const db = azDelta(azimuth, b.azimuth)
      if (Math.abs(da - db) < 90 && Math.sign(da) !== Math.sign(db) && Math.max(a.altitude, b.altitude) > -2) {
        const t = da / (da - db)
        sunTime = a.utc + (b.utc - a.utc) * t
        break
      }
    }
  }
  return {
    azimuth,
    altitude: horizonAt(h, azimuth),
    distance: h.distance[i],
    heightMsl: h.height[i] - geoid,
    sunTime
  }
}

/** A body's path: solid above the skyline, dashed behind it, with hour marks and skyline events. */
function BodyLayer({
  body,
  horizon,
  frame,
  view,
  plotW,
  color,
  timeZone,
  small
}: {
  body: BodySky
  horizon: Horizon
  frame: Frame
  view: View
  plotW: number
  color: string
  timeZone: string
  small?: boolean
}) {
  const visibleIn = (p: { azimuth: number; altitude: number }) => Math.abs(azDelta(p.azimuth, view.center)) <= view.span / 2 + 2
  const below = frame.lo - 1
  const runs = pathRuns(
    body.path.filter((p) => p.altitude > below - 5),
    (p) => aboveSkyline(horizon, p, body.radius),
    (p) => frame.x(p.azimuth),
    (180 / view.span) * plotW
  )
  const d = (pts: PathPoint[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${frame.x(p.azimuth).toFixed(1)},${frame.y(p.altitude).toFixed(1)}`).join('')
  return (
    <g pointerEvents="none">
      {runs.map((r, i) => (
        <path
          key={i}
          d={d(r.points)}
          fill="none"
          stroke={color}
          strokeWidth={r.visible ? (small ? 1.6 : 2) : 1.2}
          strokeOpacity={r.visible ? 0.95 : 0.55}
          strokeDasharray={r.visible ? undefined : '3 3'}
        />
      ))}
      {body.hours
        .filter((p) => p.altitude > frame.lo && p.altitude < frame.hi && visibleIn(p))
        .map((p) => {
          const x = frame.x(p.azimuth)
          const y = frame.y(p.altitude)
          return (
            <g key={p.utc}>
              <circle cx={x} cy={y} r={small ? 2 : 2.6} fill={color} />
              <text x={x + 4} y={y - 4} fontSize={small ? 9 : 10} fill={color} stroke="var(--panel-solid)" strokeWidth="2.5" paintOrder="stroke">
                {p.label}
              </text>
            </g>
          )
        })}
      {body.day.events
        .filter((e) => visibleIn(e))
        .map((e) => {
          const x = frame.x(e.azimuth)
          const y = frame.y(e.altitude)
          const rise = e.kind === 'rise'
          // Rises are labeled to the left, sets to the right, unless that runs off the chart.
          const left = rise ? x - 50 > PAD.left : x + 50 > PAD.left + plotW
          return (
            <g key={`${e.kind}${e.utc}`}>
              <path d={`M${x},${y - 4}L${x + 4},${y}L${x},${y + 4}L${x - 4},${y}Z`} fill={color} stroke="var(--panel-solid)" strokeWidth="1" />
              <text
                x={x + (left ? -6 : 6)}
                y={y + 14}
                textAnchor={left ? 'end' : 'start'}
                fontSize="10"
                fontWeight="600"
                fill={color}
                stroke="var(--panel-solid)"
                strokeWidth="3"
                paintOrder="stroke"
              >
                {rise ? '↑' : '↓'} {clock(e.utc, timeZone)}
              </text>
            </g>
          )
        })}
    </g>
  )
}

/** The body at the current time, drawn at its true angular size (at least a few pixels). */
function Disc({ pos, radius, frame, view, color, glow }: { pos: { azimuth: number; altitude: number }; radius: number; frame: Frame; view: View; color: string; glow?: boolean }) {
  if (Math.abs(azDelta(pos.azimuth, view.center)) > view.span / 2 + 1) return null
  const cx = frame.x(pos.azimuth)
  const cy = frame.y(pos.altitude)
  const rx = Math.max(4, radius * frame.pxPerDegX)
  const ry = Math.max(4, radius * frame.pxPerDegY)
  return (
    <g pointerEvents="none">
      {glow && <ellipse cx={cx} cy={cy} rx={rx + 5} ry={ry + 5} fill={color} fillOpacity="0.22" />}
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={color} stroke="var(--panel-solid)" strokeWidth="1" />
    </g>
  )
}

function SkylineEventLinks({
  day,
  timeZone,
  className,
  onPick
}: {
  day: SkylineDay
  timeZone: string
  className?: string
  onPick: (utc: number, azimuth: number) => void
}) {
  if (day.events.length === 0) {
    return <span>{day.visibleAtStart ? 'above the skyline all day' : 'behind the skyline all day'}</span>
  }
  return (
    <span className="horizon-event-links">
      {day.events.map((e) => (
        <button
          key={`${e.kind}${e.utc}`}
          type="button"
          className={`time-link${className ? ` ${className}` : ''}`}
          title={`${e.kind === 'rise' ? 'Rises over' : 'Sets behind'} the skyline at ${clock(e.utc, timeZone)} (${e.azimuth.toFixed(1)}° ${compassPoint(e.azimuth)}). Click to jump to this time and mark its direction.`}
          onClick={() => onPick(e.utc, e.azimuth)}
        >
          {e.kind === 'rise' ? '↑' : '↓'} {clock(e.utc, timeZone)}
        </button>
      ))}
    </span>
  )
}

function SunSummary({ sky, timeZone, onPick }: { sky: Sky; timeZone: string; onPick: (utc: number, azimuth: number) => void }) {
  const { day } = sky.sun
  const first = day.events.find((e) => e.kind === 'rise')
  const last = [...day.events].reverse().find((e) => e.kind === 'set')
  const delta = (a: number | undefined, b: number | null) => {
    if (a === undefined || b === null) return null
    const m = Math.round((a - b) / 60000)
    return m === 0 ? null : `${m > 0 ? '+' : '−'}${formatDuration(Math.abs(m) * 60000)}`
  }
  const late = delta(first?.utc, sky.sunrise)
  const early = delta(last?.utc, sky.sunset)
  return (
    <span className="horizon-summary">
      <span className="dot" style={{ background: 'var(--sun)' }} />
      <span className="k" title="Sunrise and sunset over the skyline, not a flat horizon">Sun</span>
      <SkylineEventLinks day={day} timeZone={timeZone} onPick={onPick} />
      {(late || early) && (
        <span className="faint" title="Compared with sunrise and sunset over a flat horizon">
          {[late && `rise ${late}`, early && `set ${early}`].filter(Boolean).join(', ')}
        </span>
      )}
      {day.events.length > 0 && <span className="muted">{formatDuration(day.visibleMs)} of sun</span>}
    </span>
  )
}

function MoonSummary({ sky, timeZone, onPick }: { sky: Sky; timeZone: string; onPick: (utc: number, azimuth: number) => void }) {
  const phase = sky.moonPhase
  return (
    <span className="horizon-summary">
      <span className="dot" style={{ background: 'var(--moon)' }} />
      <span className="k">Moon</span>
      <span>
        {Math.round(phase.fraction * 100)}% lit
      </span>
      <SkylineEventLinks day={sky.moon!.day} timeZone={timeZone} className="moon" onPick={onPick} />
    </span>
  )
}

/** Milky Way arch (Galactic Plane b = 0°) at the current simulated instant: glowing above skyline, dashed behind terrain. */
function MilkyWayArchLayer({
  arch,
  horizon,
  frame,
  view,
  plotW
}: {
  arch: readonly MilkyWayArchPoint[]
  horizon: Horizon
  frame: Frame
  view: View
  plotW: number
}) {
  const below = frame.lo - 5
  const maxJump = (180 / view.span) * plotW
  const toPath = (pts: ReadonlyArray<{ azimuth: number; altitude: number }>) =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${frame.x(p.azimuth).toFixed(1)},${frame.y(p.altitude).toFixed(1)}`).join('')
  const asPathPoints = arch.filter((p) => p.altitude > below).map((p, idx) => ({ ...p, utc: idx }))
  const fullRuns = pathRuns(
    asPathPoints,
    (p) => aboveSkyline(horizon, p, 0),
    (p) => frame.x(p.azimuth),
    maxJump
  )
  const coreRuns = pathRuns(
    asPathPoints.filter((p) => p.isCoreRegion),
    (p) => aboveSkyline(horizon, p, 0),
    (p) => frame.x(p.azimuth),
    maxJump
  )
  return (
    <g pointerEvents="none" className="horizon-milky-way-arch">
      {fullRuns.map((r, i) =>
        r.points.length < 2 ? null : r.visible ? (
          <g key={`mw-full-${i}`}>
            <path d={toPath(r.points)} fill="none" stroke="var(--milky-way)" strokeWidth={10} strokeOpacity={0.13} strokeLinecap="round" strokeLinejoin="round" />
            <path d={toPath(r.points)} fill="none" stroke="var(--milky-way)" strokeWidth={1.3} strokeOpacity={0.45} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ) : (
          <path
            key={`mw-full-h-${i}`}
            d={toPath(r.points)}
            fill="none"
            stroke="var(--milky-way)"
            strokeWidth={1}
            strokeOpacity={0.22}
            strokeDasharray="2 4"
          />
        )
      )}
      {coreRuns.map((r, i) =>
        r.points.length < 2 || !r.visible ? null : (
          <g key={`mw-core-${i}`}>
            <path d={toPath(r.points)} fill="none" stroke="var(--milky-way)" strokeWidth={16} strokeOpacity={0.22} strokeLinecap="round" strokeLinejoin="round" />
            <path d={toPath(r.points)} fill="none" stroke="var(--milky-way)" strokeWidth={2.4} strokeOpacity={0.8} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        )
      )}
    </g>
  )
}

/** Galactic Center (Sgr A*) marker at the current simulated instant. */
function CoreMarker({ pos, frame, view, color }: { pos: { azimuth: number; altitude: number }; frame: Frame; view: View; color: string }) {
  if (Math.abs(azDelta(pos.azimuth, view.center)) > view.span / 2 + 1) return null
  const cx = frame.x(pos.azimuth)
  const cy = frame.y(pos.altitude)
  return (
    <g pointerEvents="none" className="horizon-core-marker">
      <circle cx={cx} cy={cy} r={8} fill={color} fillOpacity="0.22" />
      <path d={`M${cx},${cy - 5}L${cx + 5},${cy}L${cx},${cy + 5}L${cx - 5},${cy}Z`} fill={color} stroke="var(--panel-solid)" strokeWidth="1" />
    </g>
  )
}

/** Key night-sky landmarks (Orion, Andromeda, Pleiades, Crux, Polaris) at the simulated instant. */
function HorizonSkyTargets({
  targets,
  horizon,
  frame,
  view
}: {
  targets: readonly SkyTargetReading[]
  horizon: Horizon
  frame: Frame
  view: View
}) {
  return (
    <g pointerEvents="none" className="horizon-sky-targets">
      {targets.map((t) => {
        if (t.altitude < frame.lo || t.altitude > frame.hi) return null
        if (Math.abs(azDelta(t.azimuth, view.center)) > view.span / 2) return null
        const visible = aboveSkyline(horizon, t, 0)
        const cx = frame.x(t.azimuth)
        const cy = frame.y(t.altitude)
        return (
          <g key={t.id} opacity={visible ? 0.92 : 0.4}>
            <circle cx={cx} cy={cy} r={2.6} fill="#93c5fd" stroke="var(--panel-solid)" strokeWidth="1" />
            <text
              x={cx + 5}
              y={cy + 3}
              fontSize="9.5"
              fill="#bae6fd"
              stroke="var(--panel-solid)"
              strokeWidth="2.8"
              paintOrder="stroke"
            >
              {t.shortName}
            </text>
          </g>
        )
      })}
    </g>
  )
}

function MilkyWaySummary({
  body,
  core,
  astro,
  timeZone,
  onPick,
  onPickEvent
}: {
  body: BodySky
  core: GalacticCoreState | null
  astro: AstroNight | null
  timeZone: string
  onPick: (utc: number) => void
  onPickEvent: (utc: number, azimuth: number) => void
}) {
  const firstWin = astro?.coreDarkWindows[0] ?? null
  return (
    <span className="horizon-summary">
      <span className="dot" style={{ background: 'var(--milky-way)' }} />
      <span className="k">Milky Way core</span>
      <SkylineEventLinks day={body.day} timeZone={timeZone} className="mw" onPick={onPickEvent} />
      {core && (
        <span className="faint" title={`Milky Way arch apex ${core.archElevation.toFixed(0)}°, core tilt ${core.coreTilt.toFixed(0)}°`}>
          arch {Math.round(core.archElevation)}°
        </span>
      )}
      {firstWin && (
        <>
          <span className="k">dark</span>
          <button
            className="time-link mw"
            title="Dark sky with the core above the skyline. Click to go to its highest point."
            onClick={() => onPick(astro!.peakCore?.utc ?? firstWin.start)}
          >
            {clock(firstWin.start, timeZone)}–{clock(firstWin.end, timeZone)}
          </button>
        </>
      )}
    </span>
  )
}
