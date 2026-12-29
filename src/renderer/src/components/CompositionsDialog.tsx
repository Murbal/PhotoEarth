import { useEffect, useMemo, useRef, useState } from 'react'
import { formatLatLon } from '@shared/coords'
import { photoUrl, thumbFile } from '@shared/locations'
import { MAX_SHOT_NAME, MAX_SHOT_NOTES } from '@shared/shots'
import type { FogLayer, SavedShot } from '@shared/types'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { guideLines, lensView } from '../lib/lens'
import { haversine } from '../lib/profile'
import { copyShotRecipe, deleteShot, exportShotImage, importShotFile, restoreShot, updateShot } from '../lib/shots'
import { formatClock, formatShortDate, utcToZoned } from '../lib/time'
import { compassPoint, formatDistance, formatElevation } from '../lib/units'
import { copyShotViewLink } from '../lib/viewLinks'
import { appState, useAppStore } from '../store/appStore'
import { Icon } from './Icon'
import { lensSummary } from './Viewfinder'

type Mode = 'gallery' | 'compare' | 'split' | 'inspect'

const LABELS = ['A', 'B', 'C', 'D'] as const
const MAX_COMPARE = 4

function shotLocalTime(shot: SavedShot): string {
  const t = utcToZoned(Date.parse(shot.time.utc), shot.time.timeZone)
  return `${formatShortDate(t.date)} · ${formatClock(t.minutes)}`
}

function shotBearing(shot: SavedShot): string {
  const b = ((shot.camera.heading % 360) + 360) % 360
  return `${b.toFixed(1)}° ${compassPoint(b)}`
}

function shotTilt(shot: SavedShot): string {
  const p = shot.camera.pitch
  return `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(1)}°`
}

function fogSummary({ fogBase, fogTop, fogCover }: FogLayer): string {
  const { units } = appState().settings
  const top = formatElevation(fogTop, units)
  const layer = fogBase === null ? `Fog to ${top}` : `Low cloud ${formatElevation(fogBase, units)} to ${top}`
  return fogCover < 0.97 ? `${layer}, ${Math.round(fogCover * 100)}%` : layer
}

function shotSceneSummary(shot: SavedShot): string {
  const parts: string[] = [shot.scene.lighting === 'sun' ? 'Sun light' : 'Flat light']
  if (shot.scene.lighting === 'sun') parts.push(shot.scene.shadows ? 'Shadows' : 'No shadows')
  if (shot.scene.verticalExaggeration > 1.01) parts.push(`${shot.scene.verticalExaggeration.toFixed(1)}× relief`)
  if (shot.scene.nightSky.enabled && (shot.meta.sun?.altitude ?? 10) < -4) parts.push('Night sky')
  if (shot.scene.lightPollution.enabled) parts.push('Light pollution')
  if (shot.scene.hikingTrails.enabled) parts.push('Hiking trails')
  if (shot.scene.air.fog) parts.push(fogSummary(shot.scene.air))
  if (shot.scene.air.haze) parts.push(`Haze (${Math.round(shot.scene.air.visibility)} km)`)
  return parts.join(' · ')
}

/** SVG composition guides drawn over an image with the exact same aspect ratio. */
function GuideOverlay({ shot }: { shot: SavedShot }) {
  const lines = guideLines(shot.viewfinder.guide)
  if (!lines.length) return null
  return (
    <svg className="comp-guides" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {lines.map(([x1, y1, x2, y2], i) => (
        <g key={i}>
          <line className="comp-guide-shadow" x1={x1 * 100} y1={y1 * 100} x2={x2 * 100} y2={y2 * 100} vectorEffect="non-scaling-stroke" />
          <line className="comp-guide" x1={x1 * 100} y1={y1 * 100} x2={x2 * 100} y2={y2 * 100} vectorEffect="non-scaling-stroke" />
        </g>
      ))}
    </svg>
  )
}

/** Image wrapper sized to the photo's natural aspect ratio so live guides align to its exact edges. */
function ShotImage({ shot, showGuides, thumb }: { shot: SavedShot; showGuides: boolean; thumb?: boolean }) {
  const aspect = shot.width > 0 && shot.height > 0 ? `${shot.width} / ${shot.height}` : undefined
  return (
    <div className="comp-img-box" style={aspect ? { aspectRatio: aspect } : undefined}>
      <img src={photoUrl(thumb ? thumbFile(shot) : shot.file)} alt={shot.name} decoding="async" />
      {showGuides && <GuideOverlay shot={shot} />}
    </div>
  )
}

export function CompositionsDialog() {
  const open = useAppStore((s) => s.compositionsOpen)
  return open ? <CompositionsStudio /> : null
}

