import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MAX_BEST_TIME, MAX_NOTES, matchesFilter, normalizeTag, photoUrl, tagCounts, thumbFile } from '@shared/locations'
import { ROUTE_COLORS } from '@shared/routes'
import type { Bookmark, LocationStatus, SavedProfile, SavedRoute, SavedShot } from '@shared/types'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { formatLatLon } from '@shared/coords'
import {
  addPhotoFiles,
  deleteLocation,
  defaultProfileName,
  deleteProfile,
  flyToBookmark,
  openProfile,
  pickPhotos,
  removePhoto,
  renameProfile,
  saveCurrentView,
  saveProfile,
  setLocationToCurrentView,
  updateLocation
} from '../lib/locations'
import { shortcutLabel } from '../lib/platform'
import { deleteRoute, openRoute, pickGpxFiles, updateRoute } from '../lib/routeImport'
import { routeStats } from '../lib/routes'
import { restoreShot } from '../lib/shots'
import { formatClock, formatShortDate, utcToZoned } from '../lib/time'
import { formatDistance, formatElevation } from '../lib/units'
import { copyBookmarkViewLink } from '../lib/viewLinks'
import { useAppStore, appState } from '../store/appStore'
import { Icon } from './Icon'
import { lensSummary } from './Viewfinder'
import { useSheet } from '../hooks/useSheets'

const STATUS_LABEL: Record<LocationStatus, string> = { 'to-visit': 'To visit', visited: 'Visited' }

function savedTime(b: Bookmark): string | null {
  if (!b.time) return null
  const t = utcToZoned(Date.parse(b.time.utc), b.time.timeZone)
  return `${formatShortDate(t.date)} ${formatClock(t.minutes)}`
}

/** Saved scouting locations: the list with its filters, or one location's editor. */
export function LocationsPanel() {
  const sheet = useSheet('bookmarks')
  const open = useAppStore((s) => s.panels.bookmarks)
  const active = useAppStore((s) => s.bookmarks.find((b) => b.id === s.activeLocation) ?? null)
  const togglePanel = useAppStore((s) => s.togglePanel)
  if (!open) return null
  return (
    <div {...sheet} className="panel side-panel locations-panel" role="region" aria-label="Saved locations">
      {active ? (
        <LocationEditor key={active.id} location={active} />
      ) : (
        <>
          <div className="panel-header">
            <h2>Saved locations</h2>
            <button className="icon-btn small" title="Close" aria-label="Close saved locations" onClick={() => togglePanel('bookmarks', false)}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <LocationList />
        </>
      )}
    </div>
  )
}

