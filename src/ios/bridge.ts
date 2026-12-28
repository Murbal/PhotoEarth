import { LOCATION_MAX_AGE_MS, LOCATION_TIMEOUT_MS, locationFailure, type LocationFailure } from '@shared/deviceLocation'
import { IPC } from '@shared/ipc'
import { MAX_PHOTO_BYTES } from '@shared/locations'
import { sanitizeSettings } from '@shared/settings'
import type { ApiKeys, DeviceLocation, DeviceLocationResult, ExportShotResult, PhotoEarthApi, PickedPhoto, PickedPhotoData, SecretsStatus, Settings } from '@shared/types'
import { BookmarkStore } from '../host/bookmarks'
import { createHandlers, type HandledChannel, type Handlers, type KeyStore } from '../host/handlers'
import { JsonFile } from '../host/jsonStore'
import { createNetwork, type HttpClient } from '../host/network'
import { sniffImage } from '../host/photos'
import type { ManualRedirectFetch } from '../host/shortLinks'
import { MirrorFs } from './mirrorFs'
import { callNative, nativeBoot, type NativeBoot } from './native'

const KEY_NAMES: Array<keyof ApiKeys> = ['googleApiKey', 'cesiumIonToken']

/** API keys in the iOS Keychain (this device only, after first unlock). */
class KeychainStore implements KeyStore {
  private readonly cache: ApiKeys
  /** Keys from the debug launch environment: used for the session, never stored. */
  private readonly fromEnv = new Set<keyof ApiKeys>()

  constructor(boot: NativeBoot) {
    this.cache = { googleApiKey: boot.keys.googleApiKey ?? null, cesiumIonToken: boot.keys.cesiumIonToken ?? null }
    for (const name of KEY_NAMES) {
      const value = boot.envKeys[name]
      if (!value) continue
      this.cache[name] = value
      this.fromEnv.add(name)
    }
  }

  get(): ApiKeys {
    return { ...this.cache }
  }

  async set(patch: Partial<ApiKeys>): Promise<SecretsStatus> {
    const stored: Partial<ApiKeys> = {}
    for (const name of KEY_NAMES) {
      if (!(name in patch)) continue
      const value = patch[name]
      this.cache[name] = typeof value === 'string' && value.trim() ? value.trim() : null
      this.fromEnv.delete(name)
      stored[name] = this.cache[name]
    }
    await callNative('keys.set', { keys: stored })
    return this.status()
  }

  status(): SecretsStatus {
    return {
      encryptionAvailable: true,
      backend: 'keychain',
      memoryOnly: false,
      hasGoogleApiKey: !!this.cache.googleApiKey,
      hasCesiumIonToken: !!this.cache.cesiumIonToken
    }
  }
}

interface NativeResponse {
  status: number
  body: string
}

/** Rejects when the signal aborts, so a hung request can't outlive the caller's timeout. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

const singleHop: ManualRedirectFetch = (url, { signal }) =>
  abortable(
    callNative<{ status: number; location: string | null }>('http.singleHop', { url }).then((res) => ({
      status: res.status,
      headers: { get: (name: string) => (name.toLowerCase() === 'location' ? res.location : null) }
    })),
    signal
  )

/** URLSession on the native side: no CORS, and the fixed Referer for referrer-restricted keys. */
const nativeHttp: HttpClient = {
  async request(url, init, timeoutMs) {
    try {
      return await callNative<NativeResponse>('http.request', {
        url,
        method: init.method ?? 'GET',
        headers: init.headers ?? {},
        body: init.body ?? null,
        timeoutMs
      })
    } catch {
      return { status: 0, body: '' }
    }
  },
  isOnline: () => navigator.onLine,
  singleHop
}

const MB = 1024 * 1024

/** Picked photos are served once each by the app scheme (SchemeHandler.swift). */
async function readPickedPhoto(token: string): Promise<PickedPhotoData> {
  if (!/^[\w-]+$/.test(token)) return { ok: false, error: 'The file is no longer available; pick it again.' }
  let res: Response
  try {
    res = await fetch(`/__native/picked/${token}`)
  } catch {
    return { ok: false, error: 'The file could not be read.' }
  }
  if (res.status === 404) return { ok: false, error: 'The file is no longer available; pick it again.' }
  if (!res.ok) return { ok: false, error: 'The file could not be read.' }
  const data = new Uint8Array(await res.arrayBuffer())
  if (data.byteLength > MAX_PHOTO_BYTES) {
    return { ok: false, error: `Photos can be at most ${MAX_PHOTO_BYTES / MB} MB (this one is ${(data.byteLength / MB).toFixed(1)} MB).` }
  }
  if (!sniffImage(data)) return { ok: false, error: 'Only JPEG, PNG, WebP, GIF and AVIF images can be added.' }
  return { ok: true, data }
}

/** Core Location (LocationFinder.swift): WKWebView's own geolocation isn't dependable on a custom scheme. */
async function deviceLocation(): Promise<DeviceLocationResult> {
  const res = await callNative<DeviceLocation | { failure: LocationFailure }>('location.current', {
    timeoutMs: LOCATION_TIMEOUT_MS,
    maxAgeMs: LOCATION_MAX_AGE_MS
  })
  return 'failure' in res ? locationFailure(res.failure, 'ios') : { ok: true, location: res }
}

/**
 * A first launch starts at the medium quality preset: the desktop default (high) allocates an
 * 8192² shadow atlas and 4× MSAA, more GPU memory than iOS lets a web view keep.
 */
