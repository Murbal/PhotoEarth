import { beforeEach, describe, expect, it, vi } from 'vitest'
import { saveCurrentView } from '@renderer/lib/locations'
import { appState } from '@renderer/store/appStore'

vi.mock('@renderer/engine/instance', () => ({ getEngine: () => ({ bookmarkFromView: (name: string) => ({ name }) }) }))

describe('the name of a saved location', () => {
  const create = vi.fn(async (b: { name: string }) => ({ ...b, id: 'b1' }))
  const saved = async () => {
    await saveCurrentView()
    return create.mock.lastCall![0].name
  }

  beforeEach(() => {
    vi.stubGlobal('window', { photoearth: { bookmarks: { create } }, setTimeout, clearTimeout })
    appState().set({ inspect: null, destination: { name: 'Interlaken', detail: '', latitude: 46.68, longitude: 7.85 } })
  })

  it('is the searched place while its pin is the spot', async () => {
    expect(await saved()).toBe('Interlaken')
  })

  it('is not the searched place once another point is inspected', async () => {
    appState().set({ inspect: { latitude: 46.5, longitude: 7.9, elevation: null, loading: false, screen: null } })
    expect(await saved()).toMatch(/^46\.5\d*° N, 7\.9\d*° E$/)
  })
})
