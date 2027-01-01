import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { AlignmentPanel } from './components/AlignmentPanel'
import { Banners } from './components/Banners'
import { CommandPalette } from './components/CommandPalette'
import { CompositionsDialog } from './components/CompositionsDialog'
import { PartBoundary } from './components/ErrorBoundary'
import { HorizonPanel } from './components/HorizonPanel'
import { LayersPanel } from './components/LayersPanel'
import { LocationsPanel, PhotoViewer } from './components/LocationsPanel'
import { MapView } from './components/MapView'
import { Onboarding } from './components/Onboarding'
import { Crosshair, FpsIndicator, InspectCard, LoadingBar, StatusChips, Toast } from './components/Overlays'
import { ProfilePanel } from './components/ProfilePanel'
import { NavControls, ToolRail, ToolTabs } from './components/Rail'
import { SettingsDialog } from './components/SettingsDialog'
import { ShortcutsOverlay } from './components/ShortcutsOverlay'
import { StatusBar } from './components/StatusBar'
import { TimePanel } from './components/TimePanel'
import { TopBar } from './components/TopBar'
import { ViewfinderFrame, ViewfinderPanel } from './components/Viewfinder'
import { FaceLightPanel } from './components/FaceLightPanel'
import { HomeRangePanel } from './components/HomeRangePanel'
import { ViewshedPanel } from './components/ViewshedPanel'
import { runCommand, toggleSheet } from './commands'
import { getEngine } from './engine/instance'
import { useForecastFeed } from './hooks/useForecastFeed'
import { CLOSED_MODALS, useShortcuts } from './hooks/useShortcuts'
import { isTypingTarget } from './lib/focusKeys'
import { viewfinderCut } from './lib/lens'
import { saveCurrentView } from './lib/locations'
import { importGpxFiles } from './lib/routeImport'
import { captureViewfinderShot } from './lib/shots'
import { openViewLink } from './lib/viewLinks'
import { appState, useAppStore } from './store/appStore'
import { useSheetFront } from './hooks/useSheets'

async function boot(): Promise<void> {
  const api = window.photoearth
  const [info, settings, keys, secrets, bookmarks, profiles, routes, shots] = await Promise.all([
    api.info(),
    api.settings.get(),
    api.keys.get(),
    api.keys.status(),
    api.bookmarks.list(),
    api.profiles.list(),
    api.routes.list(),
    api.shots.list()
  ])
  appState().set({
    // Overlays are for a look at one thing: every launch starts without one.
    settings: { ...settings, overlay: 'none' },
    keys,
    secrets,
    bookmarks,
    profiles,
    routes,
    shots,
    disable3dTiles: !!info.disable3dTiles,
    onboardingOpen: !settings.onboardingComplete,
    booted: true
  })
  if (info.bookmarksUnreadable) {
    appState().postBanner({
      id: 'bookmarks-unreadable',
      level: 'warning',
      title: 'Saved locations couldn’t be read',
      message:
        info.bookmarksUnreadable === 'set-aside'
          ? 'The file was set aside as bookmarks.json.corrupt-… in the app’s data folder, and a new list was started. Your photos were kept.'
          : 'bookmarks.json couldn’t be set aside either, so it was left untouched and your photos were kept. New locations are saved only once the file can be moved.'
    })
  }
}

function usePersistence(): void {
  useEffect(() => {
    let timer: number | null = null
    const unsubscribe = useAppStore.subscribe(
      (s) => s.settings,
      (settings) => {
        if (timer !== null) window.clearTimeout(timer)
        timer = window.setTimeout(() => void window.photoearth.settings.set(settings), 400)
      }
    )
    const flush = () => {
      // Text fields save when they lose focus, which closing the window doesn't cause.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      const engine = getEngine()
      const settings = structuredClone(appState().settings)
      if (engine) settings.lastCamera = engine.currentView()
      window.photoearth.settings.flush(settings)
    }
    window.addEventListener('beforeunload', flush)
    return () => {
      unsubscribe()
      window.removeEventListener('beforeunload', flush)
    }
  }, [])
}

