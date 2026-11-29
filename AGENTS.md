# PhotoEarth — Agent Notes

## Verification Commands
Run after making changes:
```bash
npm run typecheck && npm run lint && npm test && npm run build
```
After changes to `src/host/`, `src/ios/`, `src/shared/` or the renderer, also run `npm run build:ios` (it fails if a Cesium patch no longer applies, like `npm run build`). After changes to `ios/` (Swift, `project.yml`), build the app with `npm run ios -- --build-only` (macOS + Xcode).

## Code layout notes
- `src/host/` is the backend of `window.photoearth` for both platforms: keep it free of Electron and Node imports (files go through `HostFs`, requests through `HttpClient`). Electron-only code stays in `src/main/`; iOS-only code in `src/ios/` and `ios/`.
- `src/host/csp.ts` is also loaded by `vite.ios.config.ts`, so it imports `src/shared` by relative path, not `@shared`.

## Dev Environment & Cesium ion Quota (`PHOTOEARTH_NO_3D_TILES`)
- Photorealistic 3D Tiles are streamed through **Cesium ion** (asset `2275207`), which has a **1,000 root tile requests (sessions) / month** limit on the free Community plan.
- Every Electron launch starts a new session.
- **In git worktrees or UI/non-3D dev sessions**, set `PHOTOEARTH_NO_3D_TILES=1` in the shell environment (or in `.env`, see `.env.example`) before running `npm run dev` or `npm run ios` so you don't burn Cesium ion sessions unnecessarily. Each iOS app launch (or web content reload) with 3D Tiles is a session too.
- iOS debug builds also read `PHOTOEARTH_DEBUG_EVAL` (a script run once the page has loaded, e.g. to click through the UI in the simulator); pass it as `SIMCTL_CHILD_PHOTOEARTH_DEBUG_EVAL` to `xcrun simctl launch`. `PHOTOEARTH_DEBUG_ORIENTATION=landscape` (or `portrait`) turns a debug build sideways, for checking the landscape layout in a headless simulator.
- With `PHOTOEARTH_NO_3D_TILES=1` the 3D view shows the Cesium World Terrain globe instead.
- Note: Do **not** cache `root.json` or session tokens to disk across restarts (prohibited by Google Maps Platform & Cesium ion ToS).
