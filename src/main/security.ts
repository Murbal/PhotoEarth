import { session, shell, type Session, type WebContents } from 'electron'
import { HIKING_TRAILS_ORIGIN } from '@shared/settings'
import { contentSecurityPolicy } from '../host/csp'
import { GOOGLE_REFERER } from './network'

export const APP_SCHEME = 'app'
export const APP_HOST = 'photoearth'
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`

export { contentSecurityPolicy }

const ALLOWED_PERMISSIONS = new Set(['pointerLock', 'clipboard-sanitized-write', 'fullscreen', 'geolocation'])

const GOOGLE_REQUESTS = 'https://*.googleapis.com/*'
/** Its usage policy asks for a correct referrer, which app:// pages don't send. */
const TRAIL_REQUESTS = `${HIKING_TRAILS_ORIGIN}/*`
const refererHooked = new WeakMap<Session, boolean>()

/**
 * Fixed Referer for Google origins so referrer-restricted keys can work from app://. The hook
 * makes every matching request (each 3D tile) wait on this process's JS thread, so it's only
 * installed for Google while the key may need it (see mapTilesNeedsReferer). A session has only
 * one such hook, so it always covers the hiking trail tiles as well.
 */
export function setGoogleRefererHook(ses: Session, enabled: boolean): void {
  if ((refererHooked.get(ses) ?? false) === enabled) return
  refererHooked.set(ses, enabled)
  ses.webRequest.onBeforeSendHeaders(
    { urls: enabled ? [GOOGLE_REQUESTS, TRAIL_REQUESTS] : [TRAIL_REQUESTS] },
    (details, callback) => callback({ requestHeaders: { ...details.requestHeaders, Referer: GOOGLE_REFERER } })
  )
}

export function hardenSession(ses: Session, devServer?: string): void {
  // On until a probe shows the key works without it.
  setGoogleRefererHook(ses, true)

  if (devServer) {
    const origin = new URL(devServer).origin
    const csp = contentSecurityPolicy(devServer)
    ses.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } })
    })
  }

  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
}

function isAppUrl(url: string, devServer?: string): boolean {
  return url.startsWith(`${APP_ORIGIN}/`) || (!!devServer && url.startsWith(devServer))
}

export function openExternalSafely(url: string): void {
  try {
    const { protocol } = new URL(url)
    if (protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:') void shell.openExternal(url)
  } catch {
    /* ignore malformed URLs */
  }
}

export function hardenWebContents(contents: WebContents, devServer?: string): void {
  contents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url, devServer)) {
      event.preventDefault()
      openExternalSafely(url)
    }
  })
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

export { session }
