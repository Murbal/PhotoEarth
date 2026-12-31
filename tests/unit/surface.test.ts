import { describe, expect, it } from 'vitest'
import { CANOPY_BLOCK, canopyPixelSize, quadkey, WEB_MERCATOR_HALF } from '@shared/canopy'
import { blockBounds, chmSurface, classifySurface, globalBlock, mayHaveLidar, ndsmOf, parseFloatTiff, tirolCoveragesFor } from '@shared/surface'

const N = CANOPY_BLOCK

/** A little-endian float32 TIFF, tiled `tile` × `tile`, with GeoTIFF tie point and scale. */
function floatTiff(width: number, values: (i: number, j: number) => number, tile: number, origin = { x: 100, y: 200 }, pixel = 2): Uint8Array {
  const across = Math.ceil(width / tile)
  const tiles = across * across
  const tagCount = 11
  const ifd = 8
  const ifdBytes = 2 + tagCount * 12 + 4
  let at = ifd + ifdBytes
  const offsetsAt = at
  at += 4 * tiles
  const countsAt = at
  at += 4 * tiles
  const scaleAt = at
  at += 24
  const tieAt = at
  at += 48
  const dataAt = at
  const buf = new Uint8Array(dataAt + tiles * tile * tile * 4)
  const v = new DataView(buf.buffer)
  v.setUint16(0, 0x4949, true)
  v.setUint16(2, 42, true)
  v.setUint32(4, ifd, true)
  v.setUint16(ifd, tagCount, true)
  const tags: Array<[number, number, number, number]> = [
    [256, 3, 1, width],
    [257, 3, 1, width],
    [258, 3, 1, 32],
    [259, 3, 1, 1],
    [277, 3, 1, 1],
    [322, 3, 1, tile],
    [323, 3, 1, tile],
    [324, 4, tiles, tiles === 1 ? dataAt : offsetsAt],
    [325, 4, tiles, tiles === 1 ? tile * tile * 4 : countsAt],
    [339, 3, 1, 3],
    [33550, 12, 3, scaleAt]
  ]
  tags.forEach(([tag, type, count, value], k) => {
    const e = ifd + 2 + k * 12
    v.setUint16(e, tag, true)
    v.setUint16(e + 2, type, true)
    v.setUint32(e + 4, count, true)
    if (type === 3 && count === 1) v.setUint16(e + 8, value, true)
    else v.setUint32(e + 8, value, true)
  })
  // Tie point tag (33922) goes in place of the IFD's last slot: rewrite the count to include it.
  v.setUint16(ifd, tagCount + 1, true)
  const extra = new Uint8Array(buf.length + 12)
  extra.set(buf.subarray(0, ifd + 2 + tagCount * 12))
  const ev = new DataView(extra.buffer)
  const e = ifd + 2 + tagCount * 12
  ev.setUint16(e, 33922, true)
  ev.setUint16(e + 2, 12, true)
  ev.setUint32(e + 4, 6, true)
  ev.setUint32(e + 8, tieAt + 12, true)
  ev.setUint32(e + 12, 0, true) // next IFD
  extra.set(buf.subarray(ifd + 2 + tagCount * 12 + 4), e + 16)
  // Everything after the IFD moved by 12 bytes: fix the offsets.
  const shift = 12
  const fix = (k: number) => ev.setUint32(ifd + 2 + k * 12 + 8, ev.getUint32(ifd + 2 + k * 12 + 8, true) + shift, true)
  fix(7)
  if (tiles > 1) fix(8)
  fix(10)
  ev.setFloat64(scaleAt + shift, pixel, true)
  ev.setFloat64(scaleAt + shift + 8, pixel, true)
  ;[0, 0, 0, origin.x, origin.y, 0].forEach((x, i) => ev.setFloat64(tieAt + shift + 8 * i, x, true))
  for (let t = 0; t < tiles; t++) {
    ev.setUint32(offsetsAt + shift + 4 * t, dataAt + shift + t * tile * tile * 4, true)
    ev.setUint32(countsAt + shift + 4 * t, tile * tile * 4, true)
    const tx = t % across
    const ty = Math.floor(t / across)
    for (let r = 0; r < tile; r++) {
      for (let q = 0; q < tile; q++) ev.setFloat32(dataAt + shift + (t * tile * tile + r * tile + q) * 4, values(tx * tile + q, ty * tile + r), true)
    }
  }
  return extra
}

