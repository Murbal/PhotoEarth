import { useAppStore } from '../store/appStore'

/** The trails' opacity, under their switch in the Layers panel. */
export function HikingTrailsOptions() {
  const opacity = useAppStore((s) => s.settings.hikingTrails.opacity)
  const patch = useAppStore((s) => s.patchSettings)
  return (
    <>
      <label className="slider-row">
        <span>Opacity</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={opacity}
          aria-label="Hiking trails opacity"
          onChange={(e) => patch((d) => void (d.hikingTrails.opacity = Number(e.target.value)))}
        />
        <span className="value">{Math.round(opacity * 100)}%</span>
      </label>
      <div className="hint">
        Marked routes from OpenStreetMap; far away they fade out. May be incomplete or closed, so check locally before you go.{' '}
        <a href="https://hiking.waymarkedtrails.org" target="_blank" rel="noreferrer">
          About the routes
        </a>
      </div>
    </>
  )
}
