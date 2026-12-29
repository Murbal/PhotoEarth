import { IPC } from '@shared/ipc'
import { ALL_NEARBY_KINDS, CITIES_MAX_SPAN_DEG } from '@shared/places'
import { sanitizeSettings } from '@shared/settings'
import { buildShotRecipe, safeShotFilename } from '@shared/shots'
import type {
  ApiKeys,
  AppInfo,
  AutocompleteRequest,
  CitiesRequest,
  ExportShotResult,
  NearbyRequest,
  PickedPhoto,
  PickedPhotoData,
  SecretsStatus,
  Settings,
  WeatherRequest
} from '@shared/types'
import { MAX_FORECAST_POINTS } from '@shared/weather'
import type { BookmarkStore } from './bookmarks'
import type { JsonFile } from './jsonStore'
import type { Network } from './network'
import type { PhotoInput } from './photos'

/** Where the API keys are kept: Electron safeStorage (main/secrets.ts). */
export interface KeyStore {
  get(): ApiKeys
  set(patch: Partial<ApiKeys>): Promise<SecretsStatus>
  status(): SecretsStatus
}

export interface HostContext {
  info: () => AppInfo
  settings: JsonFile<Settings>
  secrets: KeyStore
  bookmarks: BookmarkStore
  network: Network
  openExternal: (url: string) => void | Promise<void>
  /** The native photo picker; [] when cancelled. */
  pickPhotos: (title: string) => Promise<PickedPhoto[]>
  readPickedPhoto: (token: string) => Promise<PickedPhotoData>
  /** Exports a stored composition PNG (`<uuid>.png`), with `recipe` as its embedded view details, to a file the user picks. */
  exportShot: (file: string, suggestedName: string, recipe: string) => Promise<ExportShotResult>
  /** Called after the stored keys change. */
  onKeysChanged?: (keys: ApiKeys) => void
}

type Channel = (typeof IPC)[keyof typeof IPC]
/** Every channel the renderer calls, except menu commands and opened links, which come from Electron's side. */
export type HandledChannel = Exclude<Channel, typeof IPC.menuCommand | typeof IPC.viewLinkOpened | typeof IPC.viewLinkTake>
export type Handler = (...args: unknown[]) => unknown
export type Handlers = Record<HandledChannel, Handler>

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '')

/**
 * The backend of the PhotoEarthApi the renderer sees, by IPC channel (main/ipc.ts registers them
 * with ipcMain). Every argument comes from the renderer,
 * so each is checked or sanitized here before it reaches a store or a request.
 */
