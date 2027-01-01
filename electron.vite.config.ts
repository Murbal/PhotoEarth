import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { applyWslGpuEnv } from './src/main/wslGpu'
import { cesiumOptimizations } from './vite/cesium'
import { cesiumAssets } from './vite/cesiumAssets'

// Under WSL, Electron (started by electron-vite with this process's environment) renders on
// the GPU through Mesa d3d12 instead of software OpenGL. See src/main/wslGpu.ts.
applyWslGpuEnv()

// Electron (45 here) has no postinstall: its binary is downloaded the first time the
// package is required. electron-vite looks for the binary without requiring the package, so
// on a fresh install (where nothing else has required it yet) dev and
// preview fail with "Electron uninstall". Requiring it here downloads the binary for this
// platform if needed and hands electron-vite its path.
process.env.ELECTRON_EXEC_PATH ||= createRequire(__filename)('electron') as string

// PHOTOEARTH_OUT_DIR: build somewhere else, so scripts/drive.mjs leaves out/ alone.
const outDir = resolve(__dirname, process.env.PHOTOEARTH_OUT_DIR || 'out')

const sharedAlias = { '@shared': resolve(__dirname, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: sharedAlias },
    build: { outDir: resolve(outDir, 'main'), emptyOutDir: true }
  },
  preload: {
    resolve: { alias: sharedAlias },
    build: { outDir: resolve(outDir, 'preload'), emptyOutDir: true }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        ...sharedAlias,
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    },
    define: {
      // Absolute path so it resolves both on the dev server and on the app:// protocol.
      CESIUM_BASE_URL: JSON.stringify('/cesium/')
    },
    plugins: [react(), cesiumAssets(__dirname), cesiumOptimizations()],
    // The dev server pre-bundles Cesium; give it the same changes as the production build.
    optimizeDeps: { rolldownOptions: { plugins: [cesiumOptimizations()] } },
    build: {
      outDir: resolve(outDir, 'renderer'),
      emptyOutDir: true,
      chunkSizeWarningLimit: 8000,
      // PHOTOEARTH_PROFILE=1: unminified, so CPU profiles name Cesium's and the app's functions.
      minify: process.env.PHOTOEARTH_PROFILE !== '1',
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html')
      }
    },
    server: { port: 5173 }
  }
})
