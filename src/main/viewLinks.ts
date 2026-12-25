import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import { isViewLink, VIEW_LINK_SCHEME } from '@shared/viewLink'

/**
 * photoearth:// links the operating system hands to the app. The latest one waits here until
 * the page asks for it: a link can start the app, long before there is a page to show it.
 * The page checks what is in it (shared/viewLink.ts).
 */
export class ViewLinks {
  private pending: string | null = null

  constructor(private readonly window: () => BrowserWindow | null) {
    // macOS sends an event, also for the link that starts the app; elsewhere it is an argument.
    app.on('open-url', (event, url) => {
      event.preventDefault()
      this.open(url)
    })
    this.fromArguments(process.argv)
    // The macOS and Linux packages declare the scheme themselves (electron-builder.yml).
    if (app.isPackaged && process.platform === 'win32') app.setAsDefaultProtocolClient(VIEW_LINK_SCHEME)
  }

  register(isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(IPC.viewLinkTake, (event) => {
      if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
      const link = this.pending
      this.pending = null
      return link
    })
  }

  fromArguments(argv: readonly string[]): void {
    const url = argv.slice(1).find(isViewLink)
    if (url) this.open(url)
  }

  private open(url: string): void {
    if (!isViewLink(url)) return
    this.pending = url.slice(0, 2000)
    this.window()?.webContents.send(IPC.viewLinkOpened)
  }
}