function CompositionsStudio() {
  const shots = useAppStore((s) => s.shots)
  const initialInspectId = useAppStore((s) => s.compositionsInspectId)
  const units = useAppStore((s) => s.settings.units)
  const coordFormat = useAppStore((s) => s.settings.coordFormat)
  const set = useAppStore((s) => s.set)
  const dialogRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  useDialogFocus(dialogRef)

  // Newest first for browsing.
  const ordered = useMemo(() => [...shots].reverse(), [shots])
  const [mode, setMode] = useState<Mode>(() => (initialInspectId ? 'inspect' : shots.length >= 2 ? 'compare' : 'gallery'))
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    [...shots]
      .reverse()
      .slice(0, 2)
      .map((s) => s.id)
  )
  const [inspectId, setInspectId] = useState<string | null>(() => initialInspectId ?? ordered[0]?.id ?? null)
  const [showGuides, setShowGuides] = useState(false)
  const [showDetails, setShowDetails] = useState(true)
  const [dragging, setDragging] = useState(false)

  // Consume one-shot initial inspect target (e.g. opened from a Location's Compositions list).
  useEffect(() => {
    if (initialInspectId) {
      setInspectId(initialInspectId)
      setMode('inspect')
      set({ compositionsInspectId: null })
    }
  }, [initialInspectId, set])

  // Keep selectedIds and inspectId valid if shots are deleted.
  const validSelected = useMemo(() => selectedIds.filter((id) => shots.some((s) => s.id === id)), [selectedIds, shots])
  const selectedShots = useMemo(
    () => validSelected.map((id) => shots.find((s) => s.id === id)).filter((s): s is SavedShot => !!s),
    [validSelected, shots]
  )
  const inspectShot = useMemo(() => shots.find((s) => s.id === inspectId) ?? ordered[0] ?? null, [shots, inspectId, ordered])

  const close = () => set({ compositionsOpen: false })

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const clean = prev.filter((x) => shots.some((s) => s.id === x))
      if (clean.includes(id)) return clean.filter((x) => x !== id)
      if (clean.length >= MAX_COMPARE) return [...clean.slice(1), id]
      return [...clean, id]
    })
  }

  const openMode = (next: Mode) => {
    if ((next === 'compare' || next === 'split') && validSelected.length < 2) {
      // Auto-select the 2 newest shots so Compare / A-B Split works in one click.
      setSelectedIds(ordered.slice(0, 2).map((s) => s.id))
    }
    if (next === 'inspect' && !inspectShot && ordered[0]) {
      setInspectId(ordered[0].id)
    }
    setMode(next)
  }

  const openInspect = (id: string) => {
    setInspectId(id)
    setMode('inspect')
  }

  const handleFiles = async (files: FileList | File[]) => {
    const list = Array.from(files)
    let imported = 0
    const errors: string[] = []
    let lastSaved: SavedShot | null = null
    for (const file of list) {
      const res = await importShotFile(file)
      if (res.kind === 'saved') {
        imported++
        lastSaved = res.shot
      } else if (res.kind === 'error') {
        errors.push(res.message)
      }
    }
    if (lastSaved) {
      setSelectedIds((prev) => [lastSaved!.id, ...prev.filter((id) => id !== lastSaved!.id)].slice(0, MAX_COMPARE))
    }
    if (errors.length) {
      appState().showToast(errors.length === 1 ? errors[0] : `${errors[0]} (+${errors.length - 1} more)`)
    } else if (imported > 0) {
      appState().showToast(imported === 1 ? 'Composition imported with exact view details' : `${imported} compositions imported`)
    }
  }

  const canCompare = shots.length >= 2

  return (
    <div
      className="scrim center comp-scrim"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (e.dataTransfer.files.length) void handleFiles(e.dataTransfer.files)
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`panel dialog comp-dialog ${dragging ? 'dragging' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Saved viewfinder compositions"
      >
        <div className="dialog-header comp-header">
          <Icon name="compare" size={18} style={{ color: 'var(--accent)', flex: 'none' }} />
          <h2>
            Compositions <span className="muted small" style={{ fontWeight: 400 }}>({shots.length})</span>
          </h2>
          {shots.length > 0 && (
            <div className="segmented comp-modes" role="tablist" aria-label="View mode">
              <button role="tab" aria-selected={mode === 'gallery'} className={mode === 'gallery' ? 'active' : ''} onClick={() => openMode('gallery')}>
                <Icon name="grid" size={13} /> Gallery
              </button>
              <button
                role="tab"
                aria-selected={mode === 'compare'}
                className={mode === 'compare' ? 'active' : ''}
                disabled={!canCompare}
                title={canCompare ? 'Compare 2–4 compositions side by side' : 'Capture at least 2 compositions to compare'}
                onClick={() => openMode('compare')}
              >
                <Icon name="compare" size={13} /> Compare
              </button>
              <button
                role="tab"
                aria-selected={mode === 'split'}
                className={mode === 'split' ? 'active' : ''}
                disabled={!canCompare}
                title={canCompare ? 'Interactive A / B split slider' : 'Capture at least 2 compositions for A/B split'}
                onClick={() => openMode('split')}
              >
                <Icon name="split" size={13} /> A / B
              </button>
              <button role="tab" aria-selected={mode === 'inspect'} className={mode === 'inspect' ? 'active' : ''} onClick={() => openMode('inspect')}>
                Details
              </button>
            </div>
          )}
          <div className="row comp-header-actions">
            {shots.length > 0 && mode !== 'gallery' && (
              <button
                className={`btn ghost small ${showGuides ? 'active' : ''}`}
                aria-pressed={showGuides}
                title="Show each composition's saved guide lines over the image"
                onClick={() => setShowGuides((v) => !v)}
              >
                Guides
              </button>
            )}
            <button className="btn ghost" title="Import a PhotoEarth PNG (with embedded view metadata) or JSON" onClick={() => fileInputRef.current?.click()}>
              <Icon name="upload" size={14} /> Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,.png,.json,application/json"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) void handleFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button className="icon-btn small" title="Close (Esc)" aria-label="Close compositions" onClick={close}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>

        <div className="comp-body">
          {shots.length === 0 ? (
            <EmptyCompositions
              onOpenViewfinder={() => {
                set({ viewfinder: true, compositionsOpen: false })
              }}
              onImport={() => fileInputRef.current?.click()}
            />
          ) : mode === 'gallery' ? (
            <GalleryView
              shots={ordered}
              selectedIds={validSelected}
              onToggleSelect={toggleSelect}
              onInspect={openInspect}
              onCompare={() => openMode('compare')}
              onSplit={() => openMode('split')}
              onClearSelection={() => setSelectedIds([])}
            />
          ) : mode === 'compare' ? (
            <CompareView
              allShots={ordered}
              selectedShots={selectedShots.length >= 2 ? selectedShots : ordered.slice(0, 2)}
              selectedIds={validSelected}
              showGuides={showGuides}
              showDetails={showDetails}
              units={units}
              coordFormat={coordFormat}
              onToggleSelect={toggleSelect}
              onToggleDetails={() => setShowDetails((v) => !v)}
              onInspect={openInspect}
            />
          ) : mode === 'split' ? (
            <SplitView
              allShots={ordered}
              shotA={selectedShots[0] ?? ordered[0]}
              shotB={selectedShots[1] ?? ordered[1]}
              showGuides={showGuides}
              units={units}
              onPickA={(id) => setSelectedIds((prev) => [id, prev[1] === id ? prev[0] : (prev[1] ?? ordered.find((s) => s.id !== id)?.id ?? id)])}
              onPickB={(id) => setSelectedIds((prev) => [prev[0] === id ? prev[1] : (prev[0] ?? ordered.find((s) => s.id !== id)?.id ?? id), id])}
              onSwap={() =>
                setSelectedIds((prev) => {
                  const a = selectedShots[0] ?? ordered[0]
                  const b = selectedShots[1] ?? ordered[1]
                  return [b.id, a.id, ...prev.slice(2)]
                })
              }
            />
          ) : (
            inspectShot && (
              <InspectView
                shots={ordered}
                shot={inspectShot}
                showGuides={showGuides}
                units={units}
                coordFormat={coordFormat}
                onSelect={setInspectId}
              />
            )
          )}
        </div>
      </div>
    </div>
  )
}

function EmptyCompositions({ onOpenViewfinder, onImport }: { onOpenViewfinder: () => void; onImport: () => void }) {
  return (
    <div className="comp-empty">
      <Icon name="camera" size={32} style={{ color: 'var(--accent)', opacity: 0.8 }} />
      <h3>No saved viewfinder compositions yet</h3>
      <p className="muted">
        Open the Viewfinder and click <strong>Capture</strong> (or press <span className="kbd">C</span>) to save an image of your frame along with the exact camera position, lens, date &amp; time, and lighting so you can compare compositions side by side and reconstruct any view later.
      </p>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" onClick={onOpenViewfinder}>
          <Icon name="viewfinder" size={15} /> Open Viewfinder
        </button>
        <button className="btn" onClick={onImport}>
          <Icon name="upload" size={14} /> Import PhotoEarth PNG
        </button>
      </div>
      <div className="small faint" style={{ marginTop: 10 }}>
        Tip: You can also drop previously exported PhotoEarth PNG files here to restore their exact view.
      </div>
    </div>
  )
}

function GalleryView({
  shots,
  selectedIds,
  onToggleSelect,
  onInspect,
  onCompare,
  onSplit,
  onClearSelection
}: {
  shots: SavedShot[]
  selectedIds: string[]
  onToggleSelect: (id: string) => void
  onInspect: (id: string) => void
  onCompare: () => void
  onSplit: () => void
  onClearSelection: () => void
}) {
  const bookmarks = useAppStore((s) => s.bookmarks)
  const [query, setQuery] = useState('')
  const [locationId, setLocationId] = useState<string>('all')
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const locationNames = useMemo(() => new Map(bookmarks.map((b) => [b.id, b.name])), [bookmarks])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return shots.filter((shot) => {
      if (locationId === 'unlinked' && shot.locationId !== null) return false
      if (locationId !== 'all' && locationId !== 'unlinked' && shot.locationId !== locationId) return false
      if (!q) return true
      const locName = shot.locationId ? locationNames.get(shot.locationId) ?? '' : ''
      return shot.name.toLowerCase().includes(q) || shot.notes.toLowerCase().includes(q) || locName.toLowerCase().includes(q)
    })
  }, [shots, query, locationId, locationNames])

  const filtering = query.trim().length > 0 || locationId !== 'all'

  return (
    <div className="comp-gallery-wrap">
      <div className="comp-gallery-bar">
        <div className="location-search grow">
          <Icon name="search" size={13} />
          <input
            className="input grow"
            type="search"
            aria-label="Search compositions"
            placeholder="Search name, notes, or location…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="icon-btn small" aria-label="Clear search" title="Clear search" onClick={() => setQuery('')}>
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        {bookmarks.length > 0 && (
          <select
            className="input"
            aria-label="Filter by location"
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            <option value="all">All locations</option>
            <option value="unlinked">Unlinked</option>
            {bookmarks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        {filtering && (
          <span className="small muted">
            {filtered.length} / {shots.length}
          </span>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="comp-gallery-empty muted">
          <span>No compositions match the filter.</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setQuery('')
              setLocationId('all')
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="comp-gallery-grid">
          {filtered.map((shot) => {
            const selIdx = selectedIds.indexOf(shot.id)
            const selected = selIdx >= 0
            const confirming = confirmId === shot.id
            const locName = shot.locationId ? locationNames.get(shot.locationId) : undefined
            return (
              <div key={shot.id} className={`comp-card ${selected ? 'selected' : ''}`}>
                <div className="comp-card-media" onClick={() => onInspect(shot.id)}>
                  <ShotImage shot={shot} showGuides={false} thumb />
                  <button
                    className={`comp-select-pill ${selected ? 'active' : ''}`}
                    aria-pressed={selected}
                    aria-label={selected ? `Deselect ${shot.name} from comparison` : `Select ${shot.name} for comparison`}
                    title={selected ? 'Remove from comparison' : 'Select for comparison (up to 4)'}
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleSelect(shot.id)
                    }}
                  >
                    {selected ? LABELS[selIdx] : <Icon name="plus" size={12} />}
                  </button>
                </div>
                <div className="comp-card-info">
                  <div className="comp-card-title" title={shot.name} onClick={() => onInspect(shot.id)}>
                    {shot.name}
                  </div>
                  <div className="small muted comp-card-meta">{lensSummary(shot.viewfinder)}</div>
                  <div className="small faint comp-card-meta">
                    {shotLocalTime(shot)} · {shotBearing(shot)} · {shotTilt(shot)}
                    {locName ? ` · ${locName}` : ''}
                  </div>
                  <div className="row comp-card-actions">
                    {confirming ? (
                      <>
                        <span className="small grow">Delete?</span>
                        <button
                          className="btn danger small"
                          onClick={() => {
                            setConfirmId(null)
                            void deleteShot(shot.id)
                          }}
                        >
                          Delete
                        </button>
                        <button className="btn ghost small" onClick={() => setConfirmId(null)}>
                          Keep
                        </button>
                      </>
                    ) : (
                      <>
                        <button className="btn primary grow" title="Reconstruct this exact view in the viewfinder" onClick={() => restoreShot(shot)}>
                          Reconstruct
                        </button>
                        <button className="icon-btn small" title="Export PNG with embedded exact view metadata" aria-label={`Export ${shot.name}`} onClick={() => void exportShotImage(shot.id)}>
                          <Icon name="download" size={14} />
                        </button>
                        <button className="icon-btn small" title="Delete composition" aria-label={`Delete ${shot.name}`} onClick={() => setConfirmId(shot.id)}>
                          <Icon name="trash" size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {selectedIds.length > 0 && (
        <div className="comp-selection-bar">
          <span className="small muted">
            {selectedIds.length} selected for comparison {selectedIds.length < 2 ? '(pick at least 2)' : `(max ${MAX_COMPARE})`}
          </span>
          <span className="spacer" />
          <button className="btn ghost" onClick={onClearSelection}>
            Clear
          </button>
          <button className="btn" disabled={selectedIds.length < 2} onClick={onSplit}>
            <Icon name="split" size={14} /> A / B Split
          </button>
          <button className="btn primary" disabled={selectedIds.length < 2} onClick={onCompare}>
            <Icon name="compare" size={14} /> Compare ({selectedIds.length})
          </button>
        </div>
      )}
    </div>
  )
}

interface CompareRow {
  label: string
  values: string[]
  diff: boolean
}

function buildCompareRows(shots: SavedShot[], units: 'metric' | 'imperial', coordFormat: 'decimal' | 'dms'): CompareRow[] {
  const row = (label: string, fn: (s: SavedShot) => string): CompareRow => {
    const values = shots.map(fn)
    const diff = new Set(values).size > 1
    return { label, values, diff }
  }
  const rows: CompareRow[] = [
    row('Lens', (s) => {
      const l = lensView(s.viewfinder)
      const eq = Math.abs(l.crop - 1) > 0.01 && !l.sensor.equivalentFocal ? ` (${Math.round(l.equivalent)} eq.)` : ''
      return `${Math.round(s.viewfinder.focalLength * 10) / 10} mm${eq} · ${l.sensor.short}`
    }),
    row('Frame / FOV', (s) => {
      const l = lensView(s.viewfinder)
      const orient = s.viewfinder.portrait ? 'Portrait' : 'Landscape'
      return `${s.viewfinder.aspect === 'native' ? 'Sensor' : s.viewfinder.aspect} ${orient} · ${l.horizontal.toFixed(1)}° × ${l.vertical.toFixed(1)}°`
    }),
    row('Aim', (s) => `${shotBearing(s)} · tilt ${shotTilt(s)}`),
    row('Position', (s) => formatLatLon(s.camera.latitude, s.camera.longitude, coordFormat)),
    row('Elevation', (s) => {
      const msl = s.meta.heightMsl !== null ? `${formatElevation(s.meta.heightMsl, units)} MSL` : `${formatElevation(s.camera.height, units)} ellip.`
      const agl = s.meta.heightAgl !== null ? ` · ${formatElevation(s.meta.heightAgl, units)} AGL` : ''
      return `${msl}${agl}${s.meta.eyeLevel ? ' · Eye level' : ''}`
    }),
    row('Date & time', (s) => `${shotLocalTime(s)} (${s.time.timeZone})`),
    row('Sun', (s) =>
      s.meta.sun
        ? `${s.meta.sun.azimuth.toFixed(1)}° ${compassPoint(s.meta.sun.azimuth)} · ${s.meta.sun.altitude >= 0 ? '+' : '−'}${Math.abs(s.meta.sun.altitude).toFixed(1)}°`
        : '—'
    )
  ]
  if (shots.some((s) => s.meta.moon && s.meta.moon.altitude > -6)) {
    rows.push(
      row('Moon', (s) =>
        s.meta.moon
          ? `${s.meta.moon.azimuth.toFixed(0)}° ${compassPoint(s.meta.moon.azimuth)} · ${s.meta.moon.altitude >= 0 ? '+' : '−'}${Math.abs(s.meta.moon.altitude).toFixed(1)}° · ${Math.round(s.meta.moon.illumination * 100)}%`
          : '—'
      )
    )
  }
  if (shots.some((s) => s.meta.milkyWay && (s.meta.sun?.altitude ?? 10) < -4)) {
    rows.push(
      row('Galactic Core', (s) =>
        s.meta.milkyWay
          ? `${s.meta.milkyWay.azimuth.toFixed(0)}° ${compassPoint(s.meta.milkyWay.azimuth)} · ${s.meta.milkyWay.altitude >= 0 ? '+' : '−'}${Math.abs(s.meta.milkyWay.altitude).toFixed(1)}°`
          : '—'
      )
    )
  }
  const sceneRow = row('Scene', shotSceneSummary)
  if (sceneRow.diff || shots.some((s) => s.scene.lighting !== 'sun' || s.scene.air.fog || s.scene.air.haze || s.scene.verticalExaggeration > 1.01)) {
    rows.push(sceneRow)
  }
  return rows
}

function CompareView({
  allShots,
  selectedShots,
  selectedIds,
  showGuides,
  showDetails,
  units,
  coordFormat,
  onToggleSelect,
  onToggleDetails,
  onInspect
}: {
  allShots: SavedShot[]
  selectedShots: SavedShot[]
  selectedIds: string[]
  showGuides: boolean
  showDetails: boolean
  units: 'metric' | 'imperial'
  coordFormat: 'decimal' | 'dms'
  onToggleSelect: (id: string) => void
  onToggleDetails: () => void
  onInspect: (id: string) => void
}) {
  const rows = useMemo(() => buildCompareRows(selectedShots, units, coordFormat), [selectedShots, units, coordFormat])
  return (
    <div className="comp-compare-wrap">
      <div className="comp-filmstrip" role="group" aria-label="Choose compositions to compare">
        <span className="small muted comp-strip-label">Compare ({selectedShots.length}/{Math.min(MAX_COMPARE, allShots.length)}):</span>
        <div className="comp-strip-items">
          {allShots.map((s) => {
            const idx = selectedShots.findIndex((x) => x.id === s.id)
            const active = idx >= 0
            return (
              <button
                key={s.id}
                className={`comp-strip-thumb ${active ? 'active' : ''}`}
                aria-pressed={active}
                title={`${s.name} (${lensSummary(s.viewfinder)})`}
                onClick={() => onToggleSelect(s.id)}
              >
                <img src={photoUrl(thumbFile(s))} alt={s.name} decoding="async" />
                {active && <span className="comp-badge">{LABELS[idx]}</span>}
              </button>
            )
          })}
        </div>
        <button className={`btn ghost small ${showDetails ? 'active' : ''}`} aria-pressed={showDetails} onClick={onToggleDetails}>
          {showDetails ? 'Hide specs' : 'Show specs'}
        </button>
      </div>

      <div className={`comp-columns cols-${Math.min(selectedShots.length, 4)}`}>
        {selectedShots.map((shot, idx) => (
          <div key={shot.id} className="comp-col">
            <div className="comp-col-head">
              <span className="comp-badge">{LABELS[idx]}</span>
              <span className="comp-col-name" title={shot.name} onClick={() => onInspect(shot.id)}>
                {shot.name}
              </span>
              <button className="btn primary small" title="Reconstruct this exact view" onClick={() => restoreShot(shot)}>
                Reconstruct
              </button>
              <button className="icon-btn small" title="Export PNG" aria-label={`Export ${shot.name}`} onClick={() => void exportShotImage(shot.id)}>
                <Icon name="download" size={14} />
              </button>
              {selectedIds.length > 2 && (
                <button className="icon-btn small" title="Remove from comparison" aria-label={`Remove ${shot.name} from comparison`} onClick={() => onToggleSelect(shot.id)}>
                  <Icon name="close" size={13} />
                </button>
              )}
            </div>

            <div className="comp-col-stage" onClick={() => onInspect(shot.id)}>
              <ShotImage shot={shot} showGuides={showGuides} />
            </div>

            {showDetails && (
              <div className="comp-specs">
                {rows.map((r) => (
                  <div key={r.label} className={`comp-spec-row ${r.diff ? 'diff' : ''}`}>
                    <span className="k">{r.label}</span>
                    <span className="v">{r.values[idx]}</span>
                  </div>
                ))}
                {shot.notes && (
                  <div className="comp-spec-row">
                    <span className="k">Notes</span>
                    <span className="v">{shot.notes}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function SplitView({
  allShots,
  shotA,
  shotB,
  showGuides,
  units,
  onPickA,
  onPickB,
  onSwap
}: {
  allShots: SavedShot[]
  shotA: SavedShot
  shotB: SavedShot
  showGuides: boolean
  units: 'metric' | 'imperial'
  onPickA: (id: string) => void
  onPickB: (id: string) => void
  onSwap: () => void
}) {
  const [split, setSplit] = useState(50)
  const stageRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === 'SELECT') return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setSplit((s) => Math.max(0, s - 5))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setSplit((s) => Math.min(100, s + 5))
      } else if (e.key === ' ') {
        e.preventDefault()
        setSplit((s) => (s > 50 ? 0 : 100))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const updateFromPointer = (clientX: number) => {
    const el = stageRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width <= 0) return
    setSplit(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)))
  }

  const distM = haversine(shotA.camera, shotB.camera)
  const focalDelta = shotB.viewfinder.focalLength - shotA.viewfinder.focalLength
  const timeDeltaMin = Math.round((Date.parse(shotB.time.utc) - Date.parse(shotA.time.utc)) / 60000)

  return (
    <div className="comp-split-wrap">
      <div className="comp-split-bar">
        <label className="comp-split-pick">
          <span className="comp-badge">A</span>
          <select className="input" aria-label="Composition A" value={shotA.id} onChange={(e) => onPickA(e.target.value)}>
            {allShots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button className="icon-btn small" title="Swap A and B" aria-label="Swap A and B" onClick={onSwap}>
          <Icon name="swap" size={14} />
        </button>
        <label className="comp-split-pick">
          <span className="comp-badge">B</span>
          <select className="input" aria-label="Composition B" value={shotB.id} onChange={(e) => onPickB(e.target.value)}>
            {allShots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <span className="spacer" />
        <button className="btn ghost small" onClick={() => setSplit((s) => (s > 50 ? 0 : 100))} title="Toggle full A / full B (Space)">
          {split > 50 ? 'Show B' : 'Show A'}
        </button>
        <button className="btn small" onClick={() => restoreShot(shotA)}>
          Reconstruct A
        </button>
        <button className="btn small" onClick={() => restoreShot(shotB)}>
          Reconstruct B
        </button>
      </div>

      <div
        ref={stageRef}
        className="comp-split-stage"
        onPointerDown={(e) => {
          draggingRef.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          updateFromPointer(e.clientX)
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) updateFromPointer(e.clientX)
        }}
        onPointerUp={() => {
          draggingRef.current = false
        }}
      >
        {/* Base layer: B */}
        <div className="comp-split-layer">
          <ShotImage shot={shotB} showGuides={showGuides} />
        </div>
        {/* Clipped overlay: A */}
        <div className="comp-split-layer" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
          <ShotImage shot={shotA} showGuides={showGuides} />
        </div>
        <div className="comp-split-divider" style={{ left: `${split}%` }} aria-hidden="true">
          <div className="comp-split-handle">
            <Icon name="chevronLeft" size={12} />
            <Icon name="chevronRight" size={12} />
          </div>
        </div>
        <div className="comp-split-tag left">
          <span className="comp-badge">A</span> {shotA.name} · <span>{shotLocalTime(shotA)}</span>
        </div>
        <div className="comp-split-tag right">
          <span className="comp-badge">B</span> {shotB.name} · <span>{shotLocalTime(shotB)}</span>
        </div>
      </div>

      <div className="comp-split-summary small muted">
        <span>Vantage separation: <strong>{distM < 1 ? 'Same spot' : formatDistance(distM, units)}</strong></span>
        <span>Focal Δ: <strong>{Math.abs(focalDelta) < 0.1 ? 'Same' : `${focalDelta > 0 ? '+' : '−'}${Math.abs(focalDelta).toFixed(0)} mm`}</strong></span>
        <span>Time Δ: <strong>{timeDeltaMin === 0 ? 'Same' : `${timeDeltaMin > 0 ? '+' : '−'}${formatMinutesDelta(Math.abs(timeDeltaMin))}`}</strong></span>
        <span className="faint" style={{ marginLeft: 'auto' }}>Drag divider · <span className="kbd">Space</span> flip A/B</span>
      </div>
    </div>
  )
}

function formatMinutesDelta(mins: number): string {
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h < 24) return m ? `${h} h ${m} m` : `${h} h`
  const d = Math.floor(h / 24)
  const rh = h % 24
  return rh ? `${d} d ${rh} h` : `${d} d`
}

function InspectView({
  shots,
  shot,
  showGuides,
  units,
  coordFormat,
  onSelect
}: {
  shots: SavedShot[]
  shot: SavedShot
  showGuides: boolean
  units: 'metric' | 'imperial'
  coordFormat: 'decimal' | 'dms'
  onSelect: (id: string) => void
}) {
  const bookmarks = useAppStore((s) => s.bookmarks)
  const [name, setName] = useState(shot.name)
  const [notes, setNotes] = useState(shot.notes)
  const [shownId, setShownId] = useState(shot.id)
  const [confirmDelete, setConfirmDelete] = useState(false)
  if (shownId !== shot.id) {
    setShownId(shot.id)
    setName(shot.name)
    setNotes(shot.notes)
    setConfirmDelete(false)
  }

  const index = shots.findIndex((s) => s.id === shot.id)
  const go = (delta: number) => {
    if (shots.length < 2) return
    onSelect(shots[(index + delta + shots.length) % shots.length].id)
  }
  const lens = lensView(shot.viewfinder)
  const saveName = () => {
    const trimmed = name.trim()
    if (trimmed && trimmed !== shot.name) void updateShot(shot.id, { name: trimmed })
  }
  const saveNotes = () => {
    if (notes !== shot.notes) void updateShot(shot.id, { notes })
  }

  return (
    <div className="comp-inspect-wrap">
      <div className="comp-inspect-stage">
        <ShotImage shot={shot} showGuides={showGuides} />
        {shots.length > 1 && (
          <div className="comp-inspect-nav">
            <button className="icon-btn small" aria-label="Previous composition" onClick={() => go(-1)}>
              <Icon name="chevronLeft" size={16} />
            </button>
            <span className="small muted">
              {index + 1} / {shots.length}
            </span>
            <button className="icon-btn small" aria-label="Next composition" onClick={() => go(1)}>
              <Icon name="chevronRight" size={16} />
            </button>
          </div>
        )}
      </div>

      <div className="comp-inspect-side">
        <div className="loc-field">
          <div className="loc-field-label">Name</div>
          <input
            className="input"
            aria-label="Composition name"
            maxLength={MAX_SHOT_NAME}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </div>

        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn primary grow" onClick={() => restoreShot(shot)}>
            Reconstruct exact view
          </button>
          <button className="btn" title="Export PNG image with embedded exact-view metadata" onClick={() => void exportShotImage(shot.id)}>
            <Icon name="download" size={14} /> Export PNG
          </button>
        </div>

        <div className="comp-detail-card">
          <div className="comp-detail-title">Exact View Parameters</div>
          <div className="comp-spec-row">
            <span className="k">Lens</span>
            <span className="v">{lensSummary(shot.viewfinder, lens)}</span>
          </div>
          <div className="comp-spec-row">
            <span className="k">35 mm eq.</span>
            <span className="v">{Math.round(lens.equivalent)} mm · diag {lens.diagonal.toFixed(1)}°</span>
          </div>
          <div className="comp-spec-row">
            <span className="k">Camera</span>
            <span className="v">{formatLatLon(shot.camera.latitude, shot.camera.longitude, coordFormat)}</span>
          </div>
          <div className="comp-spec-row">
            <span className="k">Altitude</span>
            <span className="v">
              {shot.meta.heightMsl !== null ? `${formatElevation(shot.meta.heightMsl, units)} MSL` : `${formatElevation(shot.camera.height, units)} ellip.`}
              {shot.meta.heightAgl !== null ? ` · ${formatElevation(shot.meta.heightAgl, units)} AGL` : ''}
            </span>
          </div>
          <div className="comp-spec-row">
            <span className="k">Orientation</span>
            <span className="v">
              {shotBearing(shot)} · tilt {shotTilt(shot)}
              {Math.abs(shot.camera.roll) > 0.1 ? ` · roll ${shot.camera.roll.toFixed(1)}°` : ''}
            </span>
          </div>
          <div className="comp-spec-row">
            <span className="k">Time</span>
            <span className="v">{shotLocalTime(shot)} ({shot.time.timeZone})</span>
          </div>
          <div className="comp-spec-row">
            <span className="k">UTC</span>
            <span className="v">{shot.time.utc}</span>
          </div>
          {shot.meta.sun && (
            <div className="comp-spec-row">
              <span className="k">Sun</span>
              <span className="v">
                {shot.meta.sun.azimuth.toFixed(1)}° {compassPoint(shot.meta.sun.azimuth)} · {shot.meta.sun.altitude >= 0 ? '+' : '−'}
                {Math.abs(shot.meta.sun.altitude).toFixed(1)}°
              </span>
            </div>
          )}
          {shot.meta.moon && (
            <div className="comp-spec-row">
              <span className="k">Moon</span>
              <span className="v">
                {shot.meta.moon.azimuth.toFixed(1)}° {compassPoint(shot.meta.moon.azimuth)} · {shot.meta.moon.altitude >= 0 ? '+' : '−'}
                {Math.abs(shot.meta.moon.altitude).toFixed(1)}° · {Math.round(shot.meta.moon.illumination * 100)}%
              </span>
            </div>
          )}
          {shot.meta.milkyWay && (
            <div className="comp-spec-row">
              <span className="k">Galactic Core</span>
              <span className="v">
                {shot.meta.milkyWay.azimuth.toFixed(1)}° {compassPoint(shot.meta.milkyWay.azimuth)} · {shot.meta.milkyWay.altitude >= 0 ? '+' : '−'}
                {Math.abs(shot.meta.milkyWay.altitude).toFixed(1)}°
              </span>
            </div>
          )}
          <div className="comp-spec-row">
            <span className="k">Scene</span>
            <span className="v">{shotSceneSummary(shot)}</span>
          </div>
          <div className="comp-spec-row">
            <span className="k">Image</span>
            <span className="v">
              {shot.width} × {shot.height} px · {(shot.bytes / 1024).toFixed(0)} KB
            </span>
          </div>
        </div>

        <div className="loc-field">
          <div className="loc-field-label">Location</div>
          <select
            className="input"
            aria-label="Linked location"
            value={shot.locationId ?? ''}
            onChange={(e) => void updateShot(shot.id, { locationId: e.target.value || null })}
          >
            <option value="">None</option>
            {bookmarks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>

        <div className="loc-field">
          <div className="loc-field-label">Notes</div>
          <textarea
            className="input textarea"
            aria-label="Composition notes"
            maxLength={MAX_SHOT_NOTES}
            rows={3}
            placeholder="Foreground notes, filter needed, tripod spot…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={saveNotes}
          />
        </div>

        <div className="row" style={{ marginTop: 'auto', paddingTop: 6, flexWrap: 'wrap' }}>
          {confirmDelete ? (
            <>
              <span className="small grow">Delete this composition?</span>
              <button
                className="btn danger"
                onClick={() => {
                  setConfirmDelete(false)
                  const next = shots[(index + 1) % shots.length]
                  void deleteShot(shot.id)
                  if (next && next.id !== shot.id) onSelect(next.id)
                }}
              >
                Delete
              </button>
              <button className="btn ghost" onClick={() => setConfirmDelete(false)}>
                Keep
              </button>
            </>
          ) : (
            <>
              <button className="btn ghost" title="Copy a photoearth:// link to this view" onClick={() => void copyShotViewLink(shot)}>
                <Icon name="link" size={14} /> Copy link
              </button>
              <button className="btn ghost" title="Copy exact view details as JSON" onClick={() => void copyShotRecipe(shot)}>
                <Icon name="copy" size={14} /> Copy JSON
              </button>
              <span className="spacer" />
              <button className="btn ghost danger" onClick={() => setConfirmDelete(true)}>
                <Icon name="trash" size={14} /> Delete
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
