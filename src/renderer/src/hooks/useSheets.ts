// Panels that share a place on screen show one at a time: the side panel (saved locations,
// layers, shot alignment) and the tool panel above the time bar (horizon, visible area,
// elevation profile, viewfinder). The one opened last is in front; the others stay open (the
// horizon keeps its observer) and come back when the front one closes, or when their tab,
// button or shortcut is used. The phone layout (iOS, compact width or height; see ios.css)
// goes further: every panel, the time included, shares one sheet.
import { useEffect, useSyncExternalStore } from 'react'
import { appState, useAppStore, type AppState, type Sheet } from '../store/appStore'

const SHEETS: Sheet[] = ['time', 'layers', 'bookmarks', 'alignment', 'horizon', 'viewshed', 'profile', 'viewfinder']

/** The tools that take turns in the panel above the time bar. */
export const BOTTOM_SHEETS: Sheet[] = ['horizon', 'viewshed', 'profile', 'viewfinder']
const SIDE_SHEETS: Sheet[] = ['bookmarks', 'layers', 'alignment']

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

/** Another panel in the same place is in front of this one (`stack`: front last). */
export function isCovered(stack: Sheet[], sheet: Sheet): boolean {
  const group = [BOTTOM_SHEETS, SIDE_SHEETS].find((g) => g.includes(sheet))
  const at = stack.indexOf(sheet)
  return !!group && at >= 0 && stack.slice(at + 1).some((s) => group.includes(s))
}

/** Keeps `sheetStack` and `sheetFront` up to date as panels open and close. Mount once (App). */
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
      const same = order.length === s.sheetStack.length && order.every((x, i) => x === s.sheetStack[i])
      if (front !== s.sheetFront || !same) s.set({ sheetFront: front, sheetStack: order })
    }
    update(appState())
    return useAppStore.subscribe(update)
  }, [])
}

/**
 * Props for a panel's root element. `data-covered`: hidden behind another panel in the same
 * place. `data-behind`: not the front panel, which hides it in the phone layout.
 */
export function useSheet(sheet: Sheet): { 'data-sheet': Sheet; 'data-behind'?: ''; 'data-covered'?: '' } {
  const behind = useAppStore((s) => s.sheetFront !== null && s.sheetFront !== sheet)
  const covered = useAppStore((s) => isCovered(s.sheetStack, sheet))
  return { 'data-sheet': sheet, ...(behind && { 'data-behind': '' as const }), ...(covered && { 'data-covered': '' as const }) }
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
 * A panel that is open but hidden behind another comes forward (instead of closing, for its
 * button or shortcut). Returns true when it did.
 */
export function bringSheetForward(sheet: Sheet): boolean {
  const s = appState()
  if (!isSheetOpen(s, sheet) || s.sheetFront === sheet) return false
  if (!compactNow() && !isCovered(s.sheetStack, sheet)) return false
  s.set({ sheetFront: sheet })
  return true
}
