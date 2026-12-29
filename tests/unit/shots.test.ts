import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHandlers } from '../../src/host/handlers'
import { BookmarkStore } from '../../src/main/bookmarks'
import { IPC } from '../../src/shared/ipc'
import { crc32, embedPngText, extractPngText, isPng, PHOTOEARTH_PNG_KEYWORD } from '../../src/shared/pngMetadata'
import {
  applyShotPatch,
  buildShotRecipe,
  defaultShotScene,
  parseShotRecipe,
  safeShotFilename,
  sanitizeSavedShot
} from '../../src/shared/shots'
import { defaultViewfinder } from '../../src/shared/settings'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'photoearth-shots-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

/** Minimal valid 1×1 PNG (signature + IHDR + IDAT + IEND). */
function makeMinimalPng(): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length)
    out[0] = (data.length >>> 24) & 0xff
    out[1] = (data.length >>> 16) & 0xff
    out[2] = (data.length >>> 8) & 0xff
    out[3] = data.length & 0xff
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    const c = crc32(out, 4, 8 + data.length)
    out[8 + data.length] = (c >>> 24) & 0xff
    out[9 + data.length] = (c >>> 16) & 0xff
    out[10 + data.length] = (c >>> 8) & 0xff
    out[11 + data.length] = c & 0xff
    return out
  }
  const ihdr = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
  const idat = new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const buf = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    buf.set(p, off)
    off += p.length
  }
  return buf
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1])

const sampleCamera = {
  longitude: 7.9091234,
  latitude: 46.5934567,
  height: 1624.5,
  heading: 142.35,
  pitch: -4.25,
  roll: 0.5
}

const sampleViewfinder = {
  ...defaultViewfinder(),
  sensor: 'apsc' as const,
  focalLength: 35,
  aspect: '3:2' as const,
  portrait: true,
  guide: 'phi' as const
}

const sampleTime = {
  utc: '2026-10-14T05:18:30.000Z',
  timeZone: 'Europe/Zurich'
}

const sampleScene = {
  ...defaultShotScene(),
  lighting: 'sun' as const,
  shadows: true,
  detailShadows: false,
  verticalExaggeration: 1.5,
  placeLabels: false,
  nightSky: { ...defaultShotScene().nightSky, enabled: true, constellations: false, brightness: 1.8 }
}

const sampleMeta = {
  heightMsl: 1575.2,
  heightAgl: 1.7,
  eyeLevel: true,
  target: { latitude: 46.547, longitude: 7.962 },
  sun: { azimuth: 108.4, altitude: 3.2 },
  moon: { azimuth: 255.1, altitude: 18.7, illumination: 0.42 },
  milkyWay: { azimuth: 210.5, altitude: -12.3 }
}

describe('pngMetadata', () => {
  it('embeds and extracts UTF-8 metadata cleanly before IEND', () => {
    const png = makeMinimalPng()
    expect(isPng(png)).toBe(true)
    const payload = JSON.stringify({ name: 'Mönch · 50 mm · 富士山', value: 42 })
    const withMeta = embedPngText(png, PHOTOEARTH_PNG_KEYWORD, payload)
    expect(isPng(withMeta)).toBe(true)
    expect(withMeta.length).toBeGreaterThan(png.length)
    // Last 12 bytes are still IEND.
    expect(String.fromCharCode(...withMeta.subarray(withMeta.length - 8, withMeta.length - 4))).toBe('IEND')
    expect(extractPngText(withMeta, PHOTOEARTH_PNG_KEYWORD)).toBe(payload)
    expect(extractPngText(withMeta, 'OtherKey')).toBeNull()
  })

  it('replaces an existing chunk with the same keyword instead of duplicating it', () => {
    const png = makeMinimalPng()
    const first = embedPngText(png, PHOTOEARTH_PNG_KEYWORD, '{"v":1}')
    const second = embedPngText(first, PHOTOEARTH_PNG_KEYWORD, '{"v":2}')
    expect(extractPngText(second, PHOTOEARTH_PNG_KEYWORD)).toBe('{"v":2}')
    expect(second.length).toBe(first.length)
  })

  it('handles non-PNG and truncated data gracefully', () => {
    expect(isPng(JPEG)).toBe(false)
    expect(embedPngText(JPEG, PHOTOEARTH_PNG_KEYWORD, 'x')).toBe(JPEG)
    expect(extractPngText(JPEG, PHOTOEARTH_PNG_KEYWORD)).toBeNull()
    expect(extractPngText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 99]), PHOTOEARTH_PNG_KEYWORD)).toBeNull()
  })
})

