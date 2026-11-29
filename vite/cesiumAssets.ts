import { cpSync, createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import type { Plugin } from 'vite'

// Cesium ships pre-built workers, assets and third-party wasm that must be served
// from CESIUM_BASE_URL at runtime. This plugin serves them in dev and copies them
// next to the renderer bundle in production builds.
const CESIUM_DIRS = ['Workers', 'ThirdParty', 'Assets', 'Widgets']
const MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.css': 'text/css',
  '.ktx2': 'image/ktx2'
}

/** `projectRoot`: the folder with node_modules/cesium. */
export function cesiumAssets(projectRoot: string): Plugin {
  const CESIUM_BUILD = resolve(projectRoot, 'node_modules/cesium/Build/Cesium')
  let outDir = ''
  return {
    name: 'photoearth:cesium-assets',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    configureServer(server) {
      server.middlewares.use('/cesium', (req, res, next) => {
        const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
        const file = normalize(join(CESIUM_BUILD, urlPath))
        if (!file.startsWith(CESIUM_BUILD) || !existsSync(file) || !statSync(file).isFile()) {
          next()
          return
        }
        res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream')
        createReadStream(file).pipe(res)
      })
    },
    writeBundle() {
      for (const dir of CESIUM_DIRS) {
        cpSync(join(CESIUM_BUILD, dir), join(outDir, 'cesium', dir), { recursive: true })
      }
    }
  }
}
