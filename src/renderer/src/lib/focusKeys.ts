// Which keys the focused control needs for itself, so shortcuts and camera keys leave them alone.

/** Inputs that aren't typed into. */
const NOT_TYPED = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color', 'image'])
const PRESSED_WITH_SPACE = new Set(['button', 'checkbox', 'radio', 'switch', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio'])
/** Controls that move with the arrow keys (`data-arrow-keys`: a chart that does). */
const ARROW_CONTROLS =
  'input[type="range"], input[type="radio"], [role="slider"], [role="menu"], [role="tablist"], [role="listbox"], [role="radiogroup"], [data-arrow-keys]'

/** Text is typed here (or a list is searched by letter), so every key belongs to it. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  if (el.tagName === 'INPUT') return !NOT_TYPED.has((el as HTMLInputElement).type)
  return el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

/** Space presses or ticks the focused control. */
export function usesSpace(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  if (el.tagName === 'INPUT') return (el as HTMLInputElement).type !== 'range'
  if (el.tagName === 'BUTTON' || el.tagName === 'SUMMARY') return true
  return PRESSED_WITH_SPACE.has(el.getAttribute?.('role') ?? '')
}

/** The arrow keys move the focused slider, or through the menu or tabs around the focus. */
export function usesArrows(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.(ARROW_CONTROLS)
}
