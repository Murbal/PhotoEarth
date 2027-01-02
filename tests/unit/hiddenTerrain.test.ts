import { describe, expect, it } from 'vitest'
import { HiddenTerrain, type BoxLike } from '@renderer/lib/hiddenTerrain'
import { HiddenTiles, type BoxedTile, type PassView } from '@renderer/engine/HiddenTiles'

type Vec = [number, number, number]
type Ground = (x: number, y: number) => number

const RADIUS = 6_371_000
/** Two ranges of mountains across the view to the north, on a round Earth; the camera stands at x = y = 0. */
const mountains: Ground = (x, y) =>
  400 * Math.sin(x / 900) * Math.cos(y / 700) +
  1500 * Math.exp(-(((y - 5000 + 300 * Math.sin(x / 1500)) / 900) ** 2)) +
  2200 * Math.exp(-(((y - 14_000) / 2000) ** 2)) +
  60 * Math.sin(x / 130 + y / 90)
const flat: Ground = () => 0

/** World position: meters from the Earth's center, with the camera's place on the z axis. */
const world = (x: number, y: number, height: number): Vec => {
  const r = Math.hypot(x, y)
  const turn = r / RADIUS
  const out = RADIUS + height
  const across = r > 0 ? (Math.sin(turn) * out) / r : 0
  return [x * across, y * across, Math.cos(turn) * out]
}

/** A tile of `size` meters with the lowest corner x, y, in a turned box around its ground. */
function tileBox(ground: Ground, x: number, y: number, size: number, turned: number): BoxLike {
  const axes: Vec[] = [[Math.cos(turned), Math.sin(turned), 0], [-Math.sin(turned), Math.cos(turned), 0], [0, 0, 1]]
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  const n = 16
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const px = x + (size * i) / n
      const py = y + (size * j) / n
      const p = world(px, py, ground(px, py))
      axes.forEach((a, k) => {
        const v = a[0] * p[0] + a[1] * p[1] + a[2] * p[2]
        // What lies between the samples.
        low[k] = Math.min(low[k], v - 5)
        high[k] = Math.max(high[k], v + 5)
      })
    }
  }
  const mid = axes.map((_, k) => (low[k] + high[k]) / 2)
  const center = [0, 1, 2].map((i) => axes.reduce((sum, a, k) => sum + a[i] * mid[k], 0))
  return [...center, ...axes.flatMap((a, k) => [...a, (high[k] - low[k]) / 2]), 0]
}

interface Place extends BoxedTile {
  x: number
  y: number
  size: number
  children: Place[]
}
function tree(ground: Ground, x: number, y: number, size: number, smallest: number): Place {
  const half = size / 2
  return {
    x, y, size,
    geometricError: size / 40,
    peEpoch: 1,
    peBox: tileBox(ground, x, y, size, 0.3),
    children: size <= smallest ? [] : [[0, 0], [half, 0], [0, half], [half, half]].map(([i, j]) => tree(ground, x + i, y + j, half, smallest))
  }
}
const leaves = (t: Place): Place[] => (t.children.length ? t.children.flatMap(leaves) : [t])

/** Whether the straight line from the eye to the point misses the ground. */
function sees(ground: Ground, eye: Vec, to: Vec): boolean {
  const length = Math.hypot(to[0] - eye[0], to[1] - eye[1], to[2] - eye[2])
  for (let d = 5; d < length - 5; d += 10) {
    const [x, y, z] = [0, 1, 2].map((i) => eye[i] + ((to[i] - eye[i]) * d) / length)
    const across = Math.hypot(x, y)
    const along = Math.atan2(across, z) * RADIUS
    const px = across > 0 ? (x / across) * along : 0
    const py = across > 0 ? (y / across) * along : 0
    if (Math.hypot(x, y, z) - RADIUS < ground(px, py)) return false
  }
  return true
}

