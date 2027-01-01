import type { ReactNode } from 'react'
import { MAX_EXAGGERATION, MIN_EXAGGERATION, NIGHT_SKY_BRIGHTNESS_RANGE } from '@shared/settings'
import type { Settings } from '@shared/types'
import { PATHS_MAX_AGL, pathsHeight } from '../lib/paths'
import { TREES_MAX_AGL, TREES_REACH } from '../engine/trees/TreeLayer'
import { formatDistance } from '../lib/units'
import { getEngine } from '../engine/instance'
import { resolveQuality } from '../engine/quality'
import { useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { LightPollutionOptions } from './LightPollution'
import { WeatherLayerOptions } from './WeatherLayer'
import { useSheet } from '../hooks/useSheets'

/** A layer's name with its switch; `children` (its options) show while it is on. */
function Toggle({
  label,
  keys,
  title,
  checked,
  disabled,
  onChange,
  onReach,
  children
}: {
  label: string
  keys?: string
  title?: string
  checked: boolean
  disabled?: boolean
  onChange: (draft: Settings, on: boolean) => void
  /** The pointer or the keyboard got to the switch: it may be used next. */
  onReach?: () => void
  children?: ReactNode
}) {
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <>
      <label className="switch toggle-row" title={title} onPointerEnter={onReach} onFocus={onReach}>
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
  const tilesetReady = useAppStore((st) => st.tilesetReady)
  const disable3dTiles = useAppStore((st) => st.disable3dTiles)
  const terrainShadows = useAppStore((st) => st.terrainShadows)
  const trees = useAppStore((st) => st.trees)
  const pathsTooHigh = useAppStore((st) => (pathsHeight(st.camera, st.target) ?? 0) > PATHS_MAX_AGL)
  const patch = useAppStore((st) => st.patchSettings)
  const togglePanel = useAppStore((st) => st.togglePanel)
  if (!open) return null
  const simulated = s.lighting === 'sun'

  const resolvedDetailDistance = resolveQuality(s.quality.preset, s.quality.overrides).detailShadowDistance
  const detailShadowsReason = !tilesetReady
    ? disable3dTiles
      ? 'Photorealistic 3D Tiles are disabled in this session.'
      : 'Requires Photorealistic 3D Tiles (wait for 3D tiles to load or add a Cesium ion token).'
    : resolvedDetailDistance <= 0
      ? `Off at ${s.quality.preset} quality — raise Quality or detail shadow distance in Settings.`
      : null

  const arrows = [
    [
      'Sun',
      'showSunIndicator',
      !simulated,
      !simulated ? 'Sun direction line requires “Sunlight for the time of day”' : 'A line on the map toward the sun'
    ],
    ['Moon', 'showMoonIndicator', false, 'A line on the map toward the moon'],
    ['Milky Way', 'showMilkyWayIndicator', false, 'A line on the map toward the Milky Way core']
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
            checked={s.placeLabels}
            onChange={(d, on) => void (d.placeLabels = on)}
          />
          <Toggle label="Saved locations and compositions" checked={s.showLocationMarkers} onChange={(d, on) => void (d.showLocationMarkers = on)} />
          <Toggle
            label="Trees where the 3D view is flat"
            title="Rough shapes from Meta and WRI’s worldwide tree heights and, in Tyrol, the state’s laser scan, which also has buildings. Sends the area around the camera to their servers."
            checked={s.trees}
            onChange={(d, on) => void (d.trees = on)}
          >
            <div className="hint">
              {trees === 'no-terrain'
                ? 'Trees need terrain heights: add a Cesium ion token in Settings.'
                : s.verticalExaggeration !== 1
                  ? 'Hidden while heights are exaggerated.'
                  : trees === 'far'
                    ? `Shows within ${formatDistance(TREES_REACH, s.units)} of the camera, once it is less than ${formatDistance(TREES_MAX_AGL, s.units)} above the ground.`
                    : trees === 'unavailable'
                      ? 'Some tree heights couldn’t be loaded, so trees may be missing. Trying again shortly.'
                      : 'Heights are estimates, and single trees or new growth can be missing. A clear view here may not be clear on site.'}
            </div>
          </Toggle>
          <Toggle
            label="Footpaths and tracks"
            title="From OpenStreetMap, around what the camera looks at: farther out the higher it is. Fainter where trees hide them."
            checked={s.paths}
            onChange={(d, on) => void (d.paths = on)}
          >
            <div className="hint">
              {s.verticalExaggeration !== 1
                ? 'Hidden while heights are exaggerated.'
                : pathsTooHigh
                  ? `Shows once the camera is less than ${formatDistance(PATHS_MAX_AGL, s.units)} above the ground.`
                  : 'Orange: footpaths. Pale: forest and farm tracks. They can be some meters off the photo, and not every path is mapped.'}
            </div>
          </Toggle>
          <Toggle label="Light pollution" keys="K" checked={s.lightPollution.enabled} onChange={(d, on) => void (d.lightPollution.enabled = on)}>
            <LightPollutionOptions />
          </Toggle>
          <Toggle
            label="Weather forecast"
            title="Forecast clouds or rain at the time of the slider. Loads the area in view from Open-Meteo’s public files."
            checked={s.weatherLayer.enabled}
            onChange={(d, on) => void (d.weatherLayer.enabled = on)}
            onReach={() => getEngine()?.weather.prepare()}
          >
            <WeatherLayerOptions />
          </Toggle>
        </div>

        <div className="section">
          <h3>Light</h3>
          <Toggle label="Sunlight for the time of day" checked={simulated} onChange={(d, on) => void (d.lighting = on ? 'sun' : 'flat')} />
          <Toggle
            label="Light on slopes"
            title={
              !simulated
                ? 'Requires “Sunlight for the time of day”'
                : s.lightPollution.enabled
                  ? 'Hidden while light pollution shows'
                  : 'Slopes facing the sun glow and those turned away darken, with a warmer color for a low sun'
            }
            checked={s.lightPreview !== 'off'}
            disabled={!simulated || s.lightPollution.enabled}
            onChange={(d, on) => void (d.lightPreview = on ? 'photo' : 'off')}
          >
            <div className="pill-row" role="group" aria-label="Light on slopes">
              {(['photo', 'clay'] as const).map((mode) => (
                <button
                  key={mode}
                  className={`pill ${s.lightPreview === mode ? 'active' : ''}`}
                  aria-pressed={s.lightPreview === mode}
                  title={mode === 'clay' ? 'Plain gray surfaces: shows only the shape of the light' : 'On the photorealistic surface'}
                  onClick={() => patch((d) => void (d.lightPreview = mode))}
                >
                  {mode === 'clay' ? 'Plain clay' : 'On the photo'}
                </button>
              ))}
            </div>
            <div className="hint">
              A preview, not a forecast of colors.
              {s.lightPreview === 'photo' && tilesetReady && ' The photos already contain the light they were taken in; clay leaves that out.'}
            </div>
          </Toggle>
          <Toggle
            label="Shadows"
            title={simulated ? SHADOW_NOTES[terrainShadows] : 'Requires “Sunlight for the time of day”'}
            checked={s.shadows}
            disabled={!simulated}
            onChange={(d, on) => void (d.shadows = on)}
          />
          {simulated && s.shadows && (
            <>
              <Toggle
                label="Shadows of buildings and trees"
                title={detailShadowsReason ?? 'Close to the camera, with the photorealistic 3D view'}
                checked={s.detailShadows}
                disabled={!!detailShadowsReason}
                onChange={(d, on) => void (d.detailShadows = on)}
              />
              {detailShadowsReason && <div className="hint">{detailShadowsReason}</div>}
              {terrainShadows !== 'ready' && <div className="hint">{SHADOW_NOTES[terrainShadows]}</div>}
            </>
          )}
        </div>

        <div className="section">
          <h3>Night sky</h3>
          <Toggle
            label="Stars and Milky Way"
            title={
              simulated
                ? 'Gaia DR2 Milky Way, over 5,000 Hipparcos stars and the planets, placed for the simulated time. Visible after sunset.'
                : 'Requires “Sunlight for the time of day”'
            }
            checked={s.nightSky.enabled}
            disabled={!simulated}
            onChange={(d, on) => void (d.nightSky.enabled = on)}
          />
          {s.nightSky.enabled && (
            <>
              <Toggle
                label="Constellations"
                title={simulated ? undefined : 'Requires “Sunlight for the time of day”'}
                checked={s.nightSky.constellations}
                disabled={!simulated}
                onChange={(d, on) => void (d.nightSky.constellations = on)}
              />
              <Toggle
                label="Star and planet names"
                title={simulated ? undefined : 'Requires “Sunlight for the time of day”'}
                checked={s.nightSky.labels}
                disabled={!simulated}
                onChange={(d, on) => void (d.nightSky.labels = on)}
              />
            </>
          )}
          <Toggle
            label="Moon label"
            title={simulated ? undefined : 'Requires “Sunlight for the time of day”'}
            checked={s.nightSky.moonLabel}
            disabled={!simulated}
            onChange={(d, on) => void (d.nightSky.moonLabel = on)}
          />
          {s.nightSky.enabled && (
            <label className="slider-row" title={simulated ? undefined : 'Requires “Sunlight for the time of day”'}>
              <span>Brightness</span>
              <input
                type="range"
                min={NIGHT_SKY_BRIGHTNESS_RANGE.min}
                max={NIGHT_SKY_BRIGHTNESS_RANGE.max}
                step={0.05}
                value={s.nightSky.brightness}
                disabled={!simulated}
                aria-label="Night sky brightness"
                onChange={(e) => patch((d) => void (d.nightSky.brightness = Number(e.target.value)))}
              />
              <span className="value">{s.nightSky.brightness.toFixed(2)}×</span>
            </label>
          )}
          {!simulated && <div className="hint">Turn on “Sunlight for the time of day” to see the night sky and labels.</div>}
        </div>

        <div className="section">
          <h3>Direction lines</h3>
          <div className="pill-row" role="group" aria-label="Direction lines">
            {arrows.map(([label, key, disabled, title]) => (
              <button
                key={key}
                className={`pill ${s[key] ? 'active' : ''}`}
                aria-pressed={s[key]}
                disabled={disabled}
                title={title}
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
