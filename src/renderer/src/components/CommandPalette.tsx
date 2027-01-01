import { useEffect, useMemo, useRef, useState } from 'react'
import type { PlaceSuggestion, ResolvedMapsLink, Result } from '@shared/types'
import { getCommands, type Command } from '../commands'
import { getEngine } from '../engine/instance'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { flyToBookmark, openProfile } from '../lib/locations'
import { openRoute } from '../lib/routeImport'
import { openShot } from '../lib/shots'
import { coordinateProblem, formatLatLon, isShortMapsLink, parseLocationInput } from '@shared/coords'
import { isViewLink, parseViewLink } from '@shared/viewLink'
import { PlacesSession } from '../lib/places'
import { resolveShortLink } from '../lib/shortLinks'
import { formatClock, formatShortDate, utcToZoned } from '../lib/time'
import { BAD_VIEW_LINK, openViewLink } from '../lib/viewLinks'
import { useAppStore, appState } from '../store/appStore'
import { Icon, type IconName } from './Icon'

interface Item {
  key: string
  group: string
  icon: IconName
  title: string
  subtitle?: string
  hint?: string
  /** Keep the palette open after executing (e.g. searching Google Places in-place). */
  keepOpen?: boolean
  run: () => void | Promise<void>
}

function matches(query: string, ...fields: Array<string | undefined>): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const hay = fields.filter(Boolean).join(' ').toLowerCase()
  const tokens = q.split(/\s+/)
  if (!tokens.every((t) => hay.includes(t))) return 0
  return hay.startsWith(q) ? 3 : (fields[0] ?? '').toLowerCase().includes(q) ? 2 : 1
}

export function CommandPalette() {
  const open = useAppStore((s) => s.paletteOpen)
  return open ? <PaletteDialog /> : null
}

interface PlacesResult {
  /** The trimmed query these results answer. */
  query: string
  places: PlaceSuggestion[]
  error: string | null
}

const NO_SUGGESTIONS: PlaceSuggestion[] = []

interface ShortLinkResult {
  /** The trimmed query (a short link) this answers. */
  link: string
  result: Result<ResolvedMapsLink>
}

const MAPS_LINK_DETAIL = 'From Google Maps link'
const SHORT_LINK_DEBOUNCE_MS = 250

