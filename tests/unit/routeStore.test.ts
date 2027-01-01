import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouteStore } from '../../src/host/routes'
import { nodeFs } from '../../src/main/nodeFs'
import { MAX_ROUTE_POINTS, nextRouteColor, ROUTE_COLORS, sanitizeRoute } from '../../src/shared/routes'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'photoearth-routes-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const lines = [{ points: [7.7, 46.5, 7.71, 46.51], elevations: [1500, 1520.5] }]
const create = (store: RouteStore, name = 'Lake') => {
  const res = store.create({ name, lines, color: 2, id: 'chosen-by-renderer' })
  if (!res.ok) throw new Error(res.error)
  return res.route
}

describe('RouteStore', () => {
  it('keeps routes across a restart, with changes and without those removed', () => {
    const store = new RouteStore(nodeFs, dir)
    const a = create(store)
    const b = create(store, 'Ridge')
    expect(a).toMatchObject({ name: 'Lake', lines, color: 2, visible: true })
    expect(a.id).not.toBe('chosen-by-renderer')
    expect(store.update(b.id, { name: ' High ridge ', visible: false, lines: [] })).toMatchObject({ name: 'High ridge', visible: false, lines })
    expect(store.remove(a.id)).toBe(true)
    expect(store.remove(a.id)).toBe(false)
    expect(store.update(a.id, { name: 'x' })).toBeNull()
    expect(new RouteStore(nodeFs, dir).list()).toEqual([{ ...b, name: 'High ridge', visible: false }])
    expect(readdirSync(dir)).toEqual([`${b.id}.json`])
  })

  it('reads the other routes when a file is damaged, and leaves that file alone', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const a = create(new RouteStore(nodeFs, dir))
    const damaged = '00000000-0000-4000-8000-000000000000.json'
    writeFileSync(join(dir, damaged), '{')
    writeFileSync(join(dir, 'notes.json'), '{}')
    expect(new RouteStore(nodeFs, dir).list()).toEqual([a])
    expect(error).toHaveBeenCalledTimes(1)
    expect(readdirSync(dir)).toContain(damaged)
  })

  it('refuses routes without usable points', () => {
    const store = new RouteStore(nodeFs, dir)
    for (const bad of [null, {}, { lines: [] }, { lines: [{ points: [1, 2] }] }, { lines: [{ points: [200, 1, 2, 3] }] }, { lines: [{ points: [1, 2, 3, 'x'] }] }]) {
      expect(store.create(bad).ok).toBe(false)
    }
    expect(store.create({ lines: [{ points: new Array(2 * MAX_ROUTE_POINTS + 2).fill(1) }] }).ok).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('drops elevations that don’t match the points, and unknown colors', () => {
    const route = sanitizeRoute({ id: 'a', lines: [{ points: [1, 2, 3, 4], elevations: [1] }], color: 99 })
    expect(route).toMatchObject({ name: 'Route', lines: [{ points: [1, 2, 3, 4], elevations: null }], color: 0 })
  })
})

describe('nextRouteColor', () => {
  it('takes the color used least', () => {
    expect(nextRouteColor([])).toBe(0)
    expect(nextRouteColor([{ color: 0 }, { color: 1 }])).toBe(2)
    expect(nextRouteColor([...ROUTE_COLORS.keys(), 0, 1].map((color) => ({ color })))).toBe(2)
  })
})
