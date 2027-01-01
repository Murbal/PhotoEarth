import { CANOPY_OVERVIEWS, canopyBlocksPerTile, isCanopyQuadkey, type CanopyBlockRequest } from '@shared/canopy'
import { IPC } from '@shared/ipc'
import { PATH_TILE_ZOOM } from '@shared/paths'
import { PLACE_TILE_MAX_ZOOM, placeNamesUrl } from '@shared/placeNames'
import { sanitizeSettings } from '@shared/settings'
import { buildShotRecipe, safeShotFilename } from '@shared/shots'
import type {
  ApiKeys,
  AppInfo,
  AutocompleteRequest,
  ExportShotResult,
  PickedPhoto,
  PickedPhotoData,
  PlaceTileRequest,
  SecretsStatus,
  Settings,
  WeatherRequest
} from '@shared/types'
import { MAX_FORECAST_POINTS } from '@shared/weather'
import { MAX_WINDOW_CELLS, weatherModel, type WeatherGridRequest } from '@shared/weatherGrid'
import type { BookmarkStore } from './bookmarks'
import type { SurfaceReader } from './canopy'
import type { JsonFile } from './jsonStore'
import type { Network } from './network'
import type { PhotoInput } from './photos'
import type { RouteStore } from './routes'
import type { WeatherGridReader } from './weatherGrids'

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
  routes: RouteStore
  network: Network
  /** Tree and building heights (host/canopy.ts). */
  surface: Pick<SurfaceReader, 'block'>
  /** Forecast grids for the weather layer. */
  weatherGrids: Pick<WeatherGridReader, 'run' | 'grid'>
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

/** A whole number from 0 up to, but not including, `max`. */
const inRange = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < max

/** The year 2100. */
const MAX_TIME = 4102444800000

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '')

/**
 * The backend of the PhotoEarthApi the renderer sees, by IPC channel (main/ipc.ts registers them
 * with ipcMain). Every argument comes from the renderer,
 * so each is checked or sanitized here before it reaches a store or a request.
 */
export function createHandlers(ctx: HostContext): Handlers {
  const { settings, secrets, bookmarks, routes, network } = ctx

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
    [IPC.routesList]: () => routes.list(),
    [IPC.routesCreate]: (input) => routes.create(input),
    [IPC.routesUpdate]: (id, patch) => routes.update(str(id, 100), patch),
    [IPC.routesRemove]: (id) => routes.remove(str(id, 100)),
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
    [IPC.placesTile]: (req) => {
      const { source, z, x, y } = (req ?? {}) as Partial<PlaceTileRequest>
      const url = placeNamesUrl(source)
      if (!url || !inRange(z, PLACE_TILE_MAX_ZOOM + 1) || !inRange(x, 2 ** z) || !inRange(y, 2 ** z)) {
        return { ok: false, error: { status: 'error', message: 'Invalid place name request.' } }
      }
      return network.placeTile({ source: url, z, x, y })
    },
    [IPC.placesPaths]: (req) => {
      const { source, z, x, y } = (req ?? {}) as Partial<PlaceTileRequest>
      const url = placeNamesUrl(source)
      if (!url || z !== PATH_TILE_ZOOM || !inRange(x, 2 ** z) || !inRange(y, 2 ** z)) {
        return { ok: false, error: { status: 'error', message: 'Invalid path request.' } }
      }
      return network.pathTile({ source: url, z, x, y })
    },
    [IPC.weatherForecast]: (req) => {
      const points = ((req ?? {}) as Partial<WeatherRequest>).points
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
        }))
      })
    },
    [IPC.weatherRun]: (id) => {
      const model = weatherModel(id)
      return model ? ctx.weatherGrids.run(model.id) : { status: 'error' }
    },
    [IPC.weatherGrid]: (req) => {
      const { model: id, run, time, hours, window, ahead } = (req ?? {}) as Partial<WeatherGridRequest>
      const model = weatherModel(id)
      const w = (window ?? {}) as Partial<WeatherGridRequest['window']>
      if (
        !model ||
        !inRange(run, MAX_TIME) ||
        !inRange(time, MAX_TIME) ||
        typeof hours !== 'number' ||
        !(hours > 0 && hours <= 24) ||
        !inRange(w.row, model.rows) ||
        !Number.isInteger(w.column) ||
        Math.abs(w.column!) > 2 * model.columns ||
        !inRange(w.rows, model.rows + 1) ||
        !inRange(w.columns, model.columns + 1) ||
        w.rows * w.columns === 0 ||
        w.rows * w.columns > MAX_WINDOW_CELLS
      ) {
        return { status: 'error' }
      }
      return ctx.weatherGrids.grid({ model: model.id, run, time, hours, window: { row: w.row, column: w.column!, rows: w.rows, columns: w.columns }, ahead: ahead === true })
    },
    [IPC.canopyBlock]: (req) => {
      const { quadkey, overview, bx, by } = (req ?? {}) as Partial<CanopyBlockRequest>
      if (!isCanopyQuadkey(quadkey) || !inRange(overview, CANOPY_OVERVIEWS)) return { status: 'error' }
      const per = canopyBlocksPerTile(overview)
      if (!inRange(bx, per) || !inRange(by, per)) return { status: 'error' }
      return ctx.surface.block({ quadkey, overview, bx, by })
    },
    // Validated again in shortLinks.ts: only exact short-link hosts are requested.
    [IPC.mapsResolveShortLink]: (url) => network.mapsShortLink(str(url, 500))
  }
}
