import { app, BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import type { ApiKeys, Settings } from '@shared/types'
import type { BookmarkStore } from './bookmarks'
import { createHandlers, type HandledChannel } from '../host/handlers'
import type { JsonFile } from './jsonStore'
import { PhotoPicker } from './photoPicker'
import { GOOGLE_REFERER, network } from './network'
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
  // The native picker, attached to the window that asked (dialog is looked up per call).
  let pickerWindow: BrowserWindow | null = null
  const picker = new PhotoPicker((options) =>
    pickerWindow ? dialog.showOpenDialog(pickerWindow, options) : dialog.showOpenDialog(options)
  )

  const handlers = createHandlers({
    info: () => ({ version: app.getVersion(), platform: process.platform, googleReferer: GOOGLE_REFERER, disable3dTiles: !!disable3dTiles }),
    settings,
    secrets,
    bookmarks,
    network,
    openExternal: openExternalSafely,
    pickPhotos: (title) => picker.pick(title),
    readPickedPhoto: (token) => picker.read(token),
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
      if (channel === IPC.bookmarksPickPhotos) pickerWindow = BrowserWindow.fromWebContents(event.sender)
      return fn(...args)
    })
  }
}