function useMenuCommands(): void {
  useEffect(
    () =>
      window.photoearth.onMenuCommand((command) => {
        const s = appState()
        const blocked = s.isModalOpen() || isTypingTarget(document.activeElement)
        switch (command) {
          case 'open-settings':
            if (s.onboardingOpen) return
            return s.set({ ...CLOSED_MODALS, settingsOpen: true })
          case 'open-palette':
            if (s.onboardingOpen) return
            return s.set(s.paletteOpen ? { paletteOpen: false } : { ...CLOSED_MODALS, paletteOpen: true })
          case 'open-shortcuts':
            if (s.onboardingOpen) return
            return s.set({ ...CLOSED_MODALS, shortcutsOpen: true })
          case 'open-compositions':
            if (s.onboardingOpen) return
            return s.set({ ...CLOSED_MODALS, compositionsOpen: true })
          case 'toggle-fps':
            return runCommand('toggle-fps')
          case 'save-bookmark':
            if (blocked) return
            return void saveCurrentView()
          case 'toggle-bookmarks':
            if (blocked) return
            return toggleSheet('bookmarks')
          case 'toggle-time-panel':
            if (blocked) return
            return toggleSheet('time')
          case 'toggle-viewfinder':
            if (blocked) return
            return runCommand('toggle-viewfinder')
          case 'capture-viewfinder':
            if (blocked) return
            return void captureViewfinderShot()
        }
      }),
    []
  )
}

/** GPX files can be dropped anywhere in the window, except where photos or compositions go. */
function useGpxDrop(): void {
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (!e.defaultPrevented && e.dataTransfer?.types.includes('Files') && !appState().isModalOpen()) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.files.length || appState().isModalOpen()) return
      e.preventDefault()
      void importGpxFiles(e.dataTransfer.files)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])
}

/** The tool rail and its gaps; the search and the side panels start here. */
const LEFT = 92
/** The camera controls and their gaps. */
const RIGHT = 72
const SIDE_PANEL = 320
const GAP = 12
const MIN_STACK_WIDTH = 440
const STACK_BOTTOM = 40

/**
 * Keeps the bottom stack (open tool, time bar) clear of the side panel (locations, layers,
 * shot alignment) and of the messages at the top. The stack narrows to the space beside the
 * side panel; in a window too narrow for that, the side panel lies over it. In the viewfinder,
 * the 3D view ends where the stack begins, so the stack never covers the frame.
 */
