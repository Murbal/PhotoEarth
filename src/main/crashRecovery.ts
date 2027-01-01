import type { BrowserWindow, MessageBoxOptions } from 'electron'

/** The parts of Electron that recovery needs (injectable for tests). */
export interface CrashRecoveryDeps {
  ask: (win: BrowserWindow, options: MessageBoxOptions) => Promise<{ response: number }>
  quit: () => void
}

/**
 * Offers to reload the page after its process died (a crash, or out of memory), which otherwise
 * leaves a blank window. It asks rather than reloading by itself: every load starts another
 * Cesium ion session, and a page that crashes while loading would use them up in a loop.
 */
export function offerReloadAfterCrash(win: BrowserWindow, { ask, quit }: CrashRecoveryDeps): void {
  win.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (reason === 'clean-exit' || win.isDestroyed()) return
    console.error(`[photoearth] The page's process ended: ${reason} (exit code ${exitCode})`)
    void ask(win, {
      type: 'error',
      title: 'PhotoEarth',
      message: 'PhotoEarth has stopped working',
      detail: `${
        reason === 'oom' ? 'It ran out of memory. If this keeps happening, choose a lower quality preset in Settings.' : 'The page ended unexpectedly.'
      } Your saved locations are kept.`,
      buttons: ['Reload', 'Quit'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })
      .then(({ response }) => {
        if (response !== 0) quit()
        else if (!win.isDestroyed()) win.webContents.reload()
      })
      .catch((err) => console.error('[photoearth] Could not offer to reload:', err))
  })
}
