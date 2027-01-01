import { contextBridge, ipcRenderer } from 'electron'
import { LOCATION_MAX_AGE_MS, LOCATION_TIMEOUT_MS, locationFailure } from '@shared/deviceLocation'
import { IPC } from '@shared/ipc'
import type { DeviceLocation, DeviceLocationResult, MenuCommand, PhotoEarthApi } from '@shared/types'

/** The part of the DOM's Geolocation used here (this project compiles without the DOM types). */
interface Geolocation {
  getCurrentPosition(
    success: (position: { coords: DeviceLocation }) => void,
    error: (error: { code: number }) => void,
    options: { enableHighAccuracy: boolean; timeout: number; maximumAge: number }
  ): void
}

/** Chromium asks the operating system's location service (on Linux: Google's, which needs GOOGLE_API_KEY). */
function deviceLocation(): Promise<DeviceLocationResult> {
  const { geolocation } = navigator as unknown as { geolocation: Geolocation }
  return new Promise((resolve) =>
    geolocation.getCurrentPosition(
      ({ coords: { latitude, longitude, accuracy } }) => resolve({ ok: true, location: { latitude, longitude, accuracy } }),
      // GeolocationPositionError: 1 permission denied, 2 position unavailable, 3 timeout.
      ({ code }) => resolve(locationFailure(code === 1 ? 'denied' : code === 3 ? 'timeout' : 'unavailable', process.platform)),
      { enableHighAccuracy: true, timeout: LOCATION_TIMEOUT_MS, maximumAge: LOCATION_MAX_AGE_MS }
    )
  )
}

// The only surface the sandboxed renderer gets: a typed, minimal API.
const api: PhotoEarthApi = {
  info: () => ipcRenderer.invoke(IPC.info),
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    set: (settings) => ipcRenderer.invoke(IPC.settingsSet, settings),
    flush: (settings) => ipcRenderer.send(IPC.settingsFlush, settings)
  },
  keys: {
    get: () => ipcRenderer.invoke(IPC.keysGet),
    set: (keys) => ipcRenderer.invoke(IPC.keysSet, keys),
    status: () => ipcRenderer.invoke(IPC.keysStatus),
    validate: (keys) => ipcRenderer.invoke(IPC.keysValidate, keys)
  },
  bookmarks: {
    list: () => ipcRenderer.invoke(IPC.bookmarksList),
    create: (bookmark) => ipcRenderer.invoke(IPC.bookmarksCreate, bookmark),
    update: (id, patch) => ipcRenderer.invoke(IPC.bookmarksUpdate, id, patch),
    remove: (id) => ipcRenderer.invoke(IPC.bookmarksRemove, id),
    addPhoto: (id, photo) => ipcRenderer.invoke(IPC.bookmarksAddPhoto, id, photo),
    removePhoto: (id, photoId) => ipcRenderer.invoke(IPC.bookmarksRemovePhoto, id, photoId),
    pickPhotos: (id) => ipcRenderer.invoke(IPC.bookmarksPickPhotos, id),
    readPickedPhoto: (token) => ipcRenderer.invoke(IPC.bookmarksReadPickedPhoto, token)
  },
  profiles: {
    list: () => ipcRenderer.invoke(IPC.profilesList),
    create: (profile) => ipcRenderer.invoke(IPC.profilesCreate, profile),
    update: (id, patch) => ipcRenderer.invoke(IPC.profilesUpdate, id, patch),
    remove: (id) => ipcRenderer.invoke(IPC.profilesRemove, id)
  },
  routes: {
    list: () => ipcRenderer.invoke(IPC.routesList),
    create: (route) => ipcRenderer.invoke(IPC.routesCreate, route),
    update: (id, patch) => ipcRenderer.invoke(IPC.routesUpdate, id, patch),
    remove: (id) => ipcRenderer.invoke(IPC.routesRemove, id)
  },
  shots: {
    list: () => ipcRenderer.invoke(IPC.shotsList),
    create: (shot) => ipcRenderer.invoke(IPC.shotsCreate, shot),
    update: (id, patch) => ipcRenderer.invoke(IPC.shotsUpdate, id, patch),
    remove: (id) => ipcRenderer.invoke(IPC.shotsRemove, id),
    exportImage: (id) => ipcRenderer.invoke(IPC.shotsExport, id)
  },
  places: {
    autocomplete: (request) => ipcRenderer.invoke(IPC.placesAutocomplete, request),
    details: (placeId, sessionToken) => ipcRenderer.invoke(IPC.placesDetails, placeId, sessionToken),
    tile: (request) => ipcRenderer.invoke(IPC.placesTile, request),
    paths: (request) => ipcRenderer.invoke(IPC.placesPaths, request)
  },
  weather: {
    forecast: (request) => ipcRenderer.invoke(IPC.weatherForecast, request),
    run: (model) => ipcRenderer.invoke(IPC.weatherRun, model),
    grid: (request) => ipcRenderer.invoke(IPC.weatherGrid, request)
  },
  maps: {
    resolveShortLink: (url) => ipcRenderer.invoke(IPC.mapsResolveShortLink, url)
  },
  canopy: {
    block: (request) => ipcRenderer.invoke(IPC.canopyBlock, request)
  },
  deviceLocation,
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  onMenuCommand: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, command: MenuCommand) => listener(command)
    ipcRenderer.on(IPC.menuCommand, handler)
    return () => ipcRenderer.removeListener(IPC.menuCommand, handler)
  },
  onViewLink: (listener) => {
    const take = async (): Promise<void> => {
      const url = (await ipcRenderer.invoke(IPC.viewLinkTake)) as string | null
      if (url) listener(url)
    }
    const handler = (): void => void take()
    ipcRenderer.on(IPC.viewLinkOpened, handler)
    handler()
    return () => ipcRenderer.removeListener(IPC.viewLinkOpened, handler)
  }
}

contextBridge.exposeInMainWorld('photoearth', api)
