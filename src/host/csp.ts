import { PHOTO_SCHEME } from '@shared/locations'
import { HIKING_TRAILS_ORIGIN, LIGHT_POLLUTION_ORIGINS } from '@shared/settings'

/** Remote origins the renderer may talk to: Google Map Tiles and Cesium ion. */
const TILE_ORIGINS = ['https://tile.googleapis.com']
const ION_ORIGINS = ['https://api.cesium.com', 'https://assets.ion.cesium.com', 'https://assets.cesium.com']

/** The page's Content Security Policy, sent as a header. */
export function contentSecurityPolicy(devServer?: string): string {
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
    'img-src': ["'self'", 'data:', 'blob:', `${PHOTO_SCHEME}:`, ...TILE_ORIGINS, ...ION_ORIGINS, ...LIGHT_POLLUTION_ORIGINS, HIKING_TRAILS_ORIGIN],
    'connect-src': ["'self'", 'data:', 'blob:', ...TILE_ORIGINS, ...ION_ORIGINS, ...LIGHT_POLLUTION_ORIGINS, HIKING_TRAILS_ORIGIN, ...(dev ? [devHttp, devWs] : [])],
    'font-src': ["'self'", 'data:'],
    'media-src': ["'none'"],
    'object-src': ["'none'"],
    'frame-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'none'"],
    'frame-ancestors': ["'none'"]
  }
  return Object.entries(directives)
    .map(([k, v]) => `${k} ${v.join(' ')}`)
    .join('; ')
}
