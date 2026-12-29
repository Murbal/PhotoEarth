import { useRef, useState } from 'react'
import { HOME_RANGE_FLEXIBLE, HOME_RANGE_MINUTES, HOME_RANGE_MODES, HOME_RANGE_WALKS } from '@shared/settings'
import type { HomeRangeSettings } from '@shared/types'
import { getEngine } from '../engine/instance'
import { useSheet } from '../hooks/useSheets'
import { coverageProblem, homeByDate } from '../lib/homeRange/plan'
import { reachAt, REACH_COLORS } from '../lib/homeRange/raster'
import { stopFor } from '../lib/homeRange/stops'
import { formatClock, formatShortDate, minutesLabel, parseClock } from '../lib/time'
import { appState, useAppStore } from '../store/appStore'
import { Icon } from './Icon'

const TIMETABLE_GUIDE = 'https://github.com/Murbal/PhotoEarth#where-to-get-timetables'
const MODE_LABELS: Record<HomeRangeSettings['mode'], string> = { out: 'Get there', back: 'Get back', both: 'There and back' }

function ClockField({ label, minutes, onCommit }: { label: string; minutes: number; onCommit: (minutes: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    const parsed = draft === null ? null : parseClock(draft)
    if (parsed !== null) onCommit(Math.floor(parsed) % 1440)
    setDraft(null)
  }
  return (
    <input
      className="input hr-clock"
      aria-label={label}
      value={draft ?? formatClock(minutes)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') {
          e.stopPropagation()
          setDraft(null)
        }
      }}
    />
  )
}

/** Opens a file dialog for GTFS zips. */
function ImportButton({ primary }: { primary?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const importing = useAppStore((s) => s.homeRange.importing)
  return (
    <>
      <button className={`btn ${primary ? 'primary' : ''}`} disabled={!!importing} onClick={() => input.current?.click()}>
        {importing ? `Importing ${importing.count > 1 ? `${importing.index + 1} of ${importing.count}` : ''} ${Math.round(importing.fraction * 100)}%` : 'Import timetables…'}
      </button>
      <input
        ref={input}
        type="file"
        accept=".zip"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) void getEngine()?.homeRange.import(files)
        }}
      />
    </>
  )
}

function HomeButtons({ primary }: { primary?: boolean }) {
  const picking = useAppStore((s) => s.homeRange.picking)
  const destination = useAppStore((s) => s.destination)
  const locating = useAppStore((s) => s.locating)
  const engine = getEngine()
  return (
    <>
      <button className={`btn ${picking ? 'active' : primary ? 'primary' : ''}`} aria-pressed={picking} onClick={() => engine?.homeRange.setPicking(!picking)}>
        <Icon name="pin" size={14} />
        Pick on map
      </button>
      <button className="btn" disabled={locating} onClick={() => void engine?.setHomeToDevice()}>
        <Icon name="locate" size={14} />
        {locating ? 'Finding…' : 'My location'}
      </button>
      {destination && (
        <button className="btn" title={`Use ${destination.name}`} onClick={() => engine?.homeRange.setHome(destination)}>
          <Icon name="search" size={14} />
          Search result
        </button>
      )}
    </>
  )
}

/** Saved locations inside the range, quickest first. */
function SavedInRange() {
  const grid = useAppStore((s) => s.homeRange.grid)
  const bookmarks = useAppStore((s) => s.bookmarks)
  if (!grid || bookmarks.length === 0) return null
  const inside = bookmarks
    .flatMap((b) => {
      const reach = reachAt(grid, b.position)
      return reach ? [{ b, minutes: Math.max(reach.out ?? 0, reach.back ?? 0) }] : []
    })
    .sort((x, y) => x.minutes - y.minutes)
  return (
    <div className="tool-row hr-saved">
      <span className="muted">
        {inside.length} of {bookmarks.length} saved {bookmarks.length === 1 ? 'location' : 'locations'} in range
      </span>
      {inside.slice(0, 6).map(({ b, minutes }) => (
        <button key={b.id} className="btn" title={`Go to ${b.name}`} onClick={() => void getEngine()?.flyToBookmark(b)}>
          <span className="hr-name">{b.name}</span> <span className="muted">{minutesLabel(minutes)}</span>
        </button>
      ))}
      {inside.length > 6 && <span className="muted">and {inside.length - 6} more</span>}
    </div>
  )
}

