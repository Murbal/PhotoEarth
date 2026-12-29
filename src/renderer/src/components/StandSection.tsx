import { getEngine } from '../engine/instance'
import { skyBand, geometricAltitude, type SkyBand } from '../lib/sun'
import { moonPhase } from '../lib/moon'
import { formatClock, localMinutesOf, zoneAbbreviation, zonedToUtc } from '../lib/time'
import { compassPoint, formatDistance, formatElevation } from '../lib/units'
import { appState, useAppStore } from '../store/appStore'
import { Icon } from './Icon'

const DISTANCES = [0, 500, 1000, 2000, 5000] as const

/** Shot alignment's "Where to stand": the date is given, the camera spot is the answer. */
export function StandSection({ skyLabels }: { skyLabels: Record<SkyBand, string> }) {
  const stand = useAppStore((s) => s.alignment.stand)
  const subject = useAppStore((s) => s.alignment.subject)
  const camera = useAppStore((s) => s.alignment.camera)
  const date = useAppStore((s) => s.sim.date)
  const units = useAppStore((s) => s.settings.units)
  const hasIon = useAppStore((s) => !!s.keys.cesiumIonToken)
  const patch = useAppStore((s) => s.patchStand)
  const patchSim = useAppStore((s) => s.patchSim)
  const engine = getEngine()
  const body = stand.body

  const noon = zonedToUtc(date, 720, stand.timeZone)
  return (
    <div className="section">
      <div className="align-find">
        <h3>Where to stand</h3>
        {stand.on && stand.status === 'ready' && stand.spots.length > 0 && <span className="muted">times in {zoneAbbreviation(noon, stand.timeZone) || stand.timeZone}</span>}
        <button
          className={`btn ${stand.on ? 'active' : ''}`}
          aria-pressed={stand.on}
          title="Find the spots from which the sun or moon is right behind the subject on a date"
          onClick={() => {
            if (stand.on) patch({ on: false })
            else engine?.openStandFinder()
          }}
        >
          {stand.on ? 'On' : 'Find spots'}
        </button>
      </div>
      {stand.on && (
        <>
          <div className="align-filters">
            <div className="segmented" role="group" aria-label="Behind the subject">
              {(['sun', 'moon'] as const).map((b) => (
                <button key={b} className={body === b ? 'active' : ''} aria-pressed={body === b} onClick={() => patch({ body: b })}>
                  {b === 'sun' ? 'Sun' : 'Moon'}
                </button>
              ))}
            </div>
            <input
              className="input grow"
              type="date"
              aria-label="Date"
              value={date}
              onChange={(e) => /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && patchSim({ date: e.target.value })}
            />
            <select
              className="input"
              aria-label="Distance from the subject"
              title="The farther away you stand, the larger the disc against the subject"
              value={stand.minDistance}
              onChange={(e) => patch({ minDistance: Number(e.target.value) })}
            >
              {DISTANCES.map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? 'Any distance' : `Over ${formatDistance(d, units)}`}
                </option>
              ))}
            </select>
          </div>
          {!subject ? (
            <div className="muted align-empty">Pick a subject first.</div>
          ) : stand.status === 'loading' ? (
            <div className="muted align-empty" role="status">
              Searching the terrain around the subject…
            </div>
          ) : stand.status === 'error' ? (
            <div className="error align-empty">
              {stand.error}{' '}
              {!hasIon && (
                <button className="link-btn" onClick={() => appState().set({ settingsOpen: true })}>
                  Settings
                </button>
              )}
            </div>
          ) : stand.spots.length === 0 ? (
            <div className="muted align-empty" role="status">
              No spot within 15 km has a clear view of the {body} behind this subject on this date. Try another date{stand.minDistance > 0 ? ' or a shorter distance' : ''}.
            </div>
          ) : (
            <>
              <div className="muted align-empty">
                {body === 'moon' && `Moon ${Math.round(moonPhase(noon).fraction * 100)}% lit. `}
                Checked against bare terrain: trees and buildings may still be in the way.
              </div>
              <div className="align-results stand-results" role="list" aria-label="Spots to stand">
                {stand.spots.map((s) => {
                  const time = formatClock(localMinutesOf(s.utc, stand.timeZone))
                  const active = !!camera && Math.abs(camera.longitude - s.longitude) < 1e-7 && Math.abs(camera.latitude - s.latitude) < 1e-7
                  return (
                    <div key={`${s.utc}-${Math.round(s.distance)}`} className={`align-result ${active ? 'active' : ''}`} role="listitem">
                      <button
                        className="align-result-main"
                        title={`Put the camera here and set the time to ${time}. Lined up within about ${formatElevation(s.discM / 2, units)} to either side and ${formatDistance(s.alongM, units)} nearer or farther.`}
                        onClick={() => engine?.useStandSpot(s)}
                      >
                        <span className="align-result-info">
                          <span className="align-result-top">
                            <span className="align-result-date">
                              {formatDistance(s.distance, units)} {compassPoint((s.azimuth + 180) % 360)} of it
                            </span>
                            <span className="align-result-time">{time}</span>
                          </span>
                          <span className="align-result-sub muted">
                            <span>
                              {body === 'sun' ? 'Sun' : 'Moon'} {formatElevation(s.discM, units)} wide there
                            </span>
                            <span>{skyLabels[skyBand(geometricAltitude(s.utc, s.latitude, s.longitude))]}</span>
                          </span>
                        </span>
                      </button>
                      <button className="icon-btn small align-result-look" title="Stand here and look at the subject" aria-label={`Look from the ${time} spot`} onClick={() => engine?.useStandSpot(s, true)}>
                        <Icon name="person" size={13} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
