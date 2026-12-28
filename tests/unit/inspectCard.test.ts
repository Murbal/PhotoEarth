import { describe, expect, it } from 'vitest'
import { INSPECT_PIN_GAP, placeInspectCard, type InspectCardBounds } from '@renderer/lib/inspectCard'

const BOUNDS: InspectCardBounds = { left: 92, right: 1208, top: 12, bottom: 760 }
const CARD = { width: 272, height: 200 }

describe('placeInspectCard', () => {
  it('centers the card above the pin when there is room', () => {
    const p = placeInspectCard({ x: 600, y: 400 }, CARD, BOUNDS)
    expect(p.below).toBe(false)
    expect(p.left).toBe(600 - 136)
    expect(p.top).toBe(400 - INSPECT_PIN_GAP - 200)
    expect(p.arrowX).toBe(136)
  })

  it('flips below the pin when near the top edge', () => {
    const p = placeInspectCard({ x: 600, y: 100 }, CARD, BOUNDS)
    expect(p.below).toBe(true)
    expect(p.top).toBe(100 + INSPECT_PIN_GAP)
  })

  it('clamps horizontally inside safe bounds and keeps the arrow aimed at the pin', () => {
    const nearLeft = placeInspectCard({ x: 110, y: 400 }, CARD, BOUNDS)
    expect(nearLeft.left).toBe(BOUNDS.left)
    expect(nearLeft.arrowX).toBe(110 - BOUNDS.left)

    const farLeft = placeInspectCard({ x: 20, y: 400 }, CARD, BOUNDS)
    expect(farLeft.left).toBe(BOUNDS.left)
    expect(farLeft.arrowX).toBe(16)

    const nearRight = placeInspectCard({ x: 1180, y: 400 }, CARD, BOUNDS)
    expect(nearRight.left).toBe(BOUNDS.right - CARD.width)
    expect(nearRight.arrowX).toBe(1180 - nearRight.left)
  })

  it('clamps vertically inside safe bounds on short viewports', () => {
    const shortBounds: InspectCardBounds = { left: 8, right: 382, top: 54, bottom: 300 }
    const p = placeInspectCard({ x: 200, y: 120 }, { width: 272, height: 220 }, shortBounds)
    expect(p.below).toBe(true)
    expect(p.top).toBe(shortBounds.bottom - 220)
    expect(p.top).toBeGreaterThanOrEqual(shortBounds.top)
  })
})