function PaletteDialog() {
  const set = useAppStore((s) => s.set)
  const bookmarks = useAppStore((s) => s.bookmarks)
  const profiles = useAppStore((s) => s.profiles)
  const routes = useAppStore((s) => s.routes)
  const shots = useAppStore((s) => s.shots)
  const hasGoogleKey = useAppStore((s) => !!s.keys.googleApiKey)
  const target = useAppStore((s) => s.target)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const [result, setResult] = useState<PlacesResult | null>(null)
  /** The query of the place search under way. */
  const [pending, setPending] = useState<string | null>(null)
  const [shortLink, setShortLink] = useState<ShortLinkResult | null>(null)
  const session = useMemo(() => new PlacesSession(), [])
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const close = () => set({ paletteOpen: false })
  useDialogFocus(dialogRef)

  const q = query.trim()
  const viewLink = useMemo(() => parseViewLink(q), [q])
  const viewLinkError = !viewLink && isViewLink(q) ? BAD_VIEW_LINK : null
  const coords = useMemo(() => (q && !isViewLink(q) ? parseLocationInput(q) : null), [q])
  // Text that reads as coordinates but isn't a valid location is explained, never sent to
  // address search ("91, 181" is not a street address).
  const coordError = q && !coords && !isViewLink(q) ? coordinateProblem(q) : null
  // Short links carry no coordinates; the main process follows them to the full URL.
  const isShortLink = !coords && isShortMapsLink(q)
  const shortResult = isShortLink && shortLink?.link === q ? shortLink.result : null
  const resolving = isShortLink && !shortResult
  const shortCoords = shortResult?.ok ? shortResult.data.location : null
  const shortError = shortResult && !shortResult.ok ? shortResult.error.message : null
  const placesEligible = hasGoogleKey && !!q && !coords && !coordError && !isShortLink && !isViewLink(q)
  const searching = placesEligible && pending === q
  const answer = placesEligible && !searching && result?.query === q ? result : null
  const places = answer?.places ?? NO_SUGGESTIONS
  const placesError = answer?.error ?? null
  const noPlaces = !!answer && !placesError && places.length === 0
  /** Only search Google Places on explicit selection or button click (each search is billed). */
  const canSearch = placesEligible && !searching && (!answer || !!placesError)

  const searchPlaces = async () => {
    inputRef.current?.focus()
    if (!canSearch) return
    setPending(q)
    const bias = target ? { latitude: target.latitude, longitude: target.longitude } : undefined
    const res = await session.search(q, bias)
    if (!res) return
    setPending(null)
    setResult(res.ok ? { query: q, places: res.data, error: null } : { query: q, places: [], error: res.error.message })
  }
  const searchPlacesRef = useRef(searchPlaces)
  searchPlacesRef.current = searchPlaces

  // Debounced, so typing a link by hand doesn't request every prefix of it.
  useEffect(() => {
    if (!isShortLink) return
    let current = true
    const timer = window.setTimeout(async () => {
      const res = await resolveShortLink(q)
      if (current) setShortLink({ link: q, result: res })
    }, SHORT_LINK_DEBOUNCE_MS)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [q, isShortLink])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    if (viewLink) {
      out.push({
        key: 'view-link',
        group: 'Open view',
        icon: 'viewfinder',
        title: `${formatLatLon(viewLink.latitude, viewLink.longitude, 'decimal')} · ${viewLink.focal} mm`,
        subtitle: 'from PhotoEarth link',
        run: () => openViewLink(q)
      })
    } else if (coords) {
      out.push({
        key: 'coords',
        group: 'Go to coordinates',
        icon: 'pin',
        title: formatLatLon(coords.latitude, coords.longitude, 'decimal'),
        subtitle: coords.source === 'url' ? 'from Google Maps link' : coords.source === 'dms' ? 'DMS' : 'decimal degrees',
        run: () => getEngine()?.goToCoordinates(coords, coords.source === 'url' ? MAPS_LINK_DETAIL : 'Coordinates')
      })
    } else if (shortCoords) {
      out.push({
        key: 'coords',
        group: 'Go to coordinates',
        icon: 'pin',
        title: formatLatLon(shortCoords.latitude, shortCoords.longitude, 'decimal'),
        subtitle: 'from Google Maps short link',
        run: () => getEngine()?.goToCoordinates(shortCoords, MAPS_LINK_DETAIL)
      })
    } else if (resolving) {
      out.push({
        key: 'short',
        group: 'Go to coordinates',
        icon: 'clock',
        title: 'Resolving short link…',
        subtitle: 'Asking Google Maps where it leads',
        // Enter before the answer arrives still goes there once it does.
        run: async () => {
          const res = await resolveShortLink(q)
          if (res.ok) await getEngine()?.goToCoordinates(res.data.location, MAPS_LINK_DETAIL)
          else appState().showToast(res.error.message)
        }
      })
    }
    for (const p of places) {
      out.push({
        key: `place-${p.placeId}`,
        group: 'Places',
        icon: 'globe',
        title: p.mainText,
        subtitle: p.secondaryText,
        run: async () => {
          const res = await session.details(p.placeId)
          if (res.ok) await getEngine()?.goToPlace(res.data, { name: p.mainText, detail: p.secondaryText })
          else appState().showToast(res.error.message)
        }
      })
    }
    // Saved locations, found by name, tags, best time or notes.
    const bm = bookmarks
      .map((b) => ({ b, score: matches(q, b.name, b.tags.join(' '), b.bestTime, b.notes, b.status === 'visited' ? 'visited' : 'to visit') }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, q ? 6 : 5)
    for (const { b } of bm) {
      const subtitle = [b.status === 'visited' ? 'Visited' : 'To visit', b.tags.join(', ')].filter(Boolean).join(' · ')
      out.push({ key: `bm-${b.id}`, group: 'Saved locations', icon: 'bookmark', title: b.name, subtitle, run: () => flyToBookmark(b) })
    }
    if (q) {
      const names = new Map(bookmarks.map((b) => [b.id, b.name]))
      const found = shots
        .map((s) => ({ s, score: matches(q, s.name, s.notes, 'composition', names.get(s.locationId ?? '')) }))
        .filter((x) => x.score > 0)
        // Newest first among equals, as in the gallery.
        .reverse()
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
      for (const { s } of found) {
        const t = utcToZoned(Date.parse(s.time.utc), s.time.timeZone)
        const subtitle = [names.get(s.locationId ?? ''), `${formatShortDate(t.date)}, ${formatClock(t.minutes)}`].filter(Boolean).join(' · ')
        out.push({ key: `shot-${s.id}`, group: 'Saved compositions', icon: 'compare', title: s.name, subtitle, run: () => openShot(s.id) })
      }
      for (const p of profiles.filter((p) => matches(q, p.name, 'profile', names.get(p.locationId ?? '')) > 0).slice(0, 4)) {
        const at = p.locationId ? names.get(p.locationId) : undefined
        out.push({ key: `pr-${p.id}`, group: 'Saved profiles', icon: 'profile', title: p.name, subtitle: at, run: () => openProfile(p) })
      }
      for (const r of routes.filter((r) => matches(q, r.name, 'route gpx') > 0).slice(0, 4)) {
        out.push({ key: `route-${r.id}`, group: 'Routes', icon: 'route', title: r.name, run: () => void openRoute(r) })
      }
    }
    // Before anything is typed: the main tools only, rather than every command there is.
    if (!q) {
      for (const c of getCommands()) {
        if (c.suggest) out.push({ key: `cmd-${c.id}`, group: 'Suggestions', icon: c.suggest, title: c.title, hint: c.keys, run: c.run })
      }
      return out
    }
    const cmds = getCommands()
      .map((c: Command) => ({ c, score: matches(q, c.title, c.keywords, c.group) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
    for (const { c } of cmds) {
      out.push({ key: `cmd-${c.id}`, group: 'Commands', icon: c.suggest ?? 'command', title: c.title, hint: c.keys, run: c.run })
    }
    if (canSearch) {
      out.push({
        key: 'search-places',
        group: 'Places',
        icon: 'search',
        title: placesError ? `Retry Google Places search for “${q}”` : `Search Google Places for “${q}”`,
        subtitle: 'Search on Google Maps',
        keepOpen: true,
        run: () => searchPlacesRef.current()
      })
    }
    return out
  }, [q, viewLink, coords, shortCoords, resolving, places, bookmarks, profiles, routes, shots, session, canSearch, placesError])

  useEffect(() => setSelected(0), [q, places.length])
  const selectedIndex = items.length === 0 ? -1 : Math.min(selected, items.length - 1)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  const execute = (item: Item | undefined) => {
    if (!item) return
    if (!item.keepOpen) close()
    void item.run()
  }

  // Grouped for the accessibility tree: options inside labelled groups.
  const groups: Array<{ name: string; items: Array<{ item: Item; index: number }> }> = []
  items.forEach((item, index) => {
    const last = groups[groups.length - 1]
    if (last?.name === item.group) last.items.push({ item, index })
    else groups.push({ name: item.group, items: [{ item, index }] })
  })
  const optionId = (i: number) => `palette-option-${i}`
  const active = selectedIndex >= 0 ? items[selectedIndex] : undefined
  const status = resolving
    ? 'Resolving short link…'
    : searching
      ? 'Searching places…'
      : viewLinkError
        ? viewLinkError
      : coordError
        ? `Invalid coordinates. ${coordError}`
        : shortError
          ? `Short link not resolved. ${shortError}`
          : placesError
            ? placesError
            : noPlaces
              ? 'No places found'
            : active?.keepOpen
              ? 'Press Enter to search places'
            : items.length === 0
              ? 'No matches'
              : `${items.length} result${items.length === 1 ? '' : 's'}`

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={dialogRef} tabIndex={-1} className="panel palette" role="dialog" aria-modal="true" aria-label="Search and commands">
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={inputRef}
            value={query}
            placeholder={hasGoogleKey ? 'Search places, coordinates or commands' : 'Search coordinates, saved places or commands'}
            enterKeyHint={active?.keepOpen ? 'search' : 'go'}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setSelected((s) => Math.min(Math.max(0, items.length - 1), s + 1))
              else if (e.key === 'ArrowUp') setSelected((s) => Math.max(0, s - 1))
              else if (e.key === 'Enter') execute(active)
              else if (e.key === 'Escape') close()
              else return
              e.preventDefault()
              e.stopPropagation()
            }}
            role="combobox"
            aria-label="Search"
            aria-autocomplete="list"
            aria-expanded={items.length > 0}
            aria-controls="palette-listbox"
            aria-activedescendant={active ? optionId(selectedIndex) : undefined}
            aria-describedby="palette-status"
            spellCheck={false}
          />
          {resolving && (
            <span className="small faint" aria-hidden="true">
              resolving…
            </span>
          )}
          {(canSearch || searching) && (
            <button className="btn" disabled={searching} onClick={() => void searchPlaces()}>
              {searching ? 'Searching…' : 'Search'}
            </button>
          )}
        </div>
        <div id="palette-status" className="sr-only" role="status" aria-live="polite">
          {status}
        </div>
        <div className="palette-results" ref={listRef}>
          {coordError && (
            <div className="notice palette-notice">
              <strong>Invalid coordinates.</strong> {coordError}
            </div>
          )}
          {shortError && (
            <div className="notice palette-notice">
              <strong>Short link not resolved.</strong> {shortError}
            </div>
          )}
          {viewLinkError && <div className="notice palette-notice">{viewLinkError}</div>}
          {placesError && <div className="notice palette-notice">{placesError}</div>}
          {noPlaces && (
            <div className="muted" style={{ padding: '8px 10px' }}>
              No places found for “{q}”.
            </div>
          )}
          {items.length === 0 && !viewLinkError && !coordError && !shortError && !placesError && !noPlaces && (
            <div className="muted" style={{ padding: 14 }}>
              {searching ? 'Searching places…' : canSearch ? 'Press Enter to search places.' : 'No matches.'}
            </div>
          )}
          <div id="palette-listbox" role="listbox" aria-label="Results">
            {groups.map((group, g) => (
              <div key={group.name} role="group" aria-labelledby={`palette-group-${g}`}>
                <div className="palette-group" id={`palette-group-${g}`} role="presentation">
                  {group.name}
                </div>
                {group.items.map(({ item, index }) => (
                  <div
                    key={item.key}
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === selectedIndex}
                    className={`palette-item ${index === selectedIndex ? 'selected' : ''}`}
                    onMouseMove={() => setSelected(index)}
                    onClick={() => execute(item)}
                  >
                    <Icon name={item.icon} size={16} style={{ opacity: 0.7, flex: 'none' }} />
                    <span className="title">
                      {item.title}
                      {item.subtitle && <span className="sub">{item.subtitle}</span>}
                    </span>
                    {item.hint && <span className="kbd">{item.hint}</span>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="palette-footer" aria-hidden="true">
          <span>
            <span className="kbd">↑</span> <span className="kbd">↓</span> select
          </span>
          <span>
            <span className="kbd">Enter</span> {active?.keepOpen ? 'search places' : 'go'}
          </span>
          <span>
            <span className="kbd">Esc</span> close
          </span>
          <span style={{ marginLeft: 'auto' }}>Google Maps links work too</span>
        </div>
      </div>
    </div>
  )
}