export function createHandlers(ctx: HostContext): Handlers {
  const { settings, secrets, bookmarks, network } = ctx

  // Turned off in Settings: answer without a request so nothing counts toward the quota.
  const namesOff = () => !settings.get().googleNames
  const NAMES_OFF = { ok: false, error: { status: 'error', message: 'Google place names are turned off in Settings.' } } as const

  return {
    [IPC.info]: () => ctx.info(),
    [IPC.openExternal]: (url) => ctx.openExternal(str(url, 2000)),

    [IPC.settingsGet]: () => settings.get(),
    [IPC.settingsSet]: (next) => settings.set(sanitizeSettings(next)),
    [IPC.settingsFlush]: (next) => {
      settings.set(sanitizeSettings(next))
      settings.flush()
    },

    [IPC.keysGet]: () => secrets.get(),
    [IPC.keysStatus]: () => secrets.status(),
    [IPC.keysSet]: (patch) => {
      const p = (patch ?? {}) as Partial<ApiKeys>
      const clean: Partial<ApiKeys> = {}
      if ('googleApiKey' in p) clean.googleApiKey = str(p.googleApiKey) || null
      if ('cesiumIonToken' in p) clean.cesiumIonToken = str(p.cesiumIonToken, 4000) || null
      return secrets.set(clean).then((status) => {
        ctx.onKeysChanged?.(secrets.get())
        return status
      })
    },
    [IPC.keysValidate]: (keys) => {
      const k = (keys ?? {}) as Partial<ApiKeys>
      return network.validateKeys({ googleApiKey: str(k.googleApiKey) || null, cesiumIonToken: str(k.cesiumIonToken, 4000) || null })
    },

    // Every payload is sanitized by the store (shared/locations.ts); ids are only looked up.
    [IPC.bookmarksList]: () => bookmarks.list(),
    [IPC.bookmarksCreate]: (input) => bookmarks.create(input),
    [IPC.bookmarksUpdate]: (id, patch) => bookmarks.update(str(id, 100), patch),
    [IPC.bookmarksRemove]: (id) => bookmarks.remove(str(id, 100)),
    [IPC.bookmarksAddPhoto]: (id, photo) => {
      const p = (photo ?? {}) as Partial<PhotoInput>
      return bookmarks.addPhoto(str(id, 100), { name: p.name, data: p.data, thumb: p.thumb, width: p.width, height: p.height })
    },
    [IPC.bookmarksPickPhotos]: (id) => {
      const location = bookmarks.list().find((b) => b.id === str(id, 100))
      if (!location) return []
      return ctx.pickPhotos(`Add photos to “${location.name}”`)
    },
    [IPC.bookmarksReadPickedPhoto]: (token) => ctx.readPickedPhoto(str(token, 100)),
    [IPC.bookmarksRemovePhoto]: (id, photoId) => bookmarks.removePhoto(str(id, 100), str(photoId, 100)),
    [IPC.profilesList]: () => bookmarks.listProfiles(),
    [IPC.profilesCreate]: (input) => bookmarks.createProfile(input),
    [IPC.profilesUpdate]: (id, patch) => bookmarks.updateProfile(str(id, 100), patch),
    [IPC.profilesRemove]: (id) => bookmarks.removeProfile(str(id, 100)),
    [IPC.shotsList]: () => bookmarks.listShots(),
    [IPC.shotsCreate]: (input) => bookmarks.createShot(input),
    [IPC.shotsUpdate]: (id, patch) => bookmarks.updateShot(str(id, 100), patch),
    [IPC.shotsRemove]: (id) => bookmarks.removeShot(str(id, 100)),
    [IPC.shotsExport]: (id) => {
      const shot = bookmarks.listShots().find((s) => s.id === str(id, 100))
      if (!shot) return Promise.resolve({ ok: false, error: 'The composition no longer exists.' } satisfies ExportShotResult)
      // The stored image has the name and notes it was captured with; they may have changed since.
      return ctx.exportShot(shot.file, `${safeShotFilename(shot.name)}.png`, JSON.stringify(buildShotRecipe(shot)))
    },

    [IPC.placesAutocomplete]: (req) => {
      const r = (req ?? {}) as Partial<AutocompleteRequest>
      const bias =
        r.bias && Number.isFinite(r.bias.latitude) && Number.isFinite(r.bias.longitude)
          ? { latitude: r.bias.latitude, longitude: r.bias.longitude }
          : undefined
      return network.placesAutocomplete(secrets.get().googleApiKey, {
        input: str(r.input, 200),
        sessionToken: str(r.sessionToken, 100),
        bias
      })
    },
    [IPC.placesDetails]: (placeId, token) =>
      network.placeDetails(secrets.get().googleApiKey, str(placeId, 300), str(token, 100)),
    [IPC.placesNearby]: (req) => {
      if (namesOff()) return NAMES_OFF
      const r = (req ?? {}) as Partial<NearbyRequest>
      const { latitude, longitude } = r.center ?? {}
      if (
        !ALL_NEARBY_KINDS.includes(r.kind as NearbyRequest['kind']) ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        !Number.isFinite(r.radius)
      ) {
        return { ok: false, error: { status: 'error', message: 'Invalid nearby request.' } }
      }
      return network.placesNearby(secrets.get().googleApiKey, {
        kind: r.kind as NearbyRequest['kind'],
        center: { latitude: Math.max(-90, Math.min(90, latitude as number)), longitude: Math.max(-180, Math.min(180, longitude as number)) },
        radius: r.radius as number
      })
    },
    [IPC.placesCities]: (req) => {
      if (namesOff()) return NAMES_OFF
      const r = (req ?? {}) as Partial<CitiesRequest>
      const { south, west, north, east } = r
      if (
        ![south, west, north, east].every(Number.isFinite) ||
        (south as number) >= (north as number) ||
        (west as number) >= (east as number) ||
        (north as number) - (south as number) > CITIES_MAX_SPAN_DEG ||
        // Longitude degrees shrink toward the poles, so cells span more of them there.
        (east as number) - (west as number) > 60
      ) {
        return { ok: false, error: { status: 'error', message: 'Invalid cities request.' } }
      }
      const lat = (v: number) => Math.max(-90, Math.min(90, v))
      const lon = (v: number) => Math.max(-180, Math.min(180, v))
      return network.placesCities(secrets.get().googleApiKey, {
        south: lat(south as number),
        west: lon(west as number),
        north: lat(north as number),
        east: lon(east as number)
      })
    },
    [IPC.weatherForecast]: (req) => {
      const { points, levels } = (req ?? {}) as Partial<WeatherRequest>
      if (
        !Array.isArray(points) ||
        points.length === 0 ||
        points.length > MAX_FORECAST_POINTS ||
        !points.every((p: unknown) => {
          const q = (p ?? {}) as Partial<{ latitude: unknown; longitude: unknown }>
          return Number.isFinite(q.latitude) && Number.isFinite(q.longitude)
        })
      ) {
        return { ok: false, error: { status: 'error', message: 'Invalid forecast request.' } }
      }
      return network.weatherForecast({
        points: points.map((p: { latitude: number; longitude: number }) => ({
          latitude: Math.max(-90, Math.min(90, p.latitude)),
          // Open-Meteo wants −180…180.
          longitude: ((((p.longitude + 180) % 360) + 360) % 360) - 180
        })),
        levels: levels === true
      })
    },
    // Validated again in shortLinks.ts: only exact short-link hosts are requested.
    [IPC.mapsResolveShortLink]: (url) => network.mapsShortLink(str(url, 500))
  }
}
