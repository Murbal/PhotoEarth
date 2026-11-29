import { describe, expect, it } from 'vitest'
import { DOUBLE_TAP_MS, ROTATE_THRESHOLD, TouchGestures, type GestureEvent } from '../../src/renderer/src/engine/TouchGestures'

const types = (events: GestureEvent[]) => events.map((e) => e.type)
const of = <T extends GestureEvent['type']>(events: GestureEvent[], type: T) => events.filter((e): e is Extract<GestureEvent, { type: T }> => e.type === type)

/** Moves finger `id` from (x0, y0) to (x1, y1) in `steps` events, `ms` apart. */
function drag(g: TouchGestures, id: number, x0: number, y0: number, x1: number, y1: number, t0: number, steps = 10, ms = 16): GestureEvent[] {
  const out: GestureEvent[] = []
  for (let i = 1; i <= steps; i++) out.push(...g.move(id, x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, t0 + i * ms))
  return out
}

/** Moves two fingers together, each from its start to its end. */
function drag2(g: TouchGestures, a: [number, number, number, number], b: [number, number, number, number], t0: number, steps = 10, ms = 16): GestureEvent[] {
  const out: GestureEvent[] = []
  for (let i = 1; i <= steps; i++) {
    const f = i / steps
    const t = t0 + i * ms
    out.push(...g.move(1, a[0] + (a[2] - a[0]) * f, a[1] + (a[3] - a[1]) * f, t))
    out.push(...g.move(2, b[0] + (b[2] - b[0]) * f, b[1] + (b[3] - b[1]) * f, t))
  }
  return out
}

describe('TouchGestures: one finger', () => {
  it('taps, and double taps', () => {
    const g = new TouchGestures()
    expect(types(g.down(1, 100, 100, 0))).toEqual(['touch'])
    expect(g.up(1, 102, 101, 80)).toEqual([{ type: 'tap', x: 102, y: 101 }])
    expect(types(g.down(2, 110, 104, 200))).toEqual(['touch', 'tapCancel'])
    expect(g.up(2, 110, 104, 260)).toEqual([{ type: 'doubleTap', x: 110, y: 104 }])
    // A third tap starts over.
    g.down(3, 110, 104, 400)
    expect(types(g.up(3, 110, 104, 450))).toEqual(['tap'])
  })

  it('needs the second tap close in time and space', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    g.up(1, 100, 100, 50)
    expect(types(g.down(2, 100, 100, 50 + DOUBLE_TAP_MS + 1))).toEqual(['touch'])
    expect(types(g.up(2, 100, 100, 500))).toEqual(['tap'])
    expect(types(g.down(3, 300, 100, 520))).toEqual(['touch'])
  })

  it('a long press is not a tap', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    expect(g.up(1, 100, 100, 800)).toEqual([])
  })

  it('pans from where the finger went down, without losing the slop', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    expect(g.move(1, 104, 100, 16)).toEqual([])
    const events = drag(g, 1, 104, 100, 200, 100, 16)
    expect(events[0]).toEqual({ type: 'begin', mode: 'pan', x: 100, y: 100 })
    const pans = of(events, 'pan')
    expect(pans[0].x0).toBe(100)
    expect(pans.reduce((sum, p) => sum + p.x - p.x0, 0)).toBeCloseTo(100)
    const end = g.up(1, 200, 100, 200)
    expect(end).toHaveLength(1)
    expect(end[0].type).toBe('end')
    const inertia = end[0].type === 'end' ? end[0].inertia : null
    expect(inertia?.vx).toBeGreaterThan(500)
    expect(inertia?.vy).toBeCloseTo(0)
  })

  it('does not fling after the finger rested', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    drag(g, 1, 100, 100, 200, 100, 0)
    const end = g.up(1, 200, 100, 600)
    expect(end).toEqual([{ type: 'end', mode: 'pan', inertia: null }])
  })

  it('double tap and drag zooms', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    g.up(1, 100, 100, 50)
    g.down(2, 100, 100, 150)
    const events = drag(g, 2, 100, 100, 100, 160, 150)
    expect(events[0]).toEqual({ type: 'begin', mode: 'zoomDrag', x: 100, y: 100 })
    expect(of(events, 'zoomDrag').reduce((sum, e) => sum + e.dy, 0)).toBeCloseTo(60)
    expect(g.up(2, 100, 160, 400)).toEqual([{ type: 'end', mode: 'zoomDrag', inertia: null }])
  })
})

