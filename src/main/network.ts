import { net, session } from 'electron'
import { createNetwork, MAP_TILES_SESSION_URL, type HttpClient } from '../host/network'
import type { ManualRedirectFetch } from '../host/shortLinks'

export { GOOGLE_REFERER } from '../host/network'

/**
 * Whether the Map Tiles key needs the fixed Referer: it does unless a request without one
 * succeeds. Uses its own in-memory session, which has no Referer hook. Unknown (offline,
 * quota, other errors) counts as needed, which is always safe.
 */
export async function mapTilesNeedsReferer(key: string): Promise<boolean> {
  try {
    const res = await session.fromPartition('photoearth-referer-probe').fetch(`${MAP_TILES_SESSION_URL}?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapType: 'roadmap', language: 'en-US', region: 'US' }),
      signal: AbortSignal.timeout(10000)
    })
    return !(res.status >= 200 && res.status < 300)
  } catch {
    return true
  }
}

/**
 * One request that stops at the first redirect, reporting it as a 3xx with its `location`.
 * `net.fetch` can't do this (in Electron, `redirect: 'manual'` rejects with "Redirect was
 * cancelled"), so this uses `net.request`, the same network stack. Runs in its own in-memory
 * session: no cookies, no Referer hook, no headers of ours. Aborts as soon as the headers
 * arrive, so no response body is ever read.
 */
const singleHopFetch: ManualRedirectFetch = (url, { signal }) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const req = net.request({
      url,
      session: session.fromPartition('photoearth-short-links'),
      redirect: 'manual',
      credentials: 'omit',
      useSessionCookies: false,
      cache: 'no-store'
    })
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      fn()
      req.abort()
    }
    const headers = (location: string | null) => ({ get: (name: string) => (name.toLowerCase() === 'location' ? location : null) })
    const onAbort = () => settle(() => reject(signal.reason))
    signal.addEventListener('abort', onAbort, { once: true })
    req.on('redirect', (status, _method, redirectUrl) => settle(() => resolve({ status, headers: headers(redirectUrl) })))
    req.on('response', (res) => {
      const location = res.headers.location
      settle(() => resolve({ status: res.statusCode, headers: headers(Array.isArray(location) ? location[0] : (location ?? null)) }))
    })
    req.on('error', (err) => settle(() => reject(err)))
    req.end()
  })

/** Electron's network stack (Chromium's, with the system proxy and certificates). */
export const electronHttp: HttpClient = {
  async request(url, init, timeoutMs) {
    try {
      const res = await net.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
      return { status: res.status, body: await res.text() }
    } catch {
      return { status: 0, body: '' }
    }
  },
  async requestBytes(url, timeoutMs, headers) {
    try {
      const res = await net.fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        credentials: 'omit',
        // The HTTP cache lets only one request per address run at a time, so parts of a file would
        // load one after another.
        cache: headers?.Range ? 'no-store' : 'default'
      })
      return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) }
    } catch {
      return { status: 0, body: new Uint8Array() }
    }
  },
  isOnline: () => net.isOnline(),
  singleHop: singleHopFetch
}

export const network = createNetwork(electronHttp)
