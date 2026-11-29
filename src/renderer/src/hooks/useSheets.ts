// The phone layout (iOS, compact width or height; see ios.css): every tool panel opens in the
// same sheet, one at a time. The panel opened last is in front; the others stay open (the
// horizon keeps its observer, the time keeps playing) and come back when the front one closes
// or their toolbar button is tapped.
import { useEffect, useSyncExternalStore } from 'react'
import { appState, useAppStore, type AppState, type Sheet } from '../store/appStore'

const SHEETS: Sheet[] = ['time', 'layers', 'bookmarks', 'alignment', 'horizon', 'viewshed', 'profile', 'viewfinder']

/** Matches the compact rules in ios.css. */
const COMPACT_QUERY = '(max-width: 640px), (max-height: 500px)'

export function isSheetOpen(s: AppState, sheet: Sheet): boolean {
  switch (sheet) {
    case 'time':
    case 'layers':
    case 'bookmarks':
      return s.panels[sheet]
    case 'alignment':
      return s.alignment.open
    case 'horizon':
      return s.horizon.open
    case 'viewshed':
      return s.viewshed.open
    case 'profile':
      return s.profile.active || s.profile.samples.length > 0 || s.profile.loading || s.profile.points.length >= 2
    case 'viewfinder':
      return s.viewfinder
  }
}

/**
 * The order panels were brought forward in, given the previous order: newly opened panels go
 * last (in front), closed ones drop out, and `front` (picked from the toolbar) moves last.
 */
export function sheetOrder(previous: Sheet[], open: Sheet[], front: Sheet | null): Sheet[] {
  const added = open.filter((s) => !previous.includes(s))
  const kept = previous.filter((s) => open.includes(s) && s !== front)
  const picked = front && open.includes(front) && !added.includes(front) ? [front] : []
  return [...kept, ...picked, ...added]
}

/** Keeps `sheetFront` on the panel opened (or picked) last. Mount once (App). */
export function useSheetFront(): void {
  useEffect(() => {
    let order: Sheet[] = []
    const update = (s: AppState) => {
      order = sheetOrder(
        order,
        SHEETS.filter((x) => isSheetOpen(s, x)),
        s.sheetFront
      )
      const front = order.at(-1) ?? null
      if (front !== s.sheetFront) s.set({ sheetFront: front })
    }
    update(appState())
    return useAppStore.subscribe(update)
  }, [])
}

/** Props for a panel's root element: on a phone, panels behind the front one are hidden. */
export function useSheet(sheet: Sheet): { 'data-sheet': Sheet; 'data-behind'?: '' } {
  const behind = useAppStore((s) => s.sheetFront !== null && s.sheetFront !== sheet)
  return behind ? { 'data-sheet': sheet, 'data-behind': '' } : { 'data-sheet': sheet }
}

function subscribeCompact(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => undefined
  const query = matchMedia(COMPACT_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function compactNow(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.platform === 'ios' && typeof matchMedia === 'function' && matchMedia(COMPACT_QUERY).matches
}

/** The phone layout is on (iOS on a compact screen, either orientation). */
export function useCompactLayout(): boolean {
  return useSyncExternalStore(subscribeCompact, compactNow, () => false)
}

/**
 * A toolbar button's tap in the phone layout: a panel open behind the front one comes forward
 * instead of closing. Returns true when it did.
 */
export function bringSheetForward(sheet: Sheet): boolean {
  const s = appState()
  if (!compactNow() || !isSheetOpen(s, sheet) || s.sheetFront === sheet) return false
  s.set({ sheetFront: sheet })
  return true
}
