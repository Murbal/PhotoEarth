// Opening photoearth:// links, from the search box or handed over by the operating system.

import { parseViewLink } from '@shared/viewLink'
import { getEngine } from '../engine/instance'
import { appState } from '../store/appStore'

export const BAD_VIEW_LINK = 'This PhotoEarth link is incomplete or has invalid values.'

export async function openViewLink(text: string): Promise<void> {
  const link = parseViewLink(text)
  if (!link) return appState().showToast(BAD_VIEW_LINK)
  // A link that starts the app arrives before the map exists.
  for (let i = 0; !getEngine() && i < 300; i++) await new Promise((r) => setTimeout(r, 100))
  const engine = getEngine()
  if (!engine) return
  appState().set({ paletteOpen: false, compositionsOpen: false })
  await engine.openViewLink(link)
}
