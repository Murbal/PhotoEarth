import { useEffect, useRef, useState } from 'react'
import { runCommand, toggleSheet } from '../commands'
import { getEngine } from '../engine/instance'
import { TOUCH_SLOP } from '../engine/TouchGestures'
import { isTouchOnly, shortcutLabel } from '../lib/platform'
import { BOTTOM_SHEETS, useCompactLayout } from '../hooks/useSheets'
import { haversine } from '../lib/profile'
import { useAppStore, type Sheet } from '../store/appStore'
import { Icon, type IconName } from './Icon'

/** Name and shortcut beside a button at once on hover or focus (title tooltips take ~1 s). */
function Tip({ label, keys }: { label: string; keys?: string }) {
  return (
    <span className="tip" aria-hidden="true">
      {label}
      {keys && <span className="kbd">{keys}</span>}
    </span>
  )
}

/** A labelled button in the tool rail. */
function RailItem({
  icon,
  label,
  hint,
  keys,
  active,
  onClick,
  ...rest
}: {
  icon: IconName
  label: string
  hint: string
  keys?: string
  active: boolean
  onClick: () => void
  'aria-haspopup'?: 'menu'
  'aria-expanded'?: boolean
}) {
  return (
    <button
      className={`rail-item ${active ? 'active' : ''}`}
      aria-keyshortcuts={keys}
      aria-pressed={rest['aria-haspopup'] ? undefined : active}
      onClick={onClick}
      {...rest}
    >
      <Icon name={icon} size={20} />
      <span>{label}</span>
      {!rest['aria-expanded'] && <Tip label={hint} keys={keys} />}
    </button>
  )
}

/** An icon-only button with its name in a tip. */
function TipButton({ icon, label, keys, active, onClick }: { icon: IconName; label: string; keys?: string; active?: boolean; onClick: () => void }) {
  return (
    <button className={`icon-btn has-tip ${active ? 'active' : ''}`} aria-label={label} aria-keyshortcuts={keys} aria-pressed={active} onClick={onClick}>
      <Icon name={icon} size={17} />
      <Tip label={label} keys={keys} />
    </button>
  )
}

interface Tool {
  icon: IconName
  title: string
  text: string
  keys: string
  sheet?: Sheet
}

const TOOLS: Tool[] = [
  { sheet: 'horizon', icon: 'panorama', title: 'Horizon', text: 'The skyline, with the sun, moon and Milky Way crossing it', keys: 'H' },
  { sheet: 'alignment', icon: 'alignment', title: 'Shot alignment', text: 'Dates when the sun or moon lines up with your subject', keys: 'X' },
  { sheet: 'viewshed', icon: 'viewshed', title: 'Visible area', text: 'Everywhere a peak, landmark or mountain face can be seen from', keys: shortcutLabel('Shift+V') },
  { sheet: 'profile', icon: 'profile', title: 'Elevation profile', text: 'Heights along a path you draw', keys: 'P' },
  // Pointer lock needs a mouse or trackpad.
  ...(isTouchOnly ? [] : [{ icon: 'plane' as const, title: 'Fly mode', text: 'Move through the scene in first person', keys: 'F' }])
]

function ToolsMenu({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const open = useAppStore((s) => s.sheetStack)
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    const onDown = (e: PointerEvent) => {
      // The Tools button closes the menu itself.
      const el = e.target as Element
      if (!ref.current?.contains(el) && !el.closest?.('[aria-haspopup="menu"]')) onClose()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [onClose])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') onClose()
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...ref.current!.querySelectorAll<HTMLButtonElement>('button')]
      const at = items.indexOf(document.activeElement as HTMLButtonElement)
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div ref={ref} className="panel tools-menu" role="menu" aria-label="Tools" onKeyDown={onKeyDown}>
      {TOOLS.map((t) => (
        <button
          key={t.title}
          role={t.sheet ? 'menuitemcheckbox' : 'menuitem'}
          aria-checked={t.sheet ? open.includes(t.sheet) : undefined}
          className="tools-item"
          onClick={() => {
            onClose()
            if (t.sheet) toggleSheet(t.sheet)
            else runCommand('fly-mode')
          }}
        >
          <Icon name={t.icon} size={20} />
          <span className="tools-text">
            <span className="tools-title">
              {t.title}
              {t.sheet && open.includes(t.sheet) && <span className="tools-on">On</span>}
            </span>
            <span className="tools-hint">{t.text}</span>
          </span>
          <span className="kbd">{t.keys}</span>
        </button>
      ))}
    </div>
  )
}

