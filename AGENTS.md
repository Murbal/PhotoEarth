# PhotoEarth — Agent Notes

## Verification Commands
Run after making changes:
```bash
npm run typecheck && npm run lint && npm test && npm run build
```

## Seeing a change in the running app
Unit tests don't cover shaders, the map's clicks or how the UI fits together. Check those with `scripts/drive.mjs` rather than a script of your own (`node scripts/drive.mjs help`):
```bash
node scripts/drive.mjs start    # builds the working tree and launches an isolated copy
node scripts/drive.mjs go 46.5 8 --height 900
node scripts/drive.mjs shot     # prints the picture's path; look at it
node scripts/drive.mjs stop     # always, when you're done
```
- It uses no API keys and no Cesium ion session, and leaves `out/` and the user's settings alone.
- The ground is made up (`src/renderer/src/testWorld.ts`) and smooth. Loading times, frame rates and anything that depends on Google's real tiles still need a check on real data: ask the user before using their keys.
- Run `start` again after changing code.

## Code layout notes
- `src/host/` is the backend of `window.photoearth` that runs in Electron's main process: keep it free of Electron and Node imports (files go through `HostFs`, requests through `HttpClient`). Electron-only code stays in `src/main/`.

## Dev Environment & Cesium ion Quota (`PHOTOEARTH_NO_3D_TILES`)
- Photorealistic 3D Tiles are streamed through **Cesium ion** (asset `2275207`), which has a **1,000 root tile requests (sessions) / month** limit on the free Community plan.
- Every Electron launch starts a new session.
- **In git worktrees or UI/non-3D dev sessions**, set `PHOTOEARTH_NO_3D_TILES=1` in the shell environment (or in `.env`, see `.env.example`) before running `npm run dev` so you don't burn Cesium ion sessions unnecessarily.
- With `PHOTOEARTH_NO_3D_TILES=1` the 3D view shows the Cesium World Terrain globe instead.
- Note: Do **not** cache `root.json` or session tokens to disk across restarts (prohibited by Google Maps Platform & Cesium ion ToS).