describe('shots recipe & sanitizers', () => {
  it('round-trips exact view details through buildShotRecipe and parseShotRecipe', () => {
    const recipe = buildShotRecipe({
      name: 'Lauterbrunnen Sunrise',
      notes: 'Tripod near fence',
      createdAt: '2026-10-14T05:18:30.000Z',
      camera: sampleCamera,
      viewfinder: sampleViewfinder,
      time: sampleTime,
      scene: sampleScene,
      meta: sampleMeta
    })
    const parsed = parseShotRecipe(JSON.stringify(recipe))
    expect(parsed).toEqual(recipe)
  })

  it('rejects malformed recipes and clamps out-of-range fields', () => {
    expect(parseShotRecipe('{bad json')).toBeNull()
    expect(parseShotRecipe(JSON.stringify({ name: 'No camera' }))).toBeNull()
    const parsed = parseShotRecipe(
      JSON.stringify({
        name: '   ',
        camera: { ...sampleCamera, latitude: 120, pitch: -120 },
        viewfinder: { focalLength: 99999, sensor: 'unknown', portrait: true },
        time: { utc: '2026-01-01T00:00:00Z', timeZone: 'UTC' },
        scene: { verticalExaggeration: 99, lighting: 'flat' },
        meta: { eyeLevel: true, moon: { azimuth: -30, altitude: 10, illumination: 2 } }
      })
    )!
    expect(parsed.name).toBe('Untitled composition')
    expect(parsed.camera.latitude).toBe(90)
    expect(parsed.camera.pitch).toBe(-90)
    expect(parsed.viewfinder.focalLength).toBe(800)
    expect(parsed.viewfinder.sensor).toBe('ff')
    expect(parsed.viewfinder.portrait).toBe(true)
    expect(parsed.scene.verticalExaggeration).toBe(3)
    expect(parsed.scene.lighting).toBe('flat')
    expect(parsed.meta.moon).toEqual({ azimuth: 330, altitude: 10, illumination: 1 })
  })

  it('sanitizes filenames safely across platforms', () => {
    expect(safeShotFilename('Jungfrau / Eiger: 50 mm?')).toBe('Jungfrau Eiger 50 mm')
    expect(safeShotFilename('   ...   ')).toBe('photoearth-composition')
  })

  it('protects immutable fields in applyShotPatch', () => {
    const id = '11111111-2222-4333-8444-555555555555'
    const shot = sanitizeSavedShot({
      id,
      file: `${id}.png`,
      name: 'Shot A',
      createdAt: '2026-10-14T05:18:30.000Z',
      notes: '',
      bytes: 1234,
      width: 1200,
      height: 800,
      camera: sampleCamera,
      viewfinder: sampleViewfinder,
      time: sampleTime,
      scene: sampleScene,
      meta: sampleMeta,
      locationId: null
    })!
    const updated = applyShotPatch(shot, { name: 'Shot B', notes: 'Best light', id: 'evil', file: 'evil.png', camera: { ...sampleCamera, heading: 0 } })!
    expect(updated.name).toBe('Shot B')
    expect(updated.notes).toBe('Best light')
    expect(updated.id).toBe(id)
    expect(updated.file).toBe(`${id}.png`)
    expect(updated.camera).toEqual(sampleCamera)
  })
})