/** The main tools, each with its name; panels open beside it. */
export function ToolRail() {
  const panels = useAppStore((s) => s.panels)
  const viewfinder = useAppStore((s) => s.viewfinder)
  const toolOpen = useAppStore((s) => s.sheetStack.some((x) => TOOLS.some((t) => t.sheet === x)))
  const set = useAppStore((s) => s.set)
  const [menu, setMenu] = useState(false)
  // Phones: the tools sit in a bar at the bottom; settings and help move up beside the search.
  const compact = useCompactLayout()
  const closeMenu = useRef(() => setMenu(false)).current
  const appButtons = (
    <>
      <TipButton icon="settings" label="Settings" keys={shortcutLabel('Mod+,')} onClick={() => set({ settingsOpen: true })} />
      <TipButton icon="help" label="Controls & shortcuts" keys="?" onClick={() => set({ shortcutsOpen: true })} />
    </>
  )
  return (
    <>
      <div className="panel rail" role="toolbar" aria-label="Tools" aria-orientation={compact ? 'horizontal' : 'vertical'}>
        <RailItem icon="sun" label="Time" hint="Sun, moon and light through the day" keys="T" active={panels.time} onClick={() => toggleSheet('time')} />
        <RailItem icon="viewfinder" label="Viewfinder" hint="See the view through your lens" keys="V" active={viewfinder} onClick={() => toggleSheet('viewfinder')} />
        <RailItem
          icon="tools"
          label="Tools"
          hint="Horizon, alignment, visible area, elevation"
          active={toolOpen || menu}
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
        />
        <RailItem icon="layers" label="Layers" hint="What the map shows" keys="L" active={panels.layers} onClick={() => toggleSheet('layers')} />
        <RailItem icon="bookmark" label="Saved" hint="Your scouting locations" active={panels.bookmarks} onClick={() => toggleSheet('bookmarks')} />
        {!compact && (
          <>
            <div className="divider" />
            <div className="rail-app">{appButtons}</div>
          </>
        )}
      </div>
      {compact && (
        <div className="panel rail-corner" role="toolbar" aria-label="App">
          {appButtons}
        </div>
      )}
      {menu && <ToolsMenu onClose={closeMenu} />}
    </>
  )
}

const TAB_LABELS: Partial<Record<Sheet, string>> = { horizon: 'Horizon', viewshed: 'Visible area', profile: 'Elevation profile', viewfinder: 'Viewfinder' }

/** With several tools open, tabs above the tool panel: one shows at a time. */
export function ToolTabs() {
  const stack = useAppStore((s) => s.sheetStack)
  const set = useAppStore((s) => s.set)
  const open = BOTTOM_SHEETS.filter((s) => stack.includes(s))
  if (open.length < 2) return null
  const front = [...stack].reverse().find((s) => open.includes(s))
  return (
    <div className="panel tool-tabs" role="group" aria-label="Open tools">
      {open.map((s) => (
        <button key={s} className={s === front ? 'active' : ''} aria-pressed={s === front} onClick={() => set({ sheetFront: s })}>
          {TAB_LABELS[s]}
        </button>
      ))}
    </div>
  )
}

