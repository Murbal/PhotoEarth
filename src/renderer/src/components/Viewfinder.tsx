import { useEffect, useRef, useState } from 'react'
import { SENSOR_SIZE_RANGE } from '@shared/settings'
import type { CompositionGuide, FrameAspect, SensorId, ViewfinderSettings } from '@shared/types'
import {
  ASPECTS,
  FOCAL_MAX,
  FOCAL_MIN,
  FOCAL_PRESETS,
  FRAME_INSET,
  GUIDES,
  SENSORS,
  clampFocal,
  fitFrame,
  focalToSlider,
  formatFocal,
  guideLines,
  lensView,
  sliderToFocal,
  type LensView
} from '../lib/lens'
import { shortcutLabel } from '../lib/platform'
import { captureViewfinderShot } from '../lib/shots'
import { compassPoint } from '../lib/units'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { useSheet } from '../hooks/useSheets'

function useViewportSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

/**
 * The crop frame: the window outside it dimmed, plus composition guides. Purely visual
 * (pointer-events: none), so every navigation gesture still reaches the map. The engine's
 * Viewfinder sizes the field of view for the same rectangle (`fitFrame` with FRAME_INSET).
 */
export function ViewfinderFrame() {
  const on = useAppStore((s) => s.viewfinder)
  const settings = useAppStore((s) => s.settings.viewfinder)
  const shutterFlash = useAppStore((s) => s.shutterFlash)
  const initialFlash = useRef(shutterFlash)
  const { width, height } = useViewportSize()
  if (!on || width === 0 || height === 0) return null
  const lens = lensView(settings)
  const f = fitFrame(width, height, lens.ratio, FRAME_INSET)
  const lines = guideLines(settings.guide)
  const corner = Math.min(22, f.width / 6, f.height / 6)
  const px = (t: number, size: number, offset: number) => offset + t * size
  return (
    <svg className="viewfinder" width={width} height={height} aria-hidden="true" data-frame={`${f.x} ${f.y} ${f.width} ${f.height}`}>
      <path
        className="vf-mask"
        fillRule="evenodd"
        d={`M0 0H${width}V${height}H0Z M${f.x} ${f.y}v${f.height}h${f.width}v${-f.height}Z`}
      />
      {shutterFlash > initialFlash.current && <rect key={shutterFlash} className="vf-flash" x={f.x} y={f.y} width={f.width} height={f.height} />}
      {lines.map(([x1, y1, x2, y2], i) => {
        const p = { x1: px(x1, f.width, f.x), y1: px(y1, f.height, f.y), x2: px(x2, f.width, f.x), y2: px(y2, f.height, f.y) }
        return (
          <g key={i}>
            <line className="vf-guide-shadow" {...p} />
            <line className="vf-guide" {...p} />
          </g>
        )
      })}
      <rect className="vf-frame" x={f.x} y={f.y} width={f.width} height={f.height} />
      <path
        className="vf-corners"
        d={[
          `M${f.x} ${f.y + corner}V${f.y}H${f.x + corner}`,
          `M${f.x + f.width - corner} ${f.y}H${f.x + f.width}V${f.y + corner}`,
          `M${f.x + f.width} ${f.y + f.height - corner}V${f.y + f.height}H${f.x + f.width - corner}`,
          `M${f.x + corner} ${f.y + f.height}H${f.x}V${f.y + f.height - corner}`
        ].join(' ')}
      />
    </svg>
  )
}

/** "50 mm · FF · 3:2 · 39.6° × 27.0°" */
export function lensSummary(settings: ViewfinderSettings, lens: LensView = lensView(settings)): string {
  const aspect = settings.aspect === 'native' ? nativeRatioLabel(lens) : settings.aspect
  const oriented = settings.portrait ? aspect.split(':').reverse().join(':') : aspect
  const eq = lens.sensor.equivalentFocal ? ' eq.' : ''
  return `${formatFocal(settings.focalLength)}${eq} · ${lens.sensor.short} · ${oriented} · ${lens.horizontal.toFixed(1)}° × ${lens.vertical.toFixed(1)}°`
}

