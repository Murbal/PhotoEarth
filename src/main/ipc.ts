import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import { embedPngText, PHOTOEARTH_PNG_KEYWORD } from '@shared/pngMetadata'
import type { ApiKeys, ExportShotResult, Settings } from '@shared/types'
import type { BookmarkStore } from './bookmarks'
import { SurfaceReader } from '../host/canopy'
import { createHandlers, type HandledChannel } from '../host/handlers'
import { RouteStore } from '../host/routes'
import { WeatherGridReader } from '../host/weatherGrids'
import type { JsonFile } from './jsonStore'
import { nodeFs } from './nodeFs'
import { PhotoPicker } from './photoPicker'
import { electronHttp, GOOGLE_REFERER, network } from './network'
import type { SecretStore } from './secrets'
import { openExternalSafely } from './security'

interface Stores {
  settings: JsonFile<Settings>
  secrets: SecretStore
  bookmarks: BookmarkStore
  disable3dTiles?: boolean
  isTrustedSender: (event: IpcMainInvokeEvent | IpcMainEvent) => boolean
  /** Called after the stored keys change. */
  onKeysChanged?: (keys: ApiKeys) => void
}

export function registerIpc({ settings, secrets, bookmarks, disable3dTiles, isTrustedSender, onKeysChanged }: Stores): void {
  // The native picker & save dialog, attached to the window that asked.
  let dialogWindow: BrowserWindow | null = null
  const picker = new PhotoPicker((options) =>
    dialogWindow ? dialog.showOpenDialog(dialogWindow, options) : dialog.showOpenDialog(options)
  )

  const exportShot = async (file: string, suggestedName: string, recipe: string): Promise<ExportShotResult> => {
    const src = bookmarks.photos.resolve(file)
    if (!src) return { ok: false, error: 'The image file could not be found.' }
    const options: Electron.SaveDialogOptions = {
      title: 'Export composition image',
      defaultPath: suggestedName,
      filters: [{ name: 'PNG Image', extensions: ['png'] }]
    }
    const res = dialogWindow ? await dialog.showSaveDialog(dialogWindow, options) : await dialog.showSaveDialog(options)
    if (res.canceled || !res.filePath) return { ok: true, cancelled: true }
    try {
      await writeFile(res.filePath, embedPngText(await readFile(src), PHOTOEARTH_PNG_KEYWORD, recipe))
      return { ok: true, fileName: basename(res.filePath) }
    } catch (err) {
      console.error('[photoearth] Could not export composition image:', err)
      return { ok: false, error: 'The image could not be written to that location.' }
    }
  }

  const handlers = createHandlers({
    info: () => ({
      version: app.getVersion(),
      platform: process.platform,
      googleReferer: GOOGLE_REFERER,
      disable3dTiles: !!disable3dTiles,
      bookmarksUnreadable: bookmarks.unreadable
    }),
    settings,
    secrets,
    bookmarks,
    routes: new RouteStore(nodeFs, join(app.getPath('userData'), 'routes')),
    network,
    // Classified laser-scan blocks are kept on disk (CC BY 4.0 data).
    surface: new SurfaceReader(electronHttp, nodeFs, join(app.getPath('userData'), 'surface-cache')),
    weatherGrids: new WeatherGridReader(electronHttp),
    openExternal: openExternalSafely,
    pickPhotos: (title) => picker.pick(title),
    readPickedPhoto: (token) => picker.read(token),
    exportShot,
    onKeysChanged
  })

  for (const [channel, fn] of Object.entries(handlers) as Array<[HandledChannel, (...args: unknown[]) => unknown]>) {
    if (channel === IPC.settingsFlush) {
      // Sent (not invoked) while the window unloads.
      ipcMain.on(channel, (event, ...args) => {
        if (isTrustedSender(event)) fn(...args)
      })
      continue
    }
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
      if (channel === IPC.bookmarksPickPhotos || channel === IPC.shotsExport) dialogWindow = BrowserWindow.fromWebContents(event.sender)
      return fn(...args)
    })
  }
}
