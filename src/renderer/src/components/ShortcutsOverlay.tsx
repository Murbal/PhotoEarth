import { useRef } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { LAYER_KEYS } from '../lib/layers'
import { isTouchOnly, shortcutLabel } from '../lib/platform'
import { Icon } from './Icon'
import { useAppStore } from '../store/appStore'

const TOUCH: [string, Array<[string, string]>] = [
  'Touch',
  [
    ['Drag', 'Pan (grab the ground)'],
    ['Pinch', 'Zoom around your fingers'],
    ['Twist two fingers', 'Rotate the heading'],
    ['Two fingers up / down', 'Tilt toward the horizon / top-down'],
    ['Tap', 'Inspect point (coordinates, elevation, sky brightness)'],
    ['Double-tap', 'Fly closer to the point'],
    ['Double-tap, then drag', 'Zoom (down: in, up: out)'],
    ['Two-finger tap', 'Zoom out'],
    ['Drag low or in viewfinder', 'Look around in place (pinch leaves eye level)']
  ]
]

const GROUPS: Array<[string, Array<[string, string]>]> = [
  [
    'Mouse',
    [
      ['Left-drag', 'Pan (grab the ground)'],
      ['Right-drag / Ctrl+Left-drag', 'Orbit around the point'],
      ['Middle-drag / Shift+Left-drag', 'Rotate heading around the point'],
      ['Scroll wheel', 'Zoom toward the cursor'],
      ['Double-click', 'Fly closer to the point'],
      ['Click', 'Inspect point (coordinates, elevation, sky brightness)'],
      ['Drag near the ground', 'Look around in place'],
      ['Left-drag in the viewfinder', 'Look around in place']
    ]
  ],
  [
    'Trackpad',
    [
      ['Two-finger scroll', 'Pan (near the ground or in the viewfinder: look around)'],
      ['Pinch', 'Zoom toward the cursor'],
      ['Alt/⌥ + two-finger scroll', 'Orbit around the point'],
      ['Click-drag', 'Same as left-drag']
    ]
  ],
  [
    'Keyboard',
    [
      ['W A S D', 'Move (ground-relative)'],
      ['Q / E', 'Descend / ascend'],
      ['Arrow keys', 'Look around'],
      ['Shift / Alt (hold)', 'Faster / precise'],
      ['F', 'First-person fly mode (Esc exits)'],
      ['G', 'Eye level at the pin or cursor (again to leave)'],
      ['N', 'Face north'],
      ['U', 'Top-down / tilted view'],
      ['R', 'Level the horizon'],
      ...LAYER_KEYS.map(({ keys, label }): [string, string] => [keys, `${label} on / off`])
    ]
  ],
  [
    'Tools & time',
    [
      [shortcutLabel('Mod+K'), 'Search places and actions'],
      [shortcutLabel('Mod+B'), 'Save location'],
      [shortcutLabel('Mod+,'), 'Settings'],
      ['T', 'Time: sun, moon, Milky Way, weather'],
      ['L', 'Layers: what the map shows'],
      ['P', 'Elevation profile'],
      ['H', 'Horizon: skyline with sun and moon paths'],
      [shortcutLabel('Shift+V'), 'Visible area: where a point can be seen from'],
      [shortcutLabel('Shift+H'), 'Home Range: where public transport can take you'],
      ['X', 'Shot alignment: dates the sun or moon lines up'],
      ['V', 'Viewfinder: see the view through your lens'],
      ['C', 'Viewfinder: capture the frame'],
      [shortcutLabel('Shift+C'), 'Viewfinder: compare saved compositions'],
      [', / .', 'Viewfinder: shorter / longer focal length preset'],
      [shortcutLabel('Shift+, / .'), 'Viewfinder: focal length ∓5 %'],
      ['Space', 'Play / pause time (time bar open)'],
      ['[ / ]', 'Time ±15 min'],
      [shortcutLabel('Shift+[ / ]'), 'Date ±1 day'],
      ['Esc', 'Close / finish / clear marker'],
      ['?', 'This overlay']
    ]
  ]
]

/** Touch-only devices get the gestures (and no keys); anything with a touch screen gets them first. */
const SHOWN = isTouchOnly ? [TOUCH] : typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 ? [TOUCH, ...GROUPS] : GROUPS

export function ShortcutsOverlay() {
  const open = useAppStore((s) => s.shortcutsOpen)
  return open ? <ShortcutsDialog /> : null
}

function ShortcutsDialog() {
  const set = useAppStore((s) => s.set)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const close = () => set({ shortcutsOpen: false })
  return (
    <div className="scrim center" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={dialogRef} tabIndex={-1} className="panel dialog" role="dialog" aria-modal="true" aria-label={isTouchOnly ? 'Touch controls' : 'Keyboard shortcuts'} style={{ width: 'min(760px, calc(100% - 32px))' }}>
        <div className="dialog-header">
          <h2>{isTouchOnly ? 'Touch controls' : 'Controls & shortcuts'}</h2>
          <button className="icon-btn" title="Close" aria-label="Close" onClick={close}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="dialog-body">
          <div className="shortcut-grid">
            {SHOWN.map(([title, rows]) => (
              <div key={title} style={{ display: 'contents' }}>
                {SHOWN.length > 1 && <h3>{title}</h3>}
                {rows.map(([keys, label]) => (
                  <div key={keys} className="shortcut-row">
                    <span className="muted">{label}</span>
                    <span className={title === 'Touch' ? 'kbd gesture' : 'kbd'}>{keys}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