/** Home Range: where public transport can take you from home, and back, within a time limit. */
export function HomeRangePanel() {
  const sheet = useSheet('homeRange')
  const state = useAppStore((s) => s.homeRange)
  const settings = useAppStore((s) => s.settings.homeRange)
  const date = useAppStore((s) => s.sim.date)
  const patchSettings = useAppStore((s) => s.patchSettings)
  const [options, setOptions] = useState(false)
  if (!state.open) return null

  const patch = (fn: (h: HomeRangeSettings) => void) => patchSettings((d) => fn(d.homeRange))
  const engine = getEngine()
  const { home, mode } = settings
  const timetables = state.timetables ?? []
  const setUp = !!home && timetables.length > 0
  const problem = setUp ? coverageProblem(timetables, home, date) : null
  const backDate = homeByDate(settings, date)

  return (
    <div {...sheet} className="panel tool-panel" role="region" aria-label="Home Range">
      <div className="tool-head">
        <h2>Home Range</h2>
        <span className="tool-sub">
          {setUp && (
            <span className="muted" role="status">
              {state.status === 'searching' && !state.grid ? 'Searching timetables…' : `By public transport on ${formatShortDate(date)}`}
            </span>
          )}
        </span>
        {setUp && (
          <button className={`icon-btn ${options ? 'active' : ''}`} title="Options" aria-label="Options" aria-expanded={options} onClick={() => setOptions(!options)}>
            <Icon name="options" size={16} />
          </button>
        )}
        <button className="icon-btn" title="Close" aria-label="Close Home Range" onClick={() => engine?.homeRange.close()}>
          <Icon name="close" size={15} />
        </button>
      </div>

      {state.error && <div className="notice">{state.error}</div>}

      {!home ? (
        <div className="tool-row">
          <span className="hr-step">See where trains and buses can take you from home, and back. Where do you set off from? It stays on this device.</span>
          <HomeButtons primary />
        </div>
      ) : timetables.length === 0 ? (
        state.timetables && (
          <div className="tool-row">
            <span className="hr-step">
              Now add the public transport timetables around your home: GTFS .zip files, which many transport agencies publish. Near a border, add the
              neighboring country’s too.{' '}
              <a href={TIMETABLE_GUIDE} target="_blank" rel="noreferrer">
                Where to get them
              </a>
            </span>
            <ImportButton primary />
            <button className="btn" onClick={() => patch((h) => void (h.home = null))}>
              Change home
            </button>
          </div>
        )
      ) : (
        <>
          {problem && (
            <div className="notice">
              {problem.kind === 'moved'
                ? 'Your home has moved: import your timetables again to cover the area around it.'
                : problem.timetables.length === timetables.length
                  ? `Your timetables don’t cover ${formatShortDate(date)}. Choose another day, or import newer ones.`
                  : `Some services are missing: ${problem.timetables.map((t) => t.name).join(', ')} ${problem.timetables.length === 1 ? 'doesn’t' : 'don’t'} cover ${formatShortDate(date)}.`}
            </div>
          )}
          <div className="tool-row">
            <span className="segmented" role="group" aria-label="Direction">
              {HOME_RANGE_MODES.map((m) => (
                <button key={m} className={mode === m ? 'active' : ''} aria-pressed={mode === m} onClick={() => patch((h) => void (h.mode = m))}>
                  {MODE_LABELS[m]}
                </button>
              ))}
            </span>
            <label className="field-inline">
              <span className="muted">{mode === 'both' ? 'Each way up to' : 'Up to'}</span>
              <select className="input" value={settings.maxMinutes} onChange={(e) => patch((h) => void (h.maxMinutes = Number(e.target.value)))}>
                {HOME_RANGE_MINUTES.map((m) => (
                  <option key={m} value={m}>
                    {minutesLabel(m)}
                  </option>
                ))}
              </select>
            </label>
            {mode !== 'back' && (
              <span className="field-inline">
                <span className="muted">Leave at</span>
                <ClockField label="Leave home at" minutes={settings.leave} onCommit={(v) => patch((h) => void (h.leave = v))} />
              </span>
            )}
            {mode !== 'out' && (
              <span className="field-inline">
                <span className="muted">Home by</span>
                <ClockField label="Be home by" minutes={settings.homeBy} onCommit={(v) => patch((h) => void (h.homeBy = v))} />
                {backDate !== date && <span className="muted">next day</span>}
              </span>
            )}
            <span className="spacer" />
            <span className="vs-legend" title="Colored by travel time, with waiting and walking; for there and back, by the longer way">
              0
              <span className="vs-legend-bar" style={{ background: `linear-gradient(90deg, ${REACH_COLORS.map((c) => `rgb(${c.join(' ')})`).join(', ')})` }} />
              {minutesLabel(settings.maxMinutes)}
            </span>
          </div>
          <SavedInRange />
          {options && (
            <div className="tool-options">
              <label className="field-inline" title="The shortest journey counts when leaving up to this much later, or being home up to this much earlier">
                <span className="muted">Flexible by</span>
                <select className="input" value={settings.flexible} onChange={(e) => patch((h) => void (h.flexible = Number(e.target.value)))}>
                  {HOME_RANGE_FLEXIBLE.map((m) => (
                    <option key={m} value={m}>
                      {m === 0 ? 'Not at all' : minutesLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-inline" title="Between home and the first stop, and from the last stop on. Assumes 4.5 km/h on flat ground">
                <span className="muted">Walk up to</span>
                <select className="input" value={settings.walkMinutes} onChange={(e) => patch((h) => void (h.walkMinutes = Number(e.target.value)))}>
                  {HOME_RANGE_WALKS.map((m) => (
                    <option key={m} value={m}>
                      {minutesLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-inline">
                <span className="muted">Opacity</span>
                <input
                  type="range"
                  min={0.1}
                  max={0.9}
                  step={0.05}
                  value={settings.opacity}
                  onChange={(e) => patch((h) => void (h.opacity = Number(e.target.value)))}
                  style={{ width: 96 }}
                />
              </label>
              <label className="switch" title="Stops in range, with the travel time. Zoom in for smaller ones">
                <input type="checkbox" checked={settings.stopNames} onChange={(e) => patch((h) => void (h.stopNames = e.target.checked))} />
                Stop names
              </label>
              <span className="field-inline">
                <span className="muted">Home</span>
                <HomeButtons />
              </span>
              <div className="hr-timetables">
                {timetables.map((t) => (
                  <div key={t.id} className="row">
                    <span className="grow hr-name" title={t.name}>
                      {t.name}
                    </span>
                    <span className="muted">
                      {t.stops.toLocaleString('en-US')} stops · until {formatShortDate(t.to)} {t.to.slice(0, 4)}
                    </span>
                    <button className="icon-btn small" title="Remove this timetable" aria-label={`Remove ${t.name}`} onClick={() => void engine?.homeRange.remove(t.id)}>
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                ))}
                <div className="row">
                  <ImportButton />
                  <a href={TIMETABLE_GUIDE} target="_blank" rel="noreferrer">
                    Where to get them
                  </a>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** Travel time between home and the inspected point, and the stop for it, while Home Range is open. */
export function HomeRangeReadout() {
  const grid = useAppStore((s) => (s.homeRange.open ? s.homeRange.grid : null))
  const stops = useAppStore((s) => s.homeRange.stops)
  const inspect = useAppStore((s) => s.inspect)
  if (!grid || !inspect) return null
  const reach = reachAt(grid, inspect)
  const { home, maxMinutes, walkMinutes } = appState().settings.homeRange
  const nearest = reach && home && stopFor(stops, home, inspect, { maxMinutes, walkMinutes })
  return (
    <div className="hr-readout">
      <Icon name="home" size={14} />
      <div>
        {!reach
          ? `Not in range within ${minutesLabel(maxMinutes)}`
          : [reach.out !== null && `${minutesLabel(reach.out)} from home`, reach.back !== null && `${minutesLabel(reach.back)} back`].filter(Boolean).join(' · ')}
        {nearest && (
          <div className="muted">
            Stop: {nearest.stop.name}
            {nearest.walk > 1 && `, ${minutesLabel(nearest.walk)} walk`}
          </div>
        )}
      </div>
    </div>
  )
}
