// Relative imports: the Vite config of the iOS build loads this file without the @shared alias.
import { PHOTO_SCHEME } from '../shared/locations'
import { LIGHT_POLLUTION_ORIGINS } from '../shared/settings'

/** Remote origins the renderer may talk to: Google Map Tiles and Cesium ion. */
const TILE_ORIGINS = ['https://tile.googleapis.com']
const ION_ORIGINS = ['https://api.cesium.com', 'https://assets.ion.cesium.com', 'https://assets.cesium.com']

/**
 * The page's Content Security Policy. Electron sends it as a header; iOS puts it in a meta tag,
 * where `frame-ancestors` doesn't apply (`meta: true` leaves it out).
 */
export function contentSecurityPolicy(devServer?: string, { meta = false } = {}): string {
  const dev = devServer ? new URL(devServer) : null
  const devHttp = dev ? `${dev.origin}` : ''
  const devWs = dev ? `ws://${dev.host}` : ''
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // wasm-unsafe-eval: Cesium's Draco / KTX2 decoders are WebAssembly.
    // Dev server only: React Refresh injects an inline preamble, and Vite pre-bundles all of
    // Cesium (including protobufjs, which probes modules with eval). Production builds are
    // tree-shaken and run under the strict policy.
    'script-src': ["'self'", "'wasm-unsafe-eval'", ...(dev ? ["'unsafe-inline'", "'unsafe-eval'", devHttp] : [])],
    'worker-src': ["'self'", 'blob:'],
    'style-src': ["'self'", "'unsafe-inline'"],
    // photo: the user's reference photos, served read-only from userData (protocol.ts).
    'img-src': ["'self'", 'data:', 'blob:', `${PHOTO_SCHEME}:`, ...TILE_ORIGINS, ...ION_ORIGINS, ...LIGHT_POLLUTION_ORIGINS],
    'connect-src': ["'self'", 'data:', 'blob:', ...TILE_ORIGINS, ...ION_ORIGINS, ...LIGHT_POLLUTION_ORIGINS, ...(dev ? [devHttp, devWs] : [])],
    'font-src': ["'self'", 'data:'],
    'media-src': ["'none'"],
    'object-src': ["'none'"],
    'frame-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'none'"],
    ...(meta ? {} : { 'frame-ancestors': ["'none'"] })
  }
  return Object.entries(directives)
    .map(([k, v]) => `${k} ${v.join(' ')}`)
    .join('; ')
}