function sanitizeIosSettings(raw: unknown): Settings {
  const settings = sanitizeSettings(raw)
  if (raw === undefined) settings.quality.preset = 'medium'
  return settings
}

/** WKWebView on app://photoearth has no secure-context Clipboard API: route writes to UIPasteboard. */
function installClipboard(): void {
  const writeText = (text: string): Promise<void> => callNative('clipboard.write', { text }).then(() => undefined)
  const existing = navigator.clipboard
  if (existing) {
    try {
      Object.defineProperty(existing, 'writeText', { value: writeText, configurable: true, writable: true })
      return
    } catch {
      /* fall through to shadowing navigator.clipboard */
    }
  }
  try {
    Object.defineProperty(navigator, 'clipboard', {
      value: Object.assign(Object.create(existing ?? null), { writeText }),
      configurable: true
    })
  } catch {
    /* best effort */
  }
}

/** Builds the backend in the page and exposes it as `window.photoearth`, the same API the Electron preload exposes. */
export function installBridge(): void {
  installClipboard()
  const boot = nativeBoot()
  const fs = new MirrorFs(boot.files, boot.entries)
  const settings = new JsonFile<Settings>(fs, 'settings.json', sanitizeIosSettings, 500)
  const bookmarks = new BookmarkStore(fs, '')
  const handlers: Handlers = createHandlers({
    // The map's tile requests come from WKWebView, which can't set a Referer: no referrer restriction to offer.
    info: () => ({ version: boot.version, platform: 'ios', googleReferer: '', disable3dTiles: boot.disable3dTiles }),
    settings,
    secrets: new KeychainStore(boot),
    bookmarks,
    network: createNetwork(nativeHttp),
    openExternal: (url) => callNative('openExternal', { url }),
    pickPhotos: (title) => callNative<PickedPhoto[]>('photos.pick', { title }),
    readPickedPhoto,
    exportShot: async (file, suggestedName) => {
      await fs.settled()
      return callNative<ExportShotResult>('shots.export', { file, suggestedName })
    }
  })

  // Like IPC: arguments and results are copies, so neither side can change the other's objects.
  const invoke = <T>(channel: HandledChannel, ...args: unknown[]): Promise<T> =>
    Promise.resolve()
      .then(() => handlers[channel](...structuredClone(args)))
      .then((result) => (result === undefined ? result : structuredClone(result)) as T)

  const api: PhotoEarthApi = {
    info: () => invoke(IPC.info),
    settings: {
      get: () => invoke(IPC.settingsGet),
      set: (next) => invoke(IPC.settingsSet, next),
      flush: (next) => {
        try {
          handlers[IPC.settingsFlush](structuredClone(next))
        } catch (err) {
          console.error('[photoearth] Could not save the settings:', err)
        }
      }
    },
    keys: {
      get: () => invoke(IPC.keysGet),
      set: (keys) => invoke(IPC.keysSet, keys),
      status: () => invoke(IPC.keysStatus),
      validate: (keys) => invoke(IPC.keysValidate, keys)
    },
    bookmarks: {
      list: () => invoke(IPC.bookmarksList),
      create: (bookmark) => invoke(IPC.bookmarksCreate, bookmark),
      update: (id, patch) => invoke(IPC.bookmarksUpdate, id, patch),
      remove: (id) => invoke(IPC.bookmarksRemove, id),
      addPhoto: (id, photo) => invoke(IPC.bookmarksAddPhoto, id, photo),
      removePhoto: (id, photoId) => invoke(IPC.bookmarksRemovePhoto, id, photoId),
      pickPhotos: (id) => invoke(IPC.bookmarksPickPhotos, id),
      readPickedPhoto: (token) => invoke(IPC.bookmarksReadPickedPhoto, token)
    },
    profiles: {
      list: () => invoke(IPC.profilesList),
      create: (profile) => invoke(IPC.profilesCreate, profile),
      update: (id, patch) => invoke(IPC.profilesUpdate, id, patch),
      remove: (id) => invoke(IPC.profilesRemove, id)
    },
    shots: {
      list: () => invoke(IPC.shotsList),
      create: (shot) => invoke(IPC.shotsCreate, shot),
      update: (id, patch) => invoke(IPC.shotsUpdate, id, patch),
      remove: (id) => invoke(IPC.shotsRemove, id),
      exportImage: (id) => invoke(IPC.shotsExport, id)
    },
    places: {
      autocomplete: (request) => invoke(IPC.placesAutocomplete, request),
      details: (placeId, sessionToken) => invoke(IPC.placesDetails, placeId, sessionToken),
      nearby: (request) => invoke(IPC.placesNearby, request),
      cities: (request) => invoke(IPC.placesCities, request)
    },
    weather: {
      forecast: (request) => invoke(IPC.weatherForecast, request)
    },
    maps: {
      resolveShortLink: (url) => invoke(IPC.mapsResolveShortLink, url)
    },
    deviceLocation,
    openExternal: (url) => invoke(IPC.openExternal, url),
    // No application menu on iOS: shortcuts from a hardware keyboard reach the page directly.
    onMenuCommand: () => () => {},
    // The iOS app doesn't register the scheme; links can still be pasted into the search box.
    onViewLink: () => () => {}
  }
  Object.defineProperty(window, 'photoearth', { value: Object.freeze(api), enumerable: true })

  // iOS suspends a backgrounded app without unloading the page: write pending changes as it
  // leaves the screen, while the native side can still finish them.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    for (const store of [settings, bookmarks]) {
      try {
        store.flush()
      } catch (err) {
        console.error('[photoearth] Could not save:', err)
      }
    }
  })
}
