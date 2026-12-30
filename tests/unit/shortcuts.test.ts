import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand, toggleSheet } from '@renderer/commands'
import type { Engine } from '@renderer/engine/Engine'
import { setEngine } from '@renderer/engine/instance'
import { handleEscape } from '@renderer/hooks/useShortcuts'
import { isTypingTarget, usesArrows, usesSpace } from '@renderer/lib/focusKeys'
import { appState, useAppStore } from '@renderer/store/appStore'

const initialState = useAppStore.getState()

function control(tagName: string, { type, role }: { type?: string; role?: string } = {}): EventTarget {
  return { tagName, type, getAttribute: (name: string) => (name === 'role' ? (role ?? null) : null) } as unknown as EventTarget
}

function mockEngine() {
  const engine = {
    camera: { toggleTilt: vi.fn(), resetTilt: vi.fn() },
    profile: { clear: vi.fn(), cancelOrFinish: vi.fn() },
    horizon: { close: vi.fn() },
    alignment: { close: vi.fn(), setPickMode: vi.fn() },
    viewshed: { clear: vi.fn() },
    inspector: { clear: vi.fn() },
    searchMarker: { clear: vi.fn() },
    pickViewshedTarget: vi.fn(),
    startProfile: vi.fn()
  }
  setEngine(engine as unknown as Engine)
  return engine
}

