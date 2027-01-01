// Only bundled into test builds (VITE_PHOTOEARTH_TEST=1), which scripts/drive.mjs and other scripts
// driving the app use. Exposes a few Cesium math classes; importing the whole namespace would
// defeat tree-shaking and pull in code that evaluates strings, which the CSP blocks.
import { Cartesian2, Cartesian3, Cartographic, Matrix4, Rectangle, Transforms } from 'cesium'
import { getCommands, runCommand } from './commands'
import type { Engine } from './engine/Engine'
import { getEngine } from './engine/instance'
import { appState } from './store/appStore'
import { createTestTerrain, testTiles, worldHeight } from './testWorld'

/** What the 3D view shows: made-up 3D tiles over the same terrain, that terrain alone, or nothing but the app's own. */
export type TestWorld = 'tiles' | 'terrain' | 'none'

export interface TestView {
  latitude: number
  longitude: number
  /** Camera height above the ground, meters. */
  height: number
  heading: number
  pitch: number
}

const WORLD_KEY = 'photoearth-test-world'
/** Longer than Cesium takes to notice that the camera stopped. */
const QUIET_MS = 700

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const rad = (degrees: number): number => (degrees * Math.PI) / 180

/** The engine, once it has started. */
async function engineReady(): Promise<Engine> {
  for (;;) {
    const engine = getEngine()
    if (engine && appState().booted) return engine
    await sleep(20)
  }
}

/** Ground height above the ellipsoid at a point, meters: 0 without a made-up world. */
function groundHeight(latitude: number, longitude: number): number {
  return appState().terrainReady ? worldHeight(rad(longitude), rad(latitude)) : 0
}

async function loadWorld(world: TestWorld, latencyMs?: number): Promise<void> {
  const engine = await engineReady()
  // Kept across reloads of the page.
  sessionStorage.setItem(WORLD_KEY, JSON.stringify({ world, latencyMs }))
  if (world === 'none') return
  engine.terrain.use(createTestTerrain())
  appState().dismissBanner('tiles')
  if (world === 'tiles') await engine.tiles.loadFrom(async () => testTiles(latencyMs))
}

/** What the view still waits for; empty once it is finished. */
function busyWith(engine: Engine): string[] {
  const { moving, renderLoop } = engine as unknown as { moving: boolean; renderLoop: { isBusy(): boolean } }
  const { pendingTiles, terrainShadows, trees, weatherLayer } = appState()
  const { tileset } = engine.tiles
  const reasons = {
    'the camera to stop': moving,
    'map tiles': pendingTiles > 0 || (!!tileset && !tileset.tilesLoaded),
    'terrain shadows': terrainShadows === 'loading',
    trees: trees === 'loading',
    weather: weatherLayer.status === 'loading',
    'the scene to come to rest': renderLoop.isBusy()
  }
  return Object.entries(reasons).filter(([, busy]) => busy).map(([reason]) => reason)
}

/** Waits until the camera rests and everything in view has loaded. Returns what is still missing after `timeoutMs`. */
async function settled(timeoutMs = 30_000): Promise<string[]> {
  const engine = await engineReady()
  const end = performance.now() + timeoutMs
  engine.requestRender()
  let quietSince = performance.now()
  let reasons: string[] = []
  while (performance.now() < end) {
    await sleep(50)
    const now = busyWith(engine)
    if (now.length > 0) {
      reasons = now
      quietSince = performance.now()
    } else if (performance.now() - quietSince >= QUIET_MS) return []
  }
  return reasons
}

async function go(view: TestView): Promise<void> {
  const engine = await engineReady()
  const { latitude, longitude, heading, pitch } = view
  engine.camera.setView({ latitude, longitude, heading, pitch, roll: 0, height: groundHeight(latitude, longitude) + view.height })
  engine.requestRender()
}

export const testApi = {
  ready: async (): Promise<void> => void (await engineReady()),
  appState,
  commands: () => getCommands().map(({ id, title, group }) => ({ id, title, group })),
  runCommand: (id: string): void => {
    if (!getCommands().some((c) => c.id === id)) throw new Error(`There is no command "${id}"`)
    runCommand(id)
  },
  loadWorld,
  groundHeight,
  settled,
  waitingFor: async () => busyWith(await engineReady()),
  go
}

export function installTestHooks(): void {
  Object.assign(window, {
    Cesium: { Cartesian2, Cartesian3, Cartographic, Matrix4, Rectangle, Transforms },
    photoearthTest: testApi
  })
  const saved = sessionStorage.getItem(WORLD_KEY)
  if (saved) {
    const { world, latencyMs } = JSON.parse(saved) as { world: TestWorld; latencyMs?: number }
    void loadWorld(world, latencyMs)
  }
}
