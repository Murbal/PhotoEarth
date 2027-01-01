import 'cesium/Build/Cesium/Widgets/CesiumWidget/CesiumWidget.css'
import './styles/app.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { RootBoundary } from './components/ErrorBoundary'

// Cesium loads workers and assets from here (copied next to the bundle at build time).
;(window as unknown as { CESIUM_BASE_URL: string }).CESIUM_BASE_URL = '/cesium/'

// Test builds (VITE_PHOTOEARTH_TEST=1) expose the app's state and a made-up world for scripts/drive.mjs.
if (import.meta.env.VITE_PHOTOEARTH_TEST === '1') void import('./testHooks').then(({ installTestHooks }) => installTestHooks())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootBoundary>
      <App />
    </RootBoundary>
  </StrictMode>
)
