export interface InspectCardBounds {
  top: number
  right: number
  bottom: number
  left: number
}

export interface InspectCardPlacement {
  left: number
  top: number
  below: boolean
  /** Horizontal offset (px) of the pointer caret from the card's left edge. */
  arrowX: number
}

/** Gap between the pin center and the card edge (room for the pin radius and caret). */
export const INSPECT_PIN_GAP = 14
const ARROW_EDGE_PAD = 16

/**
 * Places the inspect card above (or below when near the top edge) the projected pin while
 * keeping it inside the safe viewport bounds.
 */
export function placeInspectCard(
  pin: { x: number; y: number },
  card: { width: number; height: number },
  bounds: InspectCardBounds
): InspectCardPlacement {
  const maxLeft = Math.max(bounds.left, bounds.right - card.width)
  const left = Math.min(maxLeft, Math.max(bounds.left, pin.x - card.width / 2))

  const aboveTop = pin.y - INSPECT_PIN_GAP - card.height
  const belowTop = pin.y + INSPECT_PIN_GAP
  const fitsAbove = aboveTop >= bounds.top
  const fitsBelow = belowTop + card.height <= bounds.bottom
  // Flip below the pin when above clips the top edge and below has room (or more room than above).
  const below = !fitsAbove && (fitsBelow || bounds.bottom - pin.y > pin.y - bounds.top)

  const rawTop = below ? belowTop : aboveTop
  const maxTop = Math.max(bounds.top, bounds.bottom - card.height)
  const top = Math.min(maxTop, Math.max(bounds.top, rawTop))

  const arrowMin = Math.min(ARROW_EDGE_PAD, card.width / 2)
  const arrowMax = Math.max(arrowMin, card.width - ARROW_EDGE_PAD)
  const arrowX = Math.min(arrowMax, Math.max(arrowMin, pin.x - left))

  return { left, top, below, arrowX }
}
