import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { contentSecurityPolicy } from './src/host/csp'
import { cesiumOptimizations } from './vite/cesium'
import { cesiumAssets } from './vite/cesiumAssets'

/**
 * The iOS app's web content: the same renderer as the desktop app, with the in-page bridge of
 * src/ios in place of the Electron preload. Built into ios/PhotoEarth/www, which the app bundles
 * and serves from app://photoearth/ (SchemeHandler.swift).
 */

/** The CSP as a meta tag (the scheme handler serves files without headers of their own). */
function cspMeta(): Plugin {
  return {
    name: 'photoearth:ios-csp',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html.replace(
          '<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(undefined, { meta: true })}" />`
        )
    }
  }
}

export default defineConfig({
  root: resolve(__dirname, 'src/ios'),
  base: '/',
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src')
    }
  },
  define: {
    CESIUM_BASE_URL: JSON.stringify('/cesium/')
  },
  plugins: [react(), cspMeta(), cesiumAssets(__dirname), cesiumOptimizations()],
  build: {
    outDir: resolve(__dirname, 'ios/PhotoEarth/www'),
    emptyOutDir: true,
    // WKWebView on the oldest supported iOS (the app's deployment target).
    target: ['es2022', 'safari17'],
    chunkSizeWarningLimit: 8000,
    minify: process.env.PHOTOEARTH_PROFILE !== '1',
    rollupOptions: {
      input: resolve(__dirname, 'src/ios/index.html')
    }
  }
})