describe('laser-scan rasters', () => {
  it('reads a tiled float GeoTIFF with its grid', () => {
    const r = parseFloatTiff(floatTiff(8, (i, j) => j * 8 + i + 0.5, 4))
    expect(r).not.toBeNull()
    expect(r!.width).toBe(8)
    expect(r!.data[0]).toBe(0.5)
    expect(r!.data[5 * 8 + 6]).toBe(46.5)
    expect(r!.origin).toEqual({ x: 100, y: 200 })
    expect(r!.pixel).toEqual({ x: 2, y: 2 })
    expect(parseFloatTiff(new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8]))).toBeNull()
  })

  it('takes height above ground where both models have data', () => {
    const nd = ndsmOf(new Float32Array([510, 0, 505]), new Float32Array([500, 500, 0]))
    expect(nd[0]).toBe(10)
    expect(Number.isNaN(nd[1])).toBe(true)
    expect(Number.isNaN(nd[2])).toBe(true)
  })
})

describe('blocks and coverage', () => {
  it('places global blocks on the Mercator grid', () => {
    const g = globalBlock(quadkey(550, 334, 10), 1, 3, 5)
    expect(g).toEqual({ bx: 550 * 32 + 3, by: 334 * 32 + 5 })
    const b = blockBounds(0, 0, 0)
    expect(b.west).toBeCloseTo(-WEB_MERCATOR_HALF, 3)
    expect(b.north).toBeCloseTo(WEB_MERCATOR_HALF, 3)
    expect(b.east - b.west).toBeCloseTo(512 * canopyPixelSize(0), 6)
  })

  it('knows which laser-scan grid covers where', () => {
    const at = (lon: number, lat: number) => {
      const R = WEB_MERCATOR_HALF / Math.PI
      const x = (R * lon * Math.PI) / 180
      const y = R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))
      return tirolCoveragesFor({ west: x - 10, south: y - 10, east: x + 10, north: y + 10 })
    }
    expect(at(12.106, 47.535)).toEqual(['M31']) // Kufstein
    expect(at(11.39, 47.265)).toEqual(['M28']) // Innsbruck
    expect(at(13.4, 52.5)).toEqual([]) // Berlin
    expect(mayHaveLidar(12.1, 47.5)).toBe(true)
    expect(mayHaveLidar(13.4, 52.5)).toBe(false)
  })
})

describe('classifySurface', () => {
  /** A 20 × 20 px flat roof (8 m), a rough 15 m crown CHMv2 sees, and a rough one it missed. */
  function scene() {
    const nd = new Float32Array(N * N)
    const chm = new Uint8Array(N * N)
    for (let j = 100; j < 120; j++) for (let i = 100; i < 120; i++) nd[j * N + i] = 8 + 0.05 * (i - 100) // pitched roof plane
    for (let j = 200; j < 212; j++) {
      for (let i = 200; i < 212; i++) {
        nd[j * N + i] = 12 + ((i * 7 + j * 13) % 5) // rough crown
        chm[j * N + i] = 6 // CHMv2 underestimates, but sees it
      }
    }
    // Missed by CHMv2: bumpy, not a plane.
    for (let j = 300; j < 312; j++) for (let i = 300; i < 312; i++) nd[j * N + i] = 10 + ((i * i * 31 + i * j * 17 + j * j * 7) % 7)
    return { nd, chm }
  }

  it('tells roofs from trees at fine pixels and takes the scanned heights', () => {
    const { nd, chm } = scene()
    const out = classifySurface(nd, chm, 1)
    expect(out[110 * N + 110]).toBeLessThan(0) // roof → building
    expect(out[100 * N + 100]).toBeLessThan(0) // its rim, too
    expect(-out[110 * N + 110] / 10).toBeCloseTo(8.5, 0)
    expect(out[205 * N + 205]).toBeGreaterThan(100) // tree, scanned height (> 10 m), not CHMv2's 6 m
    expect(out[305 * N + 305]).toBeGreaterThan(0) // rough, CHMv2 missed it: still a tree
    expect(out[50 * N + 50]).toBe(0)
  })

  it('counts everything raised outside the vegetation as building at coarse pixels', () => {
    const { nd, chm } = scene()
    const out = classifySurface(nd, chm, 3)
    expect(out[110 * N + 110]).toBeLessThan(0)
    expect(out[305 * N + 305]).toBeLessThan(0)
    expect(out[205 * N + 205]).toBeGreaterThan(0)
  })

  it('keeps CHMv2 where there is no scan', () => {
    const nd = new Float32Array(N * N).fill(Number.NaN)
    const chm = new Uint8Array(N * N).fill(14)
    chm[0] = 255
    const out = classifySurface(nd, chm, 1)
    expect(out[10]).toBe(140)
    expect(out[0]).toBe(0)
    expect(chmSurface(chm)[10]).toBe(140)
  })
})
