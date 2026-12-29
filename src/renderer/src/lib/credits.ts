// Map data credits drawn into captured compositions: an image leaves the status bar, where the
// app shows them, behind.

/** One line's worth of credits: Google by its product name (the logo can't be drawn), no repeats. */
export function creditList(raw: readonly string[]): string[] {
  const out: string[] = []
  for (const text of raw) {
    const clean = text.replace(/\s+/g, ' ').trim()
    const name = clean === 'Google' ? 'Google Maps' : clean
    if (name && !out.includes(name)) out.push(name)
  }
  // Google asks for its name first, next to the data providers.
  return out.sort((a, b) => Number(b === 'Google Maps') - Number(a === 'Google Maps'))
}

/** The credits Cesium keeps off the screen, in the list of its own (unused) dialog. */
export function offScreenCredits(): Element[] {
  return [...document.querySelectorAll('.cesium-credit-lightbox > ul > li > *')]
}

/** All credits of the current view, on screen (in Cesium's credit container) or not: logos by their name, and texts. */
export function readCredits(container: Element): string[] {
  const raw: string[] = []
  for (const el of [...container.querySelectorAll('.cesium-credit-logoContainer > *, .cesium-credit-textContainer > *'), ...offScreenCredits()]) {
    // Cesium ion's note about its plans sits among the credits, but credits nothing.
    if (el.classList.contains('cesium-credit-delimiter') || el.querySelector('a[href*="cesium.com/pricing"]')) continue
    for (const img of el.querySelectorAll('img')) raw.push(img.alt || img.title)
    raw.push(el.textContent ?? '')
  }
  return creditList(raw)
}

/** Breaks credits into lines no wider than `max`, between credits where possible, else between words. */
export function wrapCredits(credits: readonly string[], max: number, measure: (text: string) => number): string[] {
  const lines: string[] = []
  let line = ''
  const add = (text: string, separator: string): void => {
    const joined = line ? line + separator + text : text
    if (line && measure(joined) > max) {
      lines.push(line)
      line = text
    } else line = joined
  }
  for (const credit of credits) {
    if (measure(credit) <= max) add(credit, ' · ')
    else credit.split(' ').forEach((word, i) => add(word, i === 0 ? ' · ' : ' '))
  }
  if (line) lines.push(line)
  return lines
}

/** Draws the credits in the bottom right corner. `scale`: image pixels per CSS pixel. */
export function drawCredits(ctx: CanvasRenderingContext2D, credits: readonly string[], width: number, height: number, scale: number): void {
  if (credits.length === 0) return
  const size = Math.round(11 * scale)
  const pad = Math.round(8 * scale)
  ctx.save()
  ctx.font = `500 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(2, 2.5 * scale)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)'
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'
  const lines = wrapCredits(credits, width - 2 * pad, (t) => ctx.measureText(t).width)
  lines.forEach((line, i) => {
    const y = height - pad - (lines.length - 1 - i) * Math.round(size * 1.35)
    ctx.strokeText(line, width - pad, y)
    ctx.fillText(line, width - pad, y)
  })
  ctx.restore()
}
