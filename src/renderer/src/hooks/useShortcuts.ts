import { useEffect } from 'react'
import { closeSheet, runCommand } from '../commands'
import { getEngine } from '../engine/instance'
import { isSheetOpen } from './useSheets'
import { hasPrimaryModifier } from '../lib/platform'
import { appState, type AppState } from '../store/appStore'

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

export const CLOSED_MODALS: Partial<AppState> = {
  paletteOpen: false,
  settingsOpen: false,
  shortcutsOpen: false,
  compositionsOpen: false,
  photoViewer: null
}

/**
 * Resolves what Escape should dismiss next, in priority order:
 * open modal → active drawing/picking mode → frontmost open sheet → transient pins.
 */
export function handleEscape(): boolean {
  const s = appState()
  if (s.photoViewer) {
    s.set({ photoViewer: null })
    return true
  }
  if (s.compositionsOpen) {
    s.set({ compositionsOpen: false })
    return true
  }
  if (s.paletteOpen) {
    s.set({ paletteOpen: false })
    return true
  }
  if (s.shortcutsOpen) {
    s.set({ shortcutsOpen: false })
    return true
  }
  if (s.settingsOpen) {
    s.set({ settingsOpen: false })
    return true
  }
  if (s.onboardingOpen) return false
  if (s.profile.active) {
    getEngine()?.profile.cancelOrFinish()
    return true
  }
  if (s.alignment.open && s.alignment.pickMode !== null) {
    getEngine()?.alignment.setPickMode(null)
    return true
  }
  if (s.viewshed.picking) {
    getEngine()?.pickViewshedTarget(null)
    return true
  }
  if (s.faceLight.picking) {
    getEngine()?.faceLight.setPicking(false)
    return true
  }
  if (s.homeRange.picking) {
    getEngine()?.homeRange.setPicking(false)
    return true
  }
  const front = s.sheetFront ?? s.sheetStack.at(-1) ?? null
  if (front && isSheetOpen(s, front)) {
    closeSheet(front)
    return true
  }
  if (s.inspect) {
    getEngine()?.inspector.clear()
    return true
  }
  if (s.destination) {
    getEngine()?.searchMarker.clear()
    return true
  }
  return false
}

/**
 * Keyboard shortcuts: Mod+K (command palette), Mod+, (settings), ? (shortcuts), Esc (close
 * a dialog, then active mode, then frontmost panel, then transient pins). The rest work while
 * no dialog or text input has focus. WASD / arrows are handled by the camera controller.
 */
export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const s = appState()
      // ⌘ on macOS, Ctrl elsewhere (Ctrl+K on a Mac is a text-editing key).
      const mod = hasPrimaryModifier(e)
      const key = e.key.toLowerCase()
      if (mod && key === 'k') {
        e.preventDefault()
        if (s.onboardingOpen) return
        s.set(s.paletteOpen ? { paletteOpen: false } : { ...CLOSED_MODALS, paletteOpen: true })
        return
      }
      if (mod && key === ',') {
        e.preventDefault()
        if (s.onboardingOpen) return
        s.set({ ...CLOSED_MODALS, settingsOpen: true })
        return
      }
      const modal = s.isModalOpen()
      if (e.key === 'Escape') {
        handleEscape()
        return
      }
      if (modal || isTypingTarget(e.target)) return
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') {
        s.set({ ...CLOSED_MODALS, shortcutsOpen: true })
        return
      }

      if (mod && key === 'b') {
        e.preventDefault()
        runCommand('save-bookmark')
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (s.profile.active && (e.key === 'Enter' || e.key === 'Backspace')) {
        e.preventDefault()
        if (e.key === 'Enter') getEngine()?.profile.finish()
        else getEngine()?.profile.undo()
        return
      }
      if (s.viewshed.picking === 'area' && (e.key === 'Enter' || e.key === 'Backspace')) {
        e.preventDefault()
        if (e.key === 'Enter') void getEngine()?.finishViewshedArea()
        else getEngine()?.viewshed.undoCorner()
        return
      }
      if (s.faceLight.picking && (e.key === 'Enter' || e.key === 'Backspace')) {
        e.preventDefault()
        if (e.key === 'Enter') void getEngine()?.faceLight.finishArea()
        else getEngine()?.faceLight.undoCorner()
        return
      }
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        e.preventDefault()
        const dir = e.code === 'BracketLeft' ? -1 : 1
        if (e.shiftKey) runCommand(dir < 0 ? 'day-back' : 'day-forward')
        else runCommand(dir < 0 ? 'time-back' : 'time-forward')
        return
      }
      // Focal length steps (viewfinder only): , / . through the presets, with Shift ±5 %.
      if ((e.code === 'Comma' || e.code === 'Period') && s.viewfinder && !s.flyMode) {
        e.preventDefault()
        const longer = e.code === 'Period'
        if (e.shiftKey) runCommand(longer ? 'focal-nudge-up' : 'focal-nudge-down')
        else runCommand(longer ? 'focal-longer' : 'focal-shorter')
        return
      }
      if (e.key === ' ' && s.panels.time) {
        e.preventDefault()
        runCommand('play-pause')
        return
      }
      if (e.repeat) return
      if (e.shiftKey && key === 'v' && !s.flyMode) {
        e.preventDefault()
        runCommand('viewshed-toggle')
        return
      }
      if (e.shiftKey && key === 'h' && !s.flyMode) {
        e.preventDefault()
        runCommand('home-range-toggle')
        return
      }
      if (e.shiftKey && key === 'c' && !s.flyMode) {
        e.preventDefault()
        runCommand('open-compositions')
        return
      }
      if (key === 'c' && s.viewfinder && !s.flyMode) {
        e.preventDefault()
        runCommand('capture-viewfinder')
        return
      }
      const map: Record<string, string> = {
        f: 'fly-mode',
        n: 'reset-north',
        u: 'reset-tilt',
        r: 'level-horizon',
        g: 'eye-level',
        p: 'profile-start',
        h: 'horizon-panorama',
        x: 'toggle-alignment',
        t: 'toggle-time-panel',
        l: 'toggle-layers-panel',
        m: 'toggle-place-labels',
        k: 'toggle-light-pollution',
        v: 'toggle-viewfinder',
        '+': 'zoom-in',
        '=': 'zoom-in',
        '-': 'zoom-out'
      }
      const id = map[key]
      // WASD/QE are movement; never steal them here.
      if (id && !s.flyMode) {
        e.preventDefault()
        runCommand(id)
      } else if (id === 'fly-mode') {
        runCommand(id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