function useOverlayLayout(
  root: RefObject<HTMLDivElement | null>,
  stack: RefObject<HTMLDivElement | null>,
  top: RefObject<HTMLDivElement | null>
): void {
  const side = useAppStore((s) => s.panels.bookmarks || s.panels.layers || s.alignment.open)
  const viewfinder = useAppStore((s) => s.viewfinder)
  useLayoutEffect(() => {
    const rootEl = root.current
    const stackEl = stack.current
    const topEl = top.current
    if (!rootEl || !stackEl) return
    const apply = () => {
      const free = side ? LEFT + SIDE_PANEL + GAP : LEFT
      const beside = rootEl.clientWidth - free - RIGHT >= MIN_STACK_WIDTH
      const style = rootEl.style
      style.setProperty('--top-left', `${free}px`)
      style.setProperty('--stack-left', `${beside ? free : LEFT}px`)
      // Banners grow with their text, so measure them rather than assume a height.
      const topBottom = topEl && topEl.offsetHeight > 0 ? topEl.offsetTop + topEl.offsetHeight + GAP : 0
      style.setProperty('--stack-max-height', `calc(100% - ${Math.max(62, topBottom) + STACK_BOTTOM}px)`)
      const stackHeight = `${stackEl.offsetHeight}px`
      style.setProperty('--stack-height', stackHeight)
      document.documentElement.style.setProperty('--stack-height', stackHeight)
      const viewCut = viewfinder ? viewfinderCut(rootEl.clientHeight, STACK_BOTTOM + stackEl.offsetHeight) : 0
      if (viewCut !== appState().viewCut) appState().set({ viewCut })
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(rootEl)
    observer.observe(stackEl)
    if (topEl) observer.observe(topEl)
    return () => observer.disconnect()
  }, [root, stack, top, side, viewfinder])
}

export function App() {
  const booted = useAppStore((s) => s.booted)
  const theme = useAppStore((s) => s.settings.theme)
  const modalOpen = useAppStore((s) => s.paletteOpen || s.settingsOpen || s.shortcutsOpen || s.onboardingOpen || s.compositionsOpen || !!s.photoViewer)
  const overlayRef = useRef<HTMLDivElement>(null)
  const stackRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const [creditEl, setCreditEl] = useState<HTMLDivElement | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)

  useEffect(() => {
    boot().catch((err) => setBootError(String(err)))
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  usePersistence()
  useMenuCommands()
  useEffect(() => window.photoearth.onViewLink((url) => void openViewLink(url)), [])
  useGpxDrop()
  useShortcuts()
  useForecastFeed()
  useOverlayLayout(overlayRef, stackRef, topRef)
  useSheetFront()

  if (bootError) {
    return (
      <div className="scrim center">
        <div className="panel onboarding">
          <h1>PhotoEarth couldn’t start</h1>
          <p className="mono">{bootError}</p>
        </div>
      </div>
    )
  }

  return (
    <>
      {booted && <MapView creditContainer={creditEl} inert={modalOpen} />}
      {/* While a dialog is open, everything behind it is inert: no focus, no clicks. */}
      <div ref={overlayRef} className="overlay-root" inert={modalOpen}>
        <PartBoundary name="Viewfinder frame"><ViewfinderFrame /></PartBoundary>
        <PartBoundary name="Loading bar"><LoadingBar /></PartBoundary>
        <PartBoundary name="Top bar"><TopBar /></PartBoundary>
        <div ref={topRef} className="top-center">
          <div className="top-center-column">
            <PartBoundary name="Status chips"><StatusChips /></PartBoundary>
            <PartBoundary name="Banners"><Banners /></PartBoundary>
          </div>
        </div>
        <PartBoundary name="Tool rail"><ToolRail /></PartBoundary>
        <PartBoundary name="Camera controls"><NavControls /></PartBoundary>
        <PartBoundary name="Saved locations"><LocationsPanel /></PartBoundary>
        <PartBoundary name="Layers panel"><LayersPanel /></PartBoundary>
        <PartBoundary name="Shot alignment"><AlignmentPanel /></PartBoundary>
        <PartBoundary name="Inspect card"><InspectCard /></PartBoundary>
        <PartBoundary name="Crosshair"><Crosshair /></PartBoundary>
        <div ref={stackRef} className="bottom-stack">
          <PartBoundary name="Tool tabs"><ToolTabs /></PartBoundary>
          <PartBoundary name="Elevation profile"><ProfilePanel /></PartBoundary>
          <PartBoundary name="Horizon"><HorizonPanel /></PartBoundary>
          <PartBoundary name="Visible area"><ViewshedPanel /></PartBoundary>
          <PartBoundary name="Face light"><FaceLightPanel /></PartBoundary>
          <PartBoundary name="Home Range"><HomeRangePanel /></PartBoundary>
          <PartBoundary name="Viewfinder"><ViewfinderPanel /></PartBoundary>
          <PartBoundary name="Time panel"><TimePanel /></PartBoundary>
        </div>
        <PartBoundary name="Frame rate"><FpsIndicator /></PartBoundary>
        <PartBoundary name="Status bar"><StatusBar creditRef={setCreditEl} /></PartBoundary>
      </div>
      <PartBoundary name="Command palette" onCrash={() => appState().set({ paletteOpen: false })}>
        <CommandPalette />
      </PartBoundary>
      <PartBoundary name="Settings" onCrash={() => appState().set({ settingsOpen: false })}>
        <SettingsDialog />
      </PartBoundary>
      <PartBoundary name="Shortcuts" onCrash={() => appState().set({ shortcutsOpen: false })}>
        <ShortcutsOverlay />
      </PartBoundary>
      <PartBoundary name="Onboarding" onCrash={() => appState().set({ onboardingOpen: false })}>
        <Onboarding />
      </PartBoundary>
      <PartBoundary name="Photo viewer" onCrash={() => appState().set({ photoViewer: null })}>
        <PhotoViewer />
      </PartBoundary>
      <PartBoundary name="Compositions" onCrash={() => appState().set({ compositionsOpen: false })}>
        <CompositionsDialog />
      </PartBoundary>
      <PartBoundary name="Toast"><Toast /></PartBoundary>
    </>
  )
}