describe('shortcuts, Escape priority, and commands', () => {
  beforeEach(() => {
    useAppStore.setState(initialState, true)
  })

  afterEach(() => {
    setEngine(null)
    useAppStore.setState(initialState, true)
  })

  it('dismisses modals in priority order before panels or pins', () => {
    const engine = mockEngine()
    appState().set({
      photoViewer: { locationId: 'a', photoId: 'b' },
      compositionsOpen: true,
      paletteOpen: true,
      shortcutsOpen: true,
      settingsOpen: true,
      viewfinder: true,
      sheetFront: 'viewfinder',
      sheetStack: ['viewfinder']
    })

    expect(handleEscape()).toBe(true)
    expect(appState().photoViewer).toBeNull()
    expect(appState().compositionsOpen).toBe(true)

    expect(handleEscape()).toBe(true)
    expect(appState().compositionsOpen).toBe(false)

    expect(handleEscape()).toBe(true)
    expect(appState().paletteOpen).toBe(false)

    expect(handleEscape()).toBe(true)
    expect(appState().shortcutsOpen).toBe(false)

    expect(handleEscape()).toBe(true)
    expect(appState().settingsOpen).toBe(false)
    expect(appState().viewfinder).toBe(true)
    expect(engine.horizon.close).not.toHaveBeenCalled()
  })

  it('closes active drawing/picking modes before sheets', () => {
    const engine = mockEngine()
    appState().patchProfile({ active: true })
    appState().set({ viewfinder: true, sheetFront: 'viewfinder', sheetStack: ['profile', 'viewfinder'] })

    expect(handleEscape()).toBe(true)
    expect(engine.profile.cancelOrFinish).toHaveBeenCalledOnce()
    expect(appState().viewfinder).toBe(true)
  })

  it('closes the frontmost open sheet across all sheet types instead of hidden background tools', () => {
    const engine = mockEngine()
    // Horizon is open in the background, Viewfinder is open in front.
    appState().patchHorizon({ open: true })
    appState().set({
      viewfinder: true,
      panels: { time: true, layers: false, bookmarks: false },
      sheetFront: 'viewfinder',
      sheetStack: ['horizon', 'time', 'viewfinder']
    })

    expect(handleEscape()).toBe(true)
    expect(appState().viewfinder).toBe(false)
    expect(engine.horizon.close).not.toHaveBeenCalled()

    // Now simulate Time as frontmost.
    appState().set({ sheetFront: 'time', sheetStack: ['horizon', 'time'] })
    expect(handleEscape()).toBe(true)
    expect(appState().panels.time).toBe(false)
    expect(engine.horizon.close).not.toHaveBeenCalled()

    // Finished profile as frontmost.
    appState().patchProfile({ points: [{ longitude: 0, latitude: 0 }, { longitude: 1, latitude: 1 }] })
    appState().set({ sheetFront: 'profile', sheetStack: ['horizon', 'profile'] })
    expect(handleEscape()).toBe(true)
    expect(engine.profile.clear).toHaveBeenCalledOnce()
    expect(engine.horizon.close).not.toHaveBeenCalled()
  })

  it('clears transient inspect and destination pins when no sheet is open', () => {
    const engine = mockEngine()
    appState().set({
      inspect: { longitude: 7, latitude: 46, elevation: 1000, loading: false, screen: { x: 100, y: 100 } },
      destination: { name: 'Zermatt', detail: 'Switzerland', latitude: 46, longitude: 7 }
    })

    expect(handleEscape()).toBe(true)
    expect(engine.inspector.clear).toHaveBeenCalledOnce()
    expect(engine.searchMarker.clear).not.toHaveBeenCalled()

    appState().set({ inspect: null })
    expect(handleEscape()).toBe(true)
    expect(engine.searchMarker.clear).toHaveBeenCalledOnce()
  })

  it('wires U (reset-tilt) to toggleTilt and P (profile-start) to toggleSheet("profile")', () => {
    const engine = mockEngine()
    runCommand('reset-tilt')
    expect(engine.camera.toggleTilt).toHaveBeenCalledOnce()
    expect(engine.camera.resetTilt).not.toHaveBeenCalled()

    // Profile closed -> starts profile.
    runCommand('profile-start')
    expect(engine.startProfile).toHaveBeenCalledOnce()

    // Profile open behind Horizon -> raises profile instead of destroying it.
    appState().patchProfile({ points: [{ longitude: 0, latitude: 0 }, { longitude: 1, latitude: 1 }] })
    appState().patchHorizon({ open: true })
    appState().set({ sheetFront: 'horizon', sheetStack: ['profile', 'horizon'] })
    runCommand('profile-start')
    expect(appState().sheetFront).toBe('profile')
    expect(engine.profile.clear).not.toHaveBeenCalled()
    expect(engine.startProfile).toHaveBeenCalledOnce()

    // Profile already in front -> closes it.
    appState().set({ sheetFront: 'profile', sheetStack: ['horizon', 'profile'] })
    toggleSheet('profile')
    expect(engine.profile.clear).toHaveBeenCalledOnce()
  })

  it('persists horizon selectedAzimuth when hoverAzimuth clears and resets it on resetHorizon', () => {
    appState().patchHorizon({ open: true, hoverAzimuth: 120, selectedAzimuth: 185 })
    appState().patchHorizon({ hoverAzimuth: null })
    expect(appState().horizon.selectedAzimuth).toBe(185)
    appState().resetHorizon()
    expect(appState().horizon.selectedAzimuth).toBeNull()
  })

  it('detects editable targets accurately', () => {
    expect(isTypingTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget)).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
    for (const type of ['text', 'search', 'number', 'date']) expect(isTypingTarget(control('INPUT', { type }))).toBe(true)
    for (const type of ['checkbox', 'radio', 'range', 'file']) expect(isTypingTarget(control('INPUT', { type }))).toBe(false)
  })

  it('leaves Space and the arrow keys to the controls that use them', () => {
    expect(usesSpace(control('BUTTON'))).toBe(true)
    expect(usesSpace(control('INPUT', { type: 'checkbox' }))).toBe(true)
    expect(usesSpace(control('DIV', { role: 'button' }))).toBe(true)
    expect(usesSpace(control('INPUT', { type: 'range' }))).toBe(false)
    expect(usesSpace(control('DIV', { role: 'slider' }))).toBe(false)
    expect(usesSpace(control('BODY'))).toBe(false)
    expect(usesSpace(null)).toBe(false)

    const closest = vi.fn((selector: string) => (selector.includes('[role="menu"]') ? {} : null))
    expect(usesArrows({ closest } as unknown as EventTarget)).toBe(true)
    expect(usesArrows({ closest: () => null } as unknown as EventTarget)).toBe(false)
    // The window itself has no `closest`.
    expect(usesArrows({} as EventTarget)).toBe(false)
  })
})
