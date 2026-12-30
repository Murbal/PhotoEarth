// Text drawn as one image per name, for billboards. Cesium's own labels shrink letters drawn once
// at 48 px to the size asked for, which leaves small text with ragged edges.

/**
 * Image pixels per screen pixel. Names stand between screen pixels, and averaging two by two image
 * pixels into each keeps their edges clean wherever they are.
 */
const OVERSAMPLE = 2
/** Bounds the image memory on very dense screens, where more can't be seen. */
const MAX_SCALE = 4
/** Room around the text for its outline, CSS pixels. */
export const TEXT_PAD = 3
const OUTLINE = 3
const OUTLINE_COLOR = 'rgba(0, 0, 0, 0.8)'

export const textImageScale = (pixelRatio: number): number => Math.min(MAX_SCALE, OVERSAMPLE * pixelRatio)

/** CSS pixels a text of this size takes up in height, with its outline. */
export const textImageHeight = (size: number): number => Math.ceil(size * 1.3) + 2 * TEXT_PAD

export interface TextImage {
  text: string
  font: string
  size: number
  fill: string
  /** CSS pixels; the image has `scale` times as many. */
  width: number
  height: number
}

export function drawTextImage({ text, font, size, fill, width, height }: TextImage, scale: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.scale(canvas.width / width, canvas.height / height)
  ctx.font = font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.lineJoin = 'round'
  ctx.lineWidth = OUTLINE
  const y = height - TEXT_PAD - size * 0.25
  ctx.strokeStyle = OUTLINE_COLOR
  ctx.strokeText(text, width / 2, y)
  ctx.fillStyle = fill
  ctx.fillText(text, width / 2, y)
  return canvas
}