describe('BookmarkStore shots persistence', () => {
  it('stores viewfinder PNGs with embedded metadata, persists across restarts, keeps files during orphan sweep, and deletes cleanly', () => {
    const dir = tempDir()
    let store = new BookmarkStore(dir)
    const loc = store.create({ name: 'Mürren', camera: sampleCamera })
    const recipe = buildShotRecipe({
      name: 'Mürren · 35 mm',
      notes: '',
      createdAt: '2026-10-14T05:18:30.000Z',
      camera: sampleCamera,
      viewfinder: sampleViewfinder,
      time: sampleTime,
      scene: sampleScene,
      meta: sampleMeta
    })
    const pngWithMeta = embedPngText(makeMinimalPng(), PHOTOEARTH_PNG_KEYWORD, JSON.stringify(recipe))

    const res = store.createShot({
      name: 'Mürren · 35 mm',
      notes: 'Early light',
      camera: sampleCamera,
      viewfinder: sampleViewfinder,
      time: sampleTime,
      scene: sampleScene,
      meta: sampleMeta,
      locationId: loc.id,
      data: pngWithMeta,
      thumb: JPEG,
      width: 1200,
      height: 800
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const shot = res.shot
    expect(shot.file).toBe(`${shot.id}.png`)
    expect(shot.locationId).toBe(loc.id)

    // Stored PNG retains the embedded PhotoEarth metadata chunk verbatim.
    const storedBytes = new Uint8Array(readFileSync(join(dir, 'photos', shot.file)))
    expect(parseShotRecipe(extractPngText(storedBytes, PHOTOEARTH_PNG_KEYWORD)!)).toEqual(recipe)

    // Reopening runs orphan cleanup and keeps the shot + its image/thumbnail intact.
    store.flush()
    store = new BookmarkStore(dir)
    expect(store.listShots()).toEqual([shot])
    expect(readdirSync(join(dir, 'photos')).sort()).toEqual([shot.file, `${shot.id}.thumb.jpg`].sort())

    // Editing name & notes persists.
    const edited = store.updateShot(shot.id, { name: 'Mürren Ridge · 35 mm', notes: 'Updated' })!
    expect(edited.name).toBe('Mürren Ridge · 35 mm')
    expect(edited.notes).toBe('Updated')

    // Exports carry the current name and notes, not the ones embedded at capture.
    const exported: string[][] = []
    const handlers = createHandlers({
      bookmarks: store,
      exportShot: async (...args: string[]) => {
        exported.push(args)
        return { ok: true }
      }
    } as unknown as Parameters<typeof createHandlers>[0])
    void handlers[IPC.shotsExport](shot.id)
    expect(exported[0].slice(0, 2)).toEqual([shot.file, 'Mürren Ridge · 35 mm.png'])
    expect(parseShotRecipe(exported[0][2])).toEqual({ ...recipe, name: 'Mürren Ridge · 35 mm', notes: 'Updated', capturedAt: shot.createdAt })

    // Removing the linked location detaches the shot instead of deleting it.
    store.remove(loc.id)
    expect(store.listShots()[0].locationId).toBeNull()

    // Removing the shot deletes both image and thumbnail from photos/.
    expect(store.removeShot(shot.id)).toBe(true)
    expect(store.removeShot(shot.id)).toBe(false)
    expect(store.listShots()).toEqual([])
    expect(readdirSync(join(dir, 'photos'))).toEqual([])
  })

  it('cleans up photo files if shot metadata is invalid', () => {
    const dir = tempDir()
    const store = new BookmarkStore(dir)
    const res = store.createShot({
      name: 'Broken',
      camera: { longitude: 'bad' },
      data: makeMinimalPng(),
      thumb: JPEG,
      width: 100,
      height: 100
    })
    expect(res.ok).toBe(false)
    expect(store.listShots()).toEqual([])
    expect(existsSync(join(dir, 'photos')) ? readdirSync(join(dir, 'photos')) : []).toEqual([])
  })
})
