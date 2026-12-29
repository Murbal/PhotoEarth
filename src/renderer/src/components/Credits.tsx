import { createPortal } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { HIKING_TRAILS } from '../lib/hikingTrails'
import { useAppStore } from '../store/appStore'

/** Kept free for the readouts at the left of the status bar, so the credits don't change with the cursor. */
const READOUTS_WIDTH = 560
/** The status bar's padding and gaps. */
const SPACING = 68
/** OpenStreetMap allows its credit to collapse after 5 s. */
const TRAILS_CREDIT_MS = 10_000

/**
 * Cesium's credits in the status bar. Google and Cesium ion ask for theirs to stay visible; where
 * the full line doesn't fit, only the logos do, and "Data sources" opens the whole list.
 */
export function Credits({ creditRef }: { creditRef: (el: HTMLDivElement | null) => void }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    creditRef(container)
    return () => creditRef(null)
  }, [container, creditRef])

  useLayoutEffect(() => {
    const bar = container?.closest('.statusbar')
    if (!container || !bar) return
    const fit = () => {
      container.removeAttribute('data-collapsed')
      const free = bar.clientWidth - READOUTS_WIDTH - SPACING - (button.current?.offsetWidth ?? 0)
      container.toggleAttribute('data-collapsed', container.scrollWidth > free)
    }
    fit()
    const resized = new ResizeObserver(fit)
    resized.observe(bar)
    const changed = new MutationObserver(fit)
    changed.observe(container, { childList: true, subtree: true, characterData: true })
    // Logos have no width until loaded; load events don't bubble.
    container.addEventListener('load', fit, true)
    return () => {
      resized.disconnect()
      changed.disconnect()
      container.removeEventListener('load', fit, true)
    }
  }, [container])

  const leave = useCallback(() => setOpen(false), [])
  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  return (
    <>
      <div className="credits" ref={setContainer} />
      <button ref={button} className="data-sources-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Data sources
      </button>
      {open &&
        container &&
        createPortal(
          <DataSources container={container} button={button} onClose={close} onLeave={leave} />,
          // Out of the status bar, which clips what is in it.
          container.closest('.overlay-root') ?? document.body
        )}
    </>
  )
}

function DataSources({
  container,
  button,
  onClose,
  onLeave
}: {
  container: HTMLElement
  button: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onLeave: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const mapList = useRef<HTMLUListElement>(null)
  const otherList = useRef<HTMLUListElement>(null)

  useLayoutEffect(() => {
    // Cesium's own list of the credits it keeps off the screen; ours replaces its dialog.
    const others = document.querySelector('.cesium-credit-lightbox ul')
    const copy = (list: HTMLElement | null, from: Element[]) => {
      list?.replaceChildren(
        ...from.map((el) => {
          const li = document.createElement('li')
          li.append(el.cloneNode(true))
          return li
        })
      )
    }
    const fill = () => {
      copy(
        mapList.current,
        [...container.querySelectorAll('.cesium-credit-logoContainer > *, .cesium-credit-textContainer > *')].filter(
          (el) => !el.classList.contains('cesium-credit-delimiter')
        )
      )
      copy(otherList.current, others ? [...others.children].flatMap((li) => [...li.children]) : [])
    }
    fill()
    ref.current?.focus()
    const observer = new MutationObserver(fill)
    observer.observe(container, { childList: true, subtree: true })
    if (others) observer.observe(others, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [container])

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!ref.current?.contains(target) && !button.current?.contains(target)) onLeave()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [button, onLeave])

  return (
    <div
      ref={ref}
      className="panel data-sources"
      role="dialog"
      aria-label="Data sources"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onClose()
      }}
    >
      <h3>Map</h3>
      <ul ref={mapList} />
      <h3 className="others">Other data</h3>
      <ul ref={otherList} />
    </div>
  )
}

/** The trails' credit, shown for a moment when they appear; after that it is under "Data sources". */
export function TrailsCredit() {
  const enabled = useAppStore((s) => s.settings.hikingTrails.enabled)
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => setExpired(true), TRAILS_CREDIT_MS)
    return () => {
      window.clearTimeout(timer)
      setExpired(false)
    }
  }, [enabled])
  if (!enabled || expired) return null
  return (
    <span className="panel chip trails-credit">
      <span>
        Hiking trails: <span dangerouslySetInnerHTML={{ __html: HIKING_TRAILS.imagery.credit }} />
      </span>
    </span>
  )
}