function LocationList() {
  const bookmarks = useAppStore((s) => s.bookmarks)
  const profiles = useAppStore((s) => s.profiles)
  const shotCount = useAppStore((s) => s.shots.length)
  const filter = useAppStore((s) => s.locationFilter)
  const includeTime = useAppStore((s) => s.settings.bookmarkIncludeTime)
  const patch = useAppStore((s) => s.patchSettings)
  const set = useAppStore((s) => s.set)
  const tags = useMemo(() => tagCounts(bookmarks), [bookmarks])
  const shown = useMemo(() => [...bookmarks].reverse().filter((b) => matchesFilter(b, filter)), [bookmarks, filter])
  const routes = useAppStore((s) => s.routes)
  const general = profiles.filter((p) => !p.locationId)
  // Selected tags no longer in use (their last location was deleted or retagged) stop filtering.
  useEffect(() => {
    const used = filter.tags.filter((t) => tags.some((x) => x.tag === t))
    if (used.length !== filter.tags.length) set({ locationFilter: { ...filter, tags: used } })
  }, [tags, filter, set])

  const setStatus = (status: LocationStatus | 'all') => set({ locationFilter: { ...filter, status } })
  const setQuery = (query: string) => set({ locationFilter: { ...filter, query } })
  const toggleTag = (tag: string) =>
    set({ locationFilter: { ...filter, tags: filter.tags.includes(tag) ? filter.tags.filter((t) => t !== tag) : [...filter.tags, tag] } })
  const query = filter.query ?? ''

  return (
    <>
      <div className="panel-body">
        <div className="row">
          <button className="btn primary grow" onClick={() => void saveCurrentView({ edit: true })}>
            <Icon name="plus" size={14} /> Save current view
          </button>
          {shotCount > 0 && (
            <button
              className="btn"
              title={`Compare saved viewfinder compositions (${shortcutLabel('Shift+C')})`}
              onClick={() => set({ compositionsOpen: true })}
            >
              <Icon name="compare" size={14} /> {shotCount}
            </button>
          )}
        </div>
        <label className="switch" title="Opening the location again also restores the date and time">
          <input type="checkbox" checked={includeTime} onChange={(e) => patch((d) => void (d.bookmarkIncludeTime = e.target.checked))} />
          Save the date and time too
        </label>
        <button className="btn" title="Import routes or tracks from GPX files, such as those komoot exports. Dropping them on the window works too." onClick={pickGpxFiles}>
          <Icon name="route" size={14} /> Import GPX
        </button>
        {bookmarks.length > 0 && (
          <div className="location-filters">
            <div className="location-search">
              <Icon name="search" size={13} />
              <input
                className="input grow"
                type="search"
                aria-label="Filter locations"
                placeholder="Search name, notes, best time, tags…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="icon-btn small" aria-label="Clear search" title="Clear search" onClick={() => setQuery('')}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
            <div className="segmented" role="group" aria-label="Filter by status">
              {(['all', 'to-visit', 'visited'] as const).map((s) => (
                <button key={s} className={filter.status === s ? 'active' : ''} aria-pressed={filter.status === s} onClick={() => setStatus(s)}>
                  {s === 'all' ? 'All' : STATUS_LABEL[s]}
                </button>
              ))}
            </div>
            {tags.length > 0 && (
              <div className="tag-row" role="group" aria-label="Filter by tag">
                {tags.map(({ tag, count }) => (
                  <button
                    key={tag}
                    className={`tag ${filter.tags.includes(tag) ? 'active' : ''}`}
                    aria-pressed={filter.tags.includes(tag)}
                    title={`${count} location${count === 1 ? '' : 's'}`}
                    onClick={() => toggleTag(tag)}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="scroll" style={{ padding: '0 8px 10px' }}>
        {bookmarks.length === 0 && (
          <div className="muted" style={{ padding: '6px 8px 10px' }}>
            No saved locations yet. Press <span className="kbd">{shortcutLabel('Mod+B')}</span> to save the current view.
          </div>
        )}
        {bookmarks.length > 0 && shown.length === 0 && (
          <div className="muted" style={{ padding: '6px 8px 10px' }}>
            No location matches the filter.
          </div>
        )}
        {shown.map((b) => (
          <LocationRow key={b.id} location={b} />
        ))}
        {routes.length > 0 && (
          <>
            <div className="list-heading">Routes</div>
            {[...routes].reverse().map((r) => (
              <RouteRow key={r.id} route={r} />
            ))}
          </>
        )}
        {general.length > 0 && (
          <>
            <div className="list-heading">Saved profiles</div>
            {general.map((p) => (
              <ProfileRow key={p.id} profile={p} />
            ))}
          </>
        )}
      </div>
    </>
  )
}

function LocationRow({ location: b }: { location: Bookmark }) {
  const set = useAppStore((s) => s.set)
  const time = savedTime(b)
  const cover = b.photos[0]
  const detail = [b.tags.join(', '), time].filter(Boolean).join(' · ')
  return (
    <div
      className="bookmark location-row"
      role="button"
      tabIndex={0}
      title="Fly there and restore its time"
      onClick={() => flyToBookmark(b)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          flyToBookmark(b)
        }
      }}
    >
      <span className={`status-dot ${b.status}`} title={STATUS_LABEL[b.status]} aria-label={STATUS_LABEL[b.status]} />
      <div className="name">
        {b.name}
        {detail && <div className="small faint">{detail}</div>}
      </div>
      {cover && <img className="location-cover" src={photoUrl(thumbFile(cover))} alt="" loading="lazy" decoding="async" />}
      <div className="actions">
        <button
          className="icon-btn small"
          title="Edit notes, tags, photos"
          aria-label={`Edit ${b.name}`}
          onClick={(e) => {
            e.stopPropagation()
            set({ activeLocation: b.id })
          }}
        >
          <Icon name="edit" size={14} />
        </button>
      </div>
    </div>
  )
}

/** A text field saved when it loses focus (and, for long text, shortly after typing stops). */
function DraftField({
  value,
  onCommit,
  multiline,
  ...rest
}: {
  value: string
  onCommit: (value: string) => void
  multiline?: boolean
  placeholder?: string
  maxLength?: number
  'aria-label': string
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const timer = useRef<number | null>(null)
  const latest = useRef({ draft, value, onCommit })
  useEffect(() => {
    latest.current = { draft, value, onCommit }
  })
  const commit = useRef(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    const { draft: d, value: v, onCommit: fn } = latest.current
    if (d !== v) fn(d)
  }).current
  // Leaving the editor (or switching location) still saves what was typed.
  useEffect(() => commit, [commit])
  // A change saved elsewhere shows unless an edit is pending here.
  const [shown, setShown] = useState(value)
  if (shown !== value) {
    setShown(value)
    if (timer.current === null) setDraft(value)
  }
  const onChange = (next: string) => {
    setDraft(next)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(commit, 800)
  }
  return multiline ? (
    <textarea className="input textarea" value={draft} onChange={(e) => onChange(e.target.value)} onBlur={commit} rows={5} {...rest} />
  ) : (
    <input
      className="input"
      value={draft}
      onChange={(e) => onChange(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
      {...rest}
    />
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="loc-field">
      <div className="loc-field-label">{label}</div>
      {children}
    </div>
  )
}

function LocationEditor({ location: b }: { location: Bookmark }) {
  const set = useAppStore((s) => s.set)
  const togglePanel = useAppStore((s) => s.togglePanel)
  const format = useAppStore((s) => s.settings.coordFormat)
  const allProfiles = useAppStore((s) => s.profiles)
  const allShots = useAppStore((s) => s.shots)
  const profiles = useMemo(() => allProfiles.filter((p) => p.locationId === b.id), [allProfiles, b.id])
  const locationShots = useMemo(() => allShots.filter((s) => s.locationId === b.id).reverse(), [allShots, b.id])
  const hasPath = useAppStore((s) => !s.profile.active && s.profile.points.length > 1 && !s.profile.savedId)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const time = savedTime(b)

  return (
    <>
      <div className="panel-header">
        <button className="icon-btn small" title="Back to all locations" aria-label="Back to all locations" onClick={() => set({ activeLocation: null })}>
          <Icon name="chevronLeft" size={15} />
        </button>
        <h2>Location</h2>
        <button className="icon-btn small" title="Close" aria-label="Close saved locations" onClick={() => (set({ activeLocation: null }), togglePanel('bookmarks', false))}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="scroll location-editor">
        <DraftField aria-label="Name" className="input location-name" value={b.name} maxLength={200} onCommit={(name) => void updateLocation(b.id, { name })} />
        <div className="row">
          <div className="segmented" role="group" aria-label="Status">
            {(['to-visit', 'visited'] as const).map((s) => (
              <button key={s} className={b.status === s ? 'active' : ''} aria-pressed={b.status === s} onClick={() => void updateLocation(b.id, { status: s })}>
                <span className={`status-dot ${s}`} /> {STATUS_LABEL[s]}
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <button className="btn grow" onClick={() => flyToBookmark(b)} title="Fly to the saved view and restore its time">
            <Icon name="pin" size={14} /> Fly there
          </button>
          <button className="btn grow" onClick={() => void setLocationToCurrentView(b.id)} title="Replace the saved view, time and spot with the current ones">
            Use current view
          </button>
          <button
            className="icon-btn"
            title="Copy photoearth:// view link"
            aria-label="Copy view link"
            onClick={() => void copyBookmarkViewLink(b)}
          >
            <Icon name="link" size={15} />
          </button>
        </div>
        <div className="small faint">
          {formatLatLon(b.position.latitude, b.position.longitude, format)}
          {time && ` · opens at ${time} (${b.time!.timeZone})`}
          {b.time && (
            <button className="link-btn" onClick={() => void updateLocation(b.id, { time: null })}>
              forget time
            </button>
          )}
        </div>

        <Field label="Best time">
          <DraftField aria-label="Best time" value={b.bestTime} maxLength={MAX_BEST_TIME} placeholder="e.g. Sunrise, late October, after snow" onCommit={(bestTime) => void updateLocation(b.id, { bestTime })} />
        </Field>
        <Field label="Tags">
          <TagEditor location={b} />
        </Field>
        <Field label="Notes">
          <DraftField aria-label="Notes" multiline value={b.notes} maxLength={MAX_NOTES} placeholder="Access, parking, compositions, hazards…" onCommit={(notes) => void updateLocation(b.id, { notes })} />
        </Field>
        <Field label={`Photos${b.photos.length ? ` (${b.photos.length})` : ''}`}>
          <PhotoGrid location={b} />
        </Field>
        <Field label={`Compositions${locationShots.length ? ` (${locationShots.length})` : ''}`}>
          {locationShots.map((shot) => (
            <LocationShotRow
              key={shot.id}
              shot={shot}
              onOpenCompositions={() => set({ compositionsInspectId: shot.id, compositionsOpen: true })}
            />
          ))}
          {locationShots.length === 0 && (
            <div className="small faint">Capture in Viewfinder (C) while this location is open, or link one in Compositions.</div>
          )}
        </Field>
        <Field label="Elevation profiles">
          {profiles.map((p) => (
            <ProfileRow key={p.id} profile={p} />
          ))}
          {profiles.length === 0 && !hasPath && <div className="small faint">Draw a path (P), then save it here from the profile panel.</div>}
          {hasPath && (
            <button className="btn" onClick={() => void saveProfile(defaultProfileName(), b.id)} title="Save the path drawn on the map with this location">
              <Icon name="plus" size={14} /> Save drawn path here
            </button>
          )}
        </Field>

        <div className="row" style={{ marginTop: 6 }}>
          {confirmDelete ? (
            <>
              <span className="small grow">
                Delete with {b.photos.length} photo{b.photos.length === 1 ? '' : 's'}
                {profiles.length ? ` and ${profiles.length} profile${profiles.length === 1 ? '' : 's'}` : ''}?
              </span>
              <button className="btn danger" onClick={() => void deleteLocation(b.id)}>
                Delete
              </button>
              <button className="btn ghost" onClick={() => setConfirmDelete(false)}>
                Keep
              </button>
            </>
          ) : (
            <button className="btn ghost danger" onClick={() => setConfirmDelete(true)}>
              <Icon name="trash" size={14} /> Delete location
            </button>
          )}
        </div>
      </div>
    </>
  )
}

function TagEditor({ location: b }: { location: Bookmark }) {
  const all = useAppStore((s) => s.bookmarks)
  const [draft, setDraft] = useState('')
  const suggestions = useMemo(() => tagCounts(all).map((t) => t.tag).filter((t) => !b.tags.includes(t)), [all, b.tags])
  const add = (raw: string) => {
    const next = raw
      .split(',')
      .map(normalizeTag)
      .filter((t) => t && !b.tags.includes(t))
    if (next.length) void updateLocation(b.id, { tags: [...b.tags, ...next] })
    setDraft('')
  }
  return (
    <div className="tag-editor">
      {b.tags.map((t) => (
        <span key={t} className="tag active">
          {t}
          <button aria-label={`Remove tag ${t}`} onClick={() => void updateLocation(b.id, { tags: b.tags.filter((x) => x !== t) })}>
            <Icon name="close" size={11} />
          </button>
        </span>
      ))}
      <input
        className="tag-input"
        aria-label="Add tag"
        placeholder={b.tags.length ? 'Add tag' : 'Add tags: sunrise, lake…'}
        list={`tags-${b.id}`}
        value={draft}
        onChange={(e) => {
          // Typing or pasting a comma completes a tag.
          if (e.target.value.includes(',')) add(e.target.value)
          else setDraft(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') add(draft)
          else if (e.key === 'Backspace' && !draft && b.tags.length) void updateLocation(b.id, { tags: b.tags.slice(0, -1) })
        }}
        onBlur={() => draft.trim() && add(draft)}
      />
      <datalist id={`tags-${b.id}`}>
        {suggestions.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </div>
  )
}

function PhotoGrid({ location: b }: { location: Bookmark }) {
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const confirming = b.photos.find((p) => p.id === confirmId)
  const run = (job: () => Promise<void>) => {
    setBusy(true)
    void job().finally(() => setBusy(false))
  }
  const add = (files: FileList | null) => {
    if (files?.length) run(() => addPhotoFiles(b.id, Array.from(files)))
  }
  return (
    <div
      className={`photo-drop ${dragging ? 'dragging' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        add(e.dataTransfer.files)
      }}
    >
      {b.photos.length > 0 && (
        <div className="photo-grid">
          {b.photos.map((p) => (
            <div key={p.id} className="photo-thumb">
              <button className="photo-open" title={p.name} aria-label={`Show ${p.name}`} onClick={() => appState().set({ photoViewer: { locationId: b.id, photoId: p.id } })}>
                <img src={photoUrl(thumbFile(p))} alt={p.name} loading="lazy" decoding="async" />
              </button>
              <button className="photo-remove" title="Remove photo" aria-label={`Remove ${p.name}`} onClick={() => setConfirmId(p.id)}>
                <Icon name="close" size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
      {confirming && (
        <div className="row" style={{ marginBottom: 6 }}>
          <span className="small grow">Remove {confirming.name}?</span>
          <button className="btn danger" onClick={() => void removePhoto(b.id, confirming.id)}>
            Remove
          </button>
          <button className="btn ghost" onClick={() => setConfirmId(null)}>
            Keep
          </button>
        </div>
      )}
      <button className="btn" disabled={busy} onClick={() => run(() => pickPhotos(b.id))}>
        <Icon name="plus" size={14} /> {busy ? 'Adding…' : 'Add photos'}
      </button>
      <span className="small faint"> or drop images here</span>
    </div>
  )
}

function LocationShotRow({ shot, onOpenCompositions }: { shot: SavedShot; onOpenCompositions: () => void }) {
  const t = utcToZoned(Date.parse(shot.time.utc), shot.time.timeZone)
  return (
    <div
      className="bookmark location-shot-row"
      role="button"
      tabIndex={0}
      title="Reconstruct this exact view in the viewfinder"
      onClick={() => restoreShot(shot)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          restoreShot(shot)
        }
      }}
    >
      <img className="location-shot-thumb" src={photoUrl(thumbFile(shot))} alt="" loading="lazy" decoding="async" />
      <div className="name">
        {shot.name}
        <div className="small faint">
          {lensSummary(shot.viewfinder)} · {formatShortDate(t.date)} {formatClock(t.minutes)}
        </div>
      </div>
      <div className="actions">
        <button
          className="icon-btn small"
          title="Open in Compositions"
          aria-label={`Open ${shot.name} in Compositions`}
          onClick={(e) => {
            e.stopPropagation()
            onOpenCompositions()
          }}
        >
          <Icon name="compare" size={14} />
        </button>
      </div>
    </div>
  )
}

function ProfileRow({ profile: p }: { profile: SavedProfile }) {
  return (
    <SavedRow
      name={p.name}
      kind="profile"
      title="Reopen this profile"
      detail={`${p.points.length} points`}
      icon={<Icon name="profile" size={15} style={{ flex: 'none', opacity: 0.7 }} />}
      onOpen={() => openProfile(p)}
      onRename={(name) => void renameProfile(p.id, name)}
      onDelete={() => void deleteProfile(p.id)}
    />
  )
}

function RouteRow({ route: r }: { route: SavedRoute }) {
  const units = useAppStore((s) => s.settings.units)
  const exaggerated = useAppStore((s) => s.settings.verticalExaggeration !== 1)
  const { lines } = r
  const { length, ascent } = useMemo(() => routeStats({ lines }), [lines])
  const detail = [formatDistance(length, units), ascent !== null && `${formatElevation(ascent, units)} up`, r.visible && exaggerated && 'hidden while heights are exaggerated']
  return (
    <SavedRow
      name={r.name}
      kind="route"
      title="Fly there and show it on the map"
      detail={detail.filter(Boolean).join(' · ')}
      icon={<Icon name="route" size={15} style={{ flex: 'none', color: ROUTE_COLORS[r.color], opacity: r.visible ? 1 : 0.5 }} />}
      onOpen={() => void openRoute(r)}
      onRename={(name) => void updateRoute(r.id, { name })}
      onDelete={() => void deleteRoute(r.id)}
    >
      <input
        type="checkbox"
        title="Show on the map"
        aria-label={`Show ${r.name} on the map`}
        checked={r.visible}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => void updateRoute(r.id, { visible: e.target.checked })}
      />
    </SavedRow>
  )
}

/** A saved thing that opens with a click and can be renamed and deleted in place. */
function SavedRow({
  name,
  kind,
  title,
  detail,
  icon,
  onOpen,
  onRename,
  onDelete,
  children
}: {
  name: string
  kind: 'profile' | 'route'
  title: string
  detail: string
  icon: ReactNode
  onOpen: () => void
  onRename: (name: string) => void
  onDelete: () => void
  children?: ReactNode
}) {
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [draft, setDraft] = useState(name)
  const commit = () => {
    if (draft.trim() && draft.trim() !== name) onRename(draft.trim())
    setEditing(false)
  }
  return (
    <div
      className="bookmark profile-row"
      role="button"
      tabIndex={0}
      title={title}
      onClick={() => !editing && !confirmDelete && onOpen()}
      onKeyDown={(e) => {
        if (!editing && !confirmDelete && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      {icon}
      {editing ? (
        <input
          className="input grow"
          autoFocus
          aria-label={kind === 'profile' ? 'Profile name' : 'Route name'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
            if (e.key === 'Escape') setEditing(false)
            e.stopPropagation()
          }}
        />
      ) : (
        <div className="name">
          {name}
          <div className="small faint">{confirmDelete ? `Delete this ${kind}?` : detail}</div>
        </div>
      )}
      {confirmDelete && (
        <>
          <button className="btn danger" onClick={onDelete}>
            Delete
          </button>
          <button
            className="btn ghost"
            onClick={(e) => {
              e.stopPropagation()
              setConfirmDelete(false)
            }}
          >
            Keep
          </button>
        </>
      )}
      {!editing && !confirmDelete && (
        <div className="actions">
          <button
            className="icon-btn small"
            title="Rename"
            aria-label={`Rename ${name}`}
            onClick={(e) => {
              e.stopPropagation()
              setDraft(name)
              setEditing(true)
            }}
          >
            <Icon name="edit" size={14} />
          </button>
          <button
            className="icon-btn small"
            title="Delete"
            aria-label={`Delete ${name}`}
            onClick={(e) => {
              e.stopPropagation()
              setConfirmDelete(true)
            }}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      )}
      {!editing && !confirmDelete && children}
    </div>
  )
}

/** A reference photo at full size, with the location's others a click or arrow key away. */
export function PhotoViewer() {
  const viewer = useAppStore((s) => s.photoViewer)
  const location = useAppStore((s) => (viewer ? s.bookmarks.find((b) => b.id === viewer.locationId) : undefined))
  const index = location?.photos.findIndex((p) => p.id === viewer?.photoId) ?? -1
  if (!location || index < 0) return null
  return <PhotoDialog location={location} index={index} />
}

function PhotoDialog({ location, index }: { location: Bookmark; index: number }) {
  const set = useAppStore((s) => s.set)
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref)
  const photos = location.photos
  const photo = photos[index]
  const go = (d: number) => set({ photoViewer: { locationId: location.id, photoId: photos[(index + d + photos.length) % photos.length].id } })
  return (
    <div
      className="scrim center photo-viewer"
      onClick={() => set({ photoViewer: null })}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(-1)
        else if (e.key === 'ArrowRight') go(1)
        else return
        e.preventDefault()
      }}
    >
      <div ref={ref} className="photo-frame" role="dialog" aria-modal="true" aria-label={`${location.name}: ${photo.name}`} onClick={(e) => e.stopPropagation()}>
        <img src={photoUrl(photo.file)} alt={photo.name} decoding="async" />
        <div className="row photo-caption">
          <span className="grow">
            {photo.name}
            <span className="faint">
              {' '}
              · {photo.width} × {photo.height} · {index + 1} / {photos.length}
            </span>
          </span>
          {photos.length > 1 && (
            <>
              <button className="icon-btn small" aria-label="Previous photo" onClick={() => go(-1)}>
                <Icon name="chevronLeft" size={15} />
              </button>
              <button className="icon-btn small" aria-label="Next photo" onClick={() => go(1)}>
                <Icon name="chevronRight" size={15} />
              </button>
            </>
          )}
          <button className="icon-btn small" aria-label="Close photo" onClick={() => set({ photoViewer: null })}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
