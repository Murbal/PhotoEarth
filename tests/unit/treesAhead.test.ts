import { describe, expect, it } from 'vitest'
import { treesAhead, type EyeView } from '@renderer/lib/treesAhead'

const eye: EyeView = { x: 0, y: 0, height: 1.7, heading: 0, pitch: 0, fov: 1 }
const field = { ground: 0, tree: 0 }

describe('treesAhead', () => {
  it('finds a row of trees across the view, but not behind it', () => {
    const row = (_x: number, y: number) => (y > 40 && y < 50 ? { ground: 0, tree: 12 } : field)
    const found = treesAhead(eye, row)!
    expect(found.height).toBe(12)
    expect(found.distance).toBeGreaterThanOrEqual(40)
    expect(found.distance).toBeLessThan(50)
    expect(treesAhead({ ...eye, heading: Math.PI }, row)).toBeNull()
  })

  it('looks past a single tree and trees below the line of sight', () => {
    expect(treesAhead(eye, (x, y) => (Math.abs(x) < 3 && y > 40 && y < 46 ? { ground: 0, tree: 12 } : field))).toBeNull()
    expect(treesAhead(eye, (_x, y) => (y > 40 ? { ground: -30, tree: 12 } : field))).toBeNull()
    expect(treesAhead({ ...eye, pitch: 0.5 }, (_x, y) => (y > 40 ? { ground: 0, tree: 12 } : field))).toBeNull()
  })

  it('leaves out trees hidden by the ground in front of them', () => {
    expect(treesAhead(eye, (_x, y) => (y > 60 ? { ground: 5, tree: 12 } : y > 30 ? { ground: 5, tree: 0 } : field))).toBeNull()
  })

  it('says when the camera stands among trees, and nothing without data', () => {
    expect(treesAhead(eye, () => ({ ground: 0, tree: 18 }))).toEqual({ distance: 0, height: 18 })
    expect(treesAhead(eye, () => null)).toBeNull()
  })
})
