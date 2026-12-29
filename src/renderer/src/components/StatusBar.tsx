import { formatLatitude, formatLongitude } from '@shared/coords'
import { formatAltitude, formatElevation } from '../lib/units'
import { useAppStore } from '../store/appStore'
import { Credits } from './Credits'

/** The place under the cursor, the camera's height, the scale, and the map data credits. */
export function StatusBar({ creditRef }: { creditRef: (el: HTMLDivElement | null) => void }) {
  const cursor = useAppStore((s) => s.cursor)
  const camera = useAppStore((s) => s.camera)
  const scale = useAppStore((s) => s.scale)
  const units = useAppStore((s) => s.settings.units)
  const format = useAppStore((s) => s.settings.coordFormat)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const toggleFormat = () => patchSettings((d) => void (d.coordFormat = d.coordFormat === 'decimal' ? 'dms' : 'decimal'))
  const toggleUnits = () => patchSettings((d) => void (d.units = d.units === 'metric' ? 'imperial' : 'metric'))
  const agl = camera?.heightAgl ?? null

  return (
    <div className="panel statusbar">
      <div className="readouts" role="status">
        {cursor && (
          <span className="item cursor-item">
            <span className="clickable" title="Position under the cursor. Click to switch between decimal degrees and DMS" onClick={toggleFormat}>
              {formatLatitude(cursor.latitude, format)}, {formatLongitude(cursor.longitude, format)}
            </span>
            <span className="clickable" title="Elevation under the cursor, above sea level. Click to switch units" onClick={toggleUnits}>
              {formatElevation(cursor.elevation, units)}
            </span>
          </span>
        )}
        {camera && (
          <span
            className="item clickable"
            title={`Camera: ${formatAltitude(camera.heightMsl, units)} above sea level${agl === null ? '' : `, ${formatAltitude(agl, units)} above the ground`}. Click to switch units`}
            onClick={toggleUnits}
          >
            <span className="k">Camera</span>
            {agl === null ? `${formatAltitude(camera.heightMsl, units)} above sea level` : `${formatAltitude(agl, units)} above ground`}
          </span>
        )}
        {scale && (
          <span className="scalebar" title="Scale at the bottom of the view">
            <span className="bar" style={{ width: Math.round(scale.pixels) }} />
            <span>{scale.label}</span>
          </span>
        )}
      </div>
      <Credits creditRef={creditRef} />
    </div>
  )
}