describe('TouchGestures: two fingers', () => {
  it('pinches around the centroid, without rotating below the threshold', () => {
    const g = new TouchGestures()
    g.down(1, 100, 200, 0)
    g.down(2, 200, 200, 5)
    // Spread to twice the distance with a slight twist.
    const events = drag2(g, [100, 200, 50, 195], [200, 200, 250, 205], 5)
    expect(events[0]).toEqual({ type: 'begin', mode: 'pinch', x: 150, y: 200 })
    const pinches = of(events, 'pinch')
    expect(pinches.reduce((p, e) => p * e.scale, 1)).toBeCloseTo(Math.hypot(200, 10) / 100)
    expect(pinches.every((e) => e.rotation === 0)).toBe(true)
  })

  it('rotates once the twist passes the threshold, from the threshold on', () => {
    const g = new TouchGestures()
    g.down(1, 100, 200, 0)
    g.down(2, 200, 200, 5)
    // Twist by 60° around the centroid (150, 200).
    const r = 50
    const out: GestureEvent[] = []
    for (let i = 1; i <= 20; i++) {
      const a = ((Math.PI / 3) * i) / 20
      out.push(...g.move(1, 150 - r * Math.cos(a), 200 - r * Math.sin(a), 5 + i * 16))
      out.push(...g.move(2, 150 + r * Math.cos(a), 200 + r * Math.sin(a), 5 + i * 16))
    }
    const total = of(out, 'pinch').reduce((sum, e) => sum + e.rotation, 0)
    expect(total).toBeCloseTo(Math.PI / 3 - ROTATE_THRESHOLD, 5)
    // Clockwise on screen (y down) is positive.
    expect(total).toBeGreaterThan(0)
  })

  it('tilts with two fingers side by side moving up', () => {
    const g = new TouchGestures()
    g.down(1, 100, 400, 0)
    g.down(2, 220, 400, 5)
    const events = drag2(g, [100, 400, 102, 300], [220, 400, 218, 300], 5)
    expect(events[0]).toEqual({ type: 'begin', mode: 'tilt', x: 160, y: 400 })
    expect(of(events, 'tilt').reduce((sum, e) => sum + e.dy, 0)).toBeCloseTo(-100)
    expect(types(events)).not.toContain('pinch')
  })

  it('pans with two fingers moving sideways', () => {
    const g = new TouchGestures()
    g.down(1, 100, 400, 0)
    g.down(2, 220, 400, 5)
    const events = drag2(g, [100, 400, 180, 400], [220, 400, 300, 400], 5)
    expect(events[0].type).toBe('begin')
    expect(events[0].type === 'begin' && events[0].mode).toBe('pinch')
  })

  it('ignores the twist of fingers pinched close together', () => {
    const g = new TouchGestures()
    g.down(1, 100, 200, 0)
    g.down(2, 200, 200, 5)
    // Pinched until the fingers almost meet, then wobbling across each other.
    const events = [...drag2(g, [100, 200, 140, 200], [200, 200, 160, 200], 5), ...drag2(g, [140, 200, 152, 210], [160, 200, 148, 190], 200)]
    expect(of(events, 'pinch').every((e) => e.rotation === 0)).toBe(true)
  })

  it('two-finger tap', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    g.down(2, 200, 100, 10)
    expect(g.up(1, 100, 100, 90)).toEqual([])
    expect(g.up(2, 200, 100, 100)).toEqual([{ type: 'twoFingerTap', x: 150, y: 100 }])
  })

  it('a finger left after a pinch pans without a jump', () => {
    const g = new TouchGestures()
    g.down(1, 100, 200, 0)
    g.down(2, 200, 200, 5)
    drag2(g, [100, 200, 50, 200], [200, 200, 250, 200], 5)
    expect(types(g.up(2, 250, 200, 200))).toEqual(['end'])
    // Within the slop: nothing yet.
    expect(g.move(1, 54, 200, 216)).toEqual([])
    const events = drag(g, 1, 54, 200, 100, 200, 216)
    expect(events[0]).toEqual({ type: 'begin', mode: 'pan', x: 50, y: 200 })
    expect(types(g.up(1, 100, 200, 600))).toEqual(['end'])
  })

  it('ignores a third finger', () => {
    const g = new TouchGestures()
    g.down(1, 100, 200, 0)
    g.down(2, 200, 200, 5)
    expect(g.down(3, 300, 300, 10)).toEqual([])
    expect(g.owns(3)).toBe(false)
    expect(g.move(3, 320, 320, 20)).toEqual([])
  })

  it('a cancelled touch ends without taps or inertia', () => {
    const g = new TouchGestures()
    g.down(1, 100, 100, 0)
    drag(g, 1, 100, 100, 200, 100, 0)
    expect(g.cancel(1)).toEqual([{ type: 'end', mode: 'pan', inertia: null }])
    expect(g.active).toBe(false)
  })
})
