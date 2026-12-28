import { useState } from 'react'

/**
 * A numeric input that keeps a local text draft while focused so decimals like "0.5" or
 * multi-digit numbers ("2" on the way to "200") can be typed cleanly without snapping back.
 * Use `commitOn="blur"` when committing triggers expensive work (e.g. multi-year alignment search).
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
  const commit = (text: string) => {
    const v = Number(text.replace(',', '.'))
    if (text.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) onCommit(v)
  }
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
      value={draft ?? String(Math.round(value * 10) / 10)}
      style={width !== undefined ? { width } : undefined}
      onFocus={(e) => setDraft(e.target.value)}
      onChange={(e) => {
        setDraft(e.target.value)
        if (commitOn === 'change') commit(e.target.value)
      }}
      onBlur={() => {
        if (draft !== null && commitOn === 'blur') commit(draft)
        setDraft(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          if (draft !== null && commitOn === 'blur') commit(draft)
          setDraft(null)
          ;(e.target as HTMLInputElement).blur()
        } else if (e.key === 'Escape') {
          e.stopPropagation()
          setDraft(null)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}
