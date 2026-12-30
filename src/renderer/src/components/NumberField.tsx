import { useRef, useState } from 'react'

function parseNumber(text: string): number | null {
  const v = Number(text.replace(',', '.'))
  return text.trim() !== '' && Number.isFinite(v) ? v : null
}

/**
 * A numeric input that keeps a local text draft while focused so decimals like "0.5" or
 * multi-digit numbers ("2" on the way to "200") can be typed cleanly without snapping back.
 * Use `commitOn="blur"` when committing triggers expensive work (e.g. multi-year alignment search):
 * Enter or leaving the field commits, held to the range, and Escape restores the value. While
 * typing (`change`), numbers outside the range are skipped instead.
 */
export function NumberField({
  id,
  className = 'input',
  value,
  min,
  max,
  step = 1,
  label,
  width,
  commitOn = 'change',
  onCommit
}: {
  id?: string
  className?: string
  value: number
  min: number
  max: number
  step?: number
  label?: string
  width?: number
  commitOn?: 'change' | 'blur'
  onCommit: (v: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const shown = String(Math.round(value * 10) / 10)
  return (
    <input
      id={id}
      className={className}
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      aria-label={label}
      value={draft ?? shown}
      style={width !== undefined ? { width } : undefined}
      onFocus={(e) => {
        cancelled.current = false
        setDraft(e.target.value)
      }}
      onChange={(e) => {
        setDraft(e.target.value)
        const v = commitOn === 'change' ? parseNumber(e.target.value) : null
        if (v !== null && v >= min && v <= max) onCommit(v)
      }}
      onBlur={() => {
        const v = commitOn === 'blur' && !cancelled.current && draft !== null && draft !== shown ? parseNumber(draft) : null
        if (v !== null) onCommit(Math.min(max, Math.max(min, v)))
        setDraft(null)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        cancelled.current = e.key === 'Escape'
        if (cancelled.current) e.stopPropagation()
        e.currentTarget.blur()
      }}
    />
  )
}