function Compass() {
  const heading = useAppStore((s) => s.camera?.heading ?? 0)
  const drag = useRef<{ startX: number; startY: number; angle: number; moved: boolean } | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  const angleOf = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2))
  }

  return (
    <div
      ref={ref}
      className="panel compass has-tip"
      role="button"
      tabIndex={0}
      aria-label={`Heading ${Math.round(((heading % 360) + 360) % 360)}°. Face north`}
      aria-keyshortcuts="N"
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          void getEngine()?.camera.resetNorth()
        }
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { startX: e.clientX, startY: e.clientY, angle: angleOf(e), moved: false }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        if (!d.moved) {
          if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < TOUCH_SLOP) return
          d.moved = true
          d.angle = angleOf(e)
          return
        }
        const a = angleOf(e)
        let delta = a - d.angle
        if (delta > Math.PI) delta -= 2 * Math.PI
        if (delta < -Math.PI) delta += 2 * Math.PI
        if (Math.abs(delta) > 0.002) {
          d.angle = a
          // Turning the dial clockwise turns the north marker clockwise (heading decreases).
          getEngine()?.camera.rotateHeadingBy(delta)
        }
      }}
      onPointerUp={() => {
        if (drag.current && !drag.current.moved) void getEngine()?.camera.resetNorth()
        drag.current = null
      }}
      onPointerCancel={() => {
        drag.current = null
      }}
    >
      <svg viewBox="-30 -30 60 60" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <line
            key={i}
            y1="-26"
            y2={i % 3 === 0 ? -21 : -23.5}
            stroke="currentColor"
            strokeOpacity={i % 3 === 0 ? 0.55 : 0.25}
            strokeWidth="1.5"
            strokeLinecap="round"
            transform={`rotate(${i * 30 - heading})`}
          />
        ))}
        <g transform={`rotate(${-heading})`}>
          <path d="M0 -17 L5 0 H-5 Z" fill="#ff5d5d" />
          <path d="M0 17 L5 0 H-5 Z" fill="currentColor" fillOpacity="0.35" />
        </g>
      </svg>
      <Tip label="Face north · drag to turn" keys="N" />
    </div>
  )
}

function TiltButton() {
  const pitch = useAppStore((s) => s.camera?.pitch ?? -45)
  const angle = Math.max(-90, Math.min(90, pitch))
  return (
    <button
      className="icon-btn has-tip"
      aria-label={`Tilt ${Math.round(angle)}°. Switch between top-down and tilted view`}
      aria-keyshortcuts="U"
      onClick={() => void getEngine()?.camera.toggleTilt()}
    >
      <svg width="22" height="22" viewBox="-12 -12 24 24" aria-hidden="true">
        <path d="M-9 8 H9" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.6" strokeLinecap="round" />
        <g transform={`rotate(${-angle})`}>
          <path d="M0 0 H9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle r="2.6" fill="currentColor" />
        </g>
      </svg>
      <Tip label={`${Math.round(angle) <= -80 ? 'Tilted view' : 'Top-down view'} · tilt ${Math.round(angle)}°`} keys="U" />
    </button>
  )
}

/** Camera controls, bottom right: compass, tilt, eye level, my location and zoom. */
export function NavControls() {
  const eyeLevel = useAppStore((s) => s.eyeLevel)
  // Where Eye level stands (Engine.eyeLevelSpot): the inspect marker, then the search pin.
  const pin = useAppStore((s) => s.inspect ?? s.destination)
  const camera = useAppStore((s) => s.camera)
  const pinElsewhere = !!pin && (!camera || haversine(pin, camera) > 5)
  const locating = useAppStore((s) => s.locating)
  const eyeLabel = eyeLevel && !pinElsewhere ? 'Leave eye level' : pin ? 'Stand at the pin' : isTouchOnly ? 'Stand at the center of the view' : 'Stand at the cursor'
  return (
    <div className="nav" role="toolbar" aria-label="Camera" aria-orientation="vertical">
      <Compass />
      <div className="panel nav-group">
        <TiltButton />
        <TipButton icon="person" label={eyeLabel} keys="G" active={eyeLevel} onClick={() => void getEngine()?.toggleEyeLevel()} />
        <TipButton icon="locate" label={locating ? 'Finding your location…' : 'Go to my location'} active={locating} onClick={() => runCommand('my-location')} />
        <div className="nav-zoom">
          <div className="divider" />
          <TipButton icon="plus" label="Zoom in" keys="+" onClick={() => void getEngine()?.camera.zoomBy(0.5)} />
          <TipButton icon="minus" label="Zoom out" keys="−" onClick={() => void getEngine()?.camera.zoomBy(2)} />
        </div>
      </div>
    </div>
  )
}