/** The sensor's own ratio as a familiar label when it is one (3:2, 4:3), else decimal. */
function nativeRatioLabel(lens: LensView): string {
  const r = lens.sensor.width / lens.sensor.height
  for (const a of ASPECTS) if (a.ratio !== null && Math.abs(a.ratio - r) < 0.02) return a.id
  return `${r.toFixed(2)}:1`
}

/** A number field that only commits valid values (typing "2" on the way to "200" is fine). */
function NumberField({
  value,
  min,
  max,
  step = 1,
  label,
  width,
  onCommit
}: {
  value: number
  min: number
  max: number
  step?: number
  label: string
  width: number
  onCommit: (v: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = (text: string) => {
    const v = Number(text.replace(',', '.'))
    if (text.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) onCommit(v)
  }
  return (
    <input
      className="input"
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      aria-label={label}
      value={draft ?? String(Math.round(value * 10) / 10)}
      style={{ width }}
      onFocus={(e) => setDraft(e.target.value)}
      onChange={(e) => {
        setDraft(e.target.value)
        commit(e.target.value)
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(null)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}

/** Lens controls and the readout, in the bottom stack while viewfinder mode is on. */
export function ViewfinderPanel() {
  const sheet = useSheet('viewfinder')
  const on = useAppStore((s) => s.viewfinder)
  const settings = useAppStore((s) => s.settings.viewfinder)
  const showCore = useAppStore((s) => s.settings.showMilkyWayIndicator)
  const milkyWay = useAppStore((s) => s.milkyWay)
  const heading = useAppStore((s) => s.camera?.heading ?? null)
  const pitch = useAppStore((s) => s.camera?.pitch ?? null)
  const shotCount = useAppStore((s) => s.shots.length)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const set = useAppStore((s) => s.set)
  const [options, setOptions] = useState(false)
  const [capturing, setCapturing] = useState(false)
  if (!on) return null

  const capture = () => {
    if (capturing) return
    setCapturing(true)
    void captureViewfinderShot().finally(() => setCapturing(false))
  }

  const lens = lensView(settings)
  const patch = (fn: (v: ViewfinderSettings) => void) => patchSettings((d) => fn(d.viewfinder))
  const setFocal = (mm: number) => patch((v) => void (v.focalLength = clampFocal(mm)))
  const bearing = heading === null ? null : ((heading % 360) + 360) % 360
  const equivalentNote = lens.sensor.equivalentFocal
    ? `real ${lens.focal.toFixed(1)} mm`
    : Math.abs(lens.crop - 1) > 0.01
      ? `35 mm eq. ${Math.round(lens.equivalent)} mm`
      : null

  return (
    <div {...sheet} className="panel tool-panel" role="region" aria-label="Viewfinder">
      <div className="tool-head">
        <h2>Viewfinder</h2>
        <span className="tool-sub">
          <span title={`Angle of view, diagonal ${lens.diagonal.toFixed(1)}°. ${lens.sensor.label}, crop factor ${lens.crop.toFixed(2)}`}>
            {lens.horizontal.toFixed(1)}° × {lens.vertical.toFixed(1)}°
          </span>
          {bearing !== null && pitch !== null && (
            <span className="muted" title="Where the lens points: compass bearing (true north) and tilt above or below the horizon">
              Facing {bearing.toFixed(1)}° {compassPoint(bearing)}, tilted {pitch > 0 ? '+' : pitch < 0 ? '−' : ''}
              {Math.abs(pitch).toFixed(1)}°
            </span>
          )}
          {showCore && milkyWay && (
            <span style={{ color: 'var(--milky-way)' }} title="Direction and height of the Milky Way core">
              Core {milkyWay.azimuth.toFixed(1)}° {compassPoint(milkyWay.azimuth)}, {milkyWay.altitude >= 0 ? '+' : '−'}
              {Math.abs(milkyWay.altitude).toFixed(1)}°
            </span>
          )}
        </span>
        {shotCount > 0 && (
          <button className="btn" title={`Compare your captured compositions (${shortcutLabel('Shift+C')})`} onClick={() => set({ compositionsOpen: true })}>
            <Icon name="compare" size={14} /> Compare {shotCount}
          </button>
        )}
        <button className="btn primary" disabled={capturing} title="Save an image of the frame and its exact view (C)" onClick={capture}>
          <Icon name="camera" size={14} /> {capturing ? 'Saving…' : 'Capture'}
        </button>
        <button className={`icon-btn ${options ? 'active' : ''}`} title="Sensor, frame and guides" aria-label="Options" aria-expanded={options} onClick={() => setOptions(!options)}>
          <Icon name="options" size={16} />
        </button>
        <button className="icon-btn" title="Close (V)" aria-label="Close viewfinder" onClick={() => set({ viewfinder: false })}>
          <Icon name="close" size={15} />
        </button>
      </div>

      <div className="vf-lens">
        <label className="vf-focal" title={`Focal length${equivalentNote ? ` (${equivalentNote})` : ''}`}>
          <NumberField label="Focal length in mm" value={settings.focalLength} min={FOCAL_MIN} max={FOCAL_MAX} width={52} onCommit={setFocal} />
          mm
        </label>
        <div className="vf-scale">
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            aria-label="Focal length (logarithmic)"
            aria-valuetext={formatFocal(settings.focalLength)}
            value={focalToSlider(settings.focalLength)}
            onChange={(e) => setFocal(sliderToFocal(Number(e.target.value)))}
          />
          <div className="vf-presets" role="group" aria-label="Focal length presets">
            {FOCAL_PRESETS.map((mm) => (
              <button
                key={mm}
                className={Math.abs(settings.focalLength - mm) < 0.5 ? 'active' : ''}
                aria-pressed={Math.abs(settings.focalLength - mm) < 0.5}
                // On the slider's own scale: its thumb is 14px wide and stays inside the track.
                style={{ left: `calc(7px + (100% - 14px) * ${focalToSlider(mm).toFixed(4)})` }}
                onClick={() => setFocal(mm)}
              >
                {mm}
              </button>
            ))}
          </div>
        </div>
        <div className="segmented" role="group" aria-label="Orientation">
          <button className={!settings.portrait ? 'active' : ''} aria-pressed={!settings.portrait} title="Landscape" aria-label="Landscape" onClick={() => patch((v) => void (v.portrait = false))}>
            <span className="orient" aria-hidden="true" />
          </button>
          <button className={settings.portrait ? 'active' : ''} aria-pressed={settings.portrait} title="Portrait" aria-label="Portrait" onClick={() => patch((v) => void (v.portrait = true))}>
            <span className="orient portrait" aria-hidden="true" />
          </button>
        </div>
      </div>

      {options && (
        <div className="tool-options">
          <label className="field-inline">
            <span className="muted">Sensor</span>
            <select className="input" value={settings.sensor} onChange={(e) => patch((v) => void (v.sensor = e.target.value as SensorId))} style={{ width: 200 }}>
              {SENSORS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {settings.sensor === 'custom' && (
            <span className="field-inline">
              <NumberField
                label="Custom sensor width in mm"
                value={settings.customSensor.width}
                min={SENSOR_SIZE_RANGE.min}
                max={SENSOR_SIZE_RANGE.max}
                step={0.1}
                width={62}
                onCommit={(w) => patch((v) => void (v.customSensor.width = w))}
              />
              <span className="muted">×</span>
              <NumberField
                label="Custom sensor height in mm"
                value={settings.customSensor.height}
                min={SENSOR_SIZE_RANGE.min}
                max={SENSOR_SIZE_RANGE.max}
                step={0.1}
                width={62}
                onCommit={(h) => patch((v) => void (v.customSensor.height = h))}
              />
              <span className="muted">mm</span>
            </span>
          )}
          <label className="field-inline">
            <span className="muted">Frame</span>
            <select className="input" value={settings.aspect} onChange={(e) => patch((v) => void (v.aspect = e.target.value as FrameAspect))}>
              {ASPECTS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id === 'native' ? `Sensor (${nativeRatioLabel(lens)})` : a.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field-inline">
            <span className="muted">Guides</span>
            <select className="input" value={settings.guide} onChange={(e) => patch((v) => void (v.guide = e.target.value as CompositionGuide))}>
              {GUIDES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  )
}