const root = tree(mountains, -16_000, -12_000, 32_000, 500)
const tiles = leaves(root)
const up: Vec = [0, 0, 1]
/** A point, as the smallest box there is. */
const hidesPoint = (t: HiddenTerrain, x: number, y: number, z: number): boolean => t.hides([x, y, z, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
const table = (ground: Ground, all: Place[], eye: Vec, slack: number): HiddenTerrain => {
  const t = new HiddenTerrain()
  t.begin(eye, up, slack)
  for (const tile of all) t.add(tile.peBox!)
  t.finish()
  return t
}

describe('hidden terrain', () => {
  it('never takes a place for hidden that can be seen, for any camera within the slack', () => {
    for (const [above, slack] of [[2, 0.5], [300, 40]]) {
      const eye = world(0, 0, mountains(0, 0) + above)
      const t = table(mountains, tiles, eye, slack)
      const hidden = tiles.filter((tile) => t.hides(tile.peBox!))
      expect(hidden.length).toBeGreaterThan(tiles.length / 10)
      const cameras: Vec[] = [eye, [eye[0] + slack, eye[1], eye[2]], [eye[0], eye[1], eye[2] + slack], [eye[0], eye[1] + slack, eye[2]]]
      let seen = 0
      hidden.forEach((tile, i) => {
        // One camera for each tile; the highest places are the ones to be seen first.
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
          const x = tile.x + u * tile.size
          const y = tile.y + v * tile.size
          if (sees(mountains, cameras[i % 4], world(x, y, mountains(x, y)))) seen++
        }
      })
      expect(seen).toBe(0)
    }
  })

  it('finds most of what the ridges hide', () => {
    const eye = world(0, 0, mountains(0, 0) + 2)
    const t = table(mountains, tiles, eye, 0.5)
    // The valley between the two ranges, and a place right in front.
    const valley = world(200, 8500, mountains(200, 8500))
    expect(hidesPoint(t, ...valley)).toBe(true)
    expect(hidesPoint(t, ...world(0, 300, mountains(0, 300) + 50))).toBe(false)
    expect(hidesPoint(t, ...world(200, 8500, 6000))).toBe(false)
  })

  it('isn’t misled by an enormous neighbor whose box reaches below everything', () => {
    const eye = world(0, 0, mountains(0, 0) + 2)
    const neighbor = [2_000_000, 0, RADIUS, 1, 0, 0, 2_500_000, 0, 1, 0, 2_500_000, 0, 0, 1, 6_000_000, 0]
    const count = (t: HiddenTerrain) => tiles.filter((tile) => t.hides(tile.peBox!)).length
    const t = new HiddenTerrain()
    t.begin(eye, up, 0.5)
    t.add(neighbor)
    for (const tile of tiles) t.add(tile.peBox!)
    t.finish()
    expect(count(t)).toBe(count(table(mountains, tiles, eye, 0.5)))
  })

  it('hides nothing on a plain, from far above, or from under the ground', () => {
    const plain = leaves(tree(flat, -8000, -8000, 16_000, 500))
    const near = table(flat, plain, world(0, 0, 100), 0.5)
    expect(plain.some((tile) => near.hides(tile.peBox!))).toBe(false)
    const high = table(mountains, tiles, world(0, 0, 30_000), 0.5)
    expect(tiles.some((tile) => high.hides(tile.peBox!))).toBe(false)
    const under = table(mountains, tiles, world(0, 0, -3000), 0.5)
    expect(tiles.some((tile) => under.hides(tile.peBox!))).toBe(false)
  })
})

describe('hidden tiles by pass', () => {
  const RENDER = 0
  const PICK = 1
  const FLIGHT = 4
  const MOST_DETAILED = 6
  // Behind the first range.
  const at = (x: number, above: number): PassView => {
    const [px, py, pz] = world(x, 0, mountains(x, 0) + above)
    return { px, py, pz, sseScale: 1200, maximumError: 2 }
  }
  const pass = (h: HiddenTiles, kind: number, view: PassView, boxes = 1) => {
    h.beginPass(kind, root, view, 1, boxes)
    return h.look
  }
  const hidden = (h: HiddenTiles) => tiles.filter((t) => h.hides(t.peBox!)).length

  it('looks from the camera, and leaves picks and height queries alone', () => {
    const h = new HiddenTiles()
    expect(pass(h, RENDER, at(0, 2))).not.toBe(0)
    expect(hidden(h)).toBeGreaterThan(0)
    for (const kind of [PICK, MOST_DETAILED]) {
      expect(pass(h, kind, at(0, 2))).toBe(0)
      expect(hidden(h)).toBe(0)
    }
  })

  it('keeps a look for a resting camera, and renews it when more tiles are known', () => {
    const h = new HiddenTiles()
    const first = pass(h, RENDER, at(0, 2))
    for (let i = 0; i < 10; i++) expect(pass(h, RENDER, at(0, 2))).toBe(first)
    for (let i = 0; i < 10; i++) pass(h, RENDER, at(0, 2), 2)
    expect(h.look).toBe(first + 1)
  })

  it('never uses a look from too far away', () => {
    const h = new HiddenTiles()
    pass(h, RENDER, at(0, 2))
    pass(h, RENDER, at(3, 2))
    // A camera that stops after a jump gets its own at once.
    const before = h.look
    pass(h, RENDER, at(3, 2))
    expect(h.look).not.toBe(before)
    expect(h.look).not.toBe(0)
    let looks = 0
    for (let i = 0, last = h.look; i < 80; i++) {
      const look = pass(h, RENDER, at(3 + i * 2, 2))
      hidden(h)
      if (look !== 0 && look !== last) {
        looks++
        last = look
      }
    }
    expect(looks).toBeGreaterThan(3)
    expect(looks).toBeLessThan(20)
  })

  it('looks from a flight’s destination, but not from where a moving camera may be next', () => {
    const h = new HiddenTiles()
    for (let i = 0; i < 6; i++) expect(pass(h, FLIGHT, at(i * 50, 2))).toBe(0)
    for (let i = 0; i < 3; i++) pass(h, FLIGHT, at(900, 2))
    expect(h.look).not.toBe(0)
  })

  it('forgets all of it', () => {
    const h = new HiddenTiles()
    pass(h, RENDER, at(0, 2))
    h.clear()
    expect(h.look).toBe(0)
    expect(hidden(h)).toBe(0)
  })
})
