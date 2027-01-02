import { beforeEach, describe, expect, it } from 'vitest'
import { getCommands, runCommand } from '@renderer/commands'
import { LAYER_KEYS, LAYERS, OVERLAY_LIST, setLighting, setOverlay, toggleOverlay } from '@renderer/lib/layers'
import { shownWeather } from '@renderer/lib/weatherLayer'
import { appState, useAppStore } from '@renderer/store/appStore'
import { defaultSettings, OVERLAYS, sanitizeSettings } from '@shared/settings'
import { sanitizeShotScene, shotSceneFromSettings } from '@shared/shots'

const initialState = useAppStore.getState()
const settings = () => appState().settings
const layer = (command: string) => LAYERS.find((l) => l.command === command)!

describe('layers', () => {
  beforeEach(() => useAppStore.setState(initialState, true))

  it('have one definition per overlay setting', () => {
    expect(['none', ...OVERLAY_LIST.map((o) => o.id)]).toEqual([...OVERLAYS])
  })

  it('each have a command that switches them', () => {
    const ids = getCommands().map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const l of LAYERS) {
      const before = l.on(settings())
      runCommand(l.command)
      expect(l.on(settings()), l.command).toBe(!before)
      runCommand(l.command)
      expect(l.on(settings()), l.command).toBe(before)
    }
    for (const o of OVERLAY_LIST) {
      runCommand(o.command)
      expect(settings().overlay).toBe(o.id)
    }
    runCommand(OVERLAY_LIST.at(-1)!.command)
    expect(settings().overlay).toBe('none')
  })

  it('show an overlay when one of its options is run', () => {
    runCommand('light-pollution-black-marble')
    expect(settings().overlay).toBe('light-pollution')
    expect(settings().lightPollution.source).toBe('black-marble')
    runCommand('light-preview-clay')
    expect(settings().overlay).toBe('slopes')
    expect(settings().slopeSurface).toBe('clay')
  })

  it('use each key once', () => {
    expect(LAYER_KEYS.map((k) => k.keys).sort()).toEqual(['K', 'M'])
  })

  it('bring the light they need with them, and go with it', () => {
    const s = defaultSettings()
    setLighting(s, 'flat')
    for (const command of ['toggle-shadows', 'toggle-night-sky', 'toggle-sky-labels']) expect(layer(command).on(s)).toBe(false)
    setOverlay(s, 'slopes')
    expect(s.lighting).toBe('sun')
    setLighting(s, 'flat')
    expect(s.overlay).toBe('none')
    // Other overlays don't depend on the light.
    toggleOverlay(s, 'rain')
    setLighting(s, 'sun')
    setLighting(s, 'flat')
    expect(s.overlay).toBe('rain')

    s.nightSky.enabled = false
    layer('toggle-sky-labels').set(s, true)
    expect(s).toMatchObject({ lighting: 'sun', nightSky: { enabled: true, labels: true } })
  })

  it('draw the weather for its two overlays only', () => {
    expect(OVERLAYS.filter((o) => shownWeather(o))).toEqual(['clouds', 'rain'])
  })
})

describe('settings saved before there was one overlay', () => {
  const overlay = (raw: object) => sanitizeSettings(raw).overlay
  const lightPollution = { enabled: true, opacity: 0.3, source: 'atlas-2020' }

  it('keep what was showing', () => {
    expect(overlay({})).toBe('none')
    expect(overlay({ weatherLayer: { enabled: true, show: 'rain' } })).toBe('rain')
    expect(overlay({ weatherLayer: { enabled: true, show: 'clouds' } })).toBe('clouds')
    expect(overlay({ lightPollution, weatherLayer: { enabled: true, show: 'clouds' }, lightPreview: 'clay' })).toBe('light-pollution')
    expect(overlay({ lightPreview: 'clay' })).toBe('slopes')
    expect(overlay({ lightPreview: 'photo', lighting: 'flat' })).toBe('none')
    expect(overlay({ lightPreview: 'off', lightPollution: { enabled: false } })).toBe('none')
    expect(sanitizeSettings({ lightPreview: 'clay' }).slopeSurface).toBe('clay')
    expect(sanitizeSettings({ lightPollution }).lightPollution).toEqual({ opacity: 0.3, source: 'atlas-2025' })
  })

  it('are not asked again once there is one', () => {
    expect(overlay({ overlay: 'none', lightPollution })).toBe('none')
    expect(overlay({ overlay: 'hail' })).toBe('none')
  })

  it('get the new opacity where the old default was never changed', () => {
    const opacities = (version: number, lightPollution: number, weather: number) => {
      const s = sanitizeSettings({ version, lightPollution: { opacity: lightPollution }, weatherLayer: { opacity: weather } })
      return [s.lightPollution.opacity, s.weatherLayer.opacity]
    }
    expect(opacities(1, 0.6, 0.8)).toEqual([0.5, 0.5])
    expect(opacities(1, 0.3, 0.9)).toEqual([0.3, 0.9])
    expect(opacities(2, 0.6, 0.8)).toEqual([0.6, 0.8])
  })

  it('keep shadows of buildings and trees off', () => {
    const range = (raw: object) => sanitizeSettings(raw).quality.overrides.detailShadowDistance
    expect(range({ detailShadows: false })).toBe(0)
    expect(range({ detailShadows: true })).toBeNull()
  })

  it('are stable once read', () => {
    const once = sanitizeSettings({ lightPollution, detailShadows: false, verticalExaggeration: 2, nightSky: { moonLabel: false } })
    expect(sanitizeSettings(JSON.parse(JSON.stringify(once)))).toEqual(once)
    expect('verticalExaggeration' in once).toBe(false)
    expect('detailShadows' in once).toBe(false)
  })
})

describe('the scene of a composition', () => {
  it('has every layer, as a copy', () => {
    const s = { ...defaultSettings(), overlay: 'rain' as const, paths: true }
    const scene = shotSceneFromSettings(s)
    expect(scene).toMatchObject({ overlay: 'rain', paths: true })
    expect(sanitizeShotScene(JSON.parse(JSON.stringify(scene)))).toEqual(scene)
    scene.nightSky.labels = false
    expect(s.nightSky.labels).toBe(true)
  })

  it('leaves out paths where an older one does not say, and the trees there used to be', () => {
    const scene = sanitizeShotScene({ lighting: 'sun', trees: true, lightPollution: { enabled: true } })
    expect(scene.overlay).toBe('light-pollution')
    expect('trees' in scene || 'paths' in scene).toBe(false)
  })
})
