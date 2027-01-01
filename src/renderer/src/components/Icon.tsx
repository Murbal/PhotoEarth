import type { CSSProperties, ReactElement } from 'react'

const PATHS: Record<string, ReactElement> = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  /** Sunlight falling on a slope: the Face light tool. */
  faceLight: (
    <>
      <circle cx="6.5" cy="6.5" r="2.5" />
      <path d="M3 20.5h18L15.5 7z" />
      <path d="m9.5 9.5 3 3M6.5 12v3M12 6.5h1.5" />
    </>
  ),
  /** Stacked sheets: the Layers panel. */
  layers: (
    <>
      <path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z" />
      <path d="m3.5 12 8.5 4.5 8.5-4.5" />
      <path d="m3.5 16 8.5 4.5 8.5-4.5" />
    </>
  ),
  /** A chart of a path between two points: the elevation profile tool. */
  profile: (
    <>
      <path d="M3.5 3.5v17h17" />
      <path d="m7.5 15.5 3.5-5 3 3 4.5-7" />
      <circle cx="7.5" cy="15.5" r="1.6" fill="currentColor" />
      <circle cx="18.5" cy="6.5" r="1.6" fill="currentColor" />
    </>
  ),
  /** A winding way between two places: an imported route. */
  route: (
    <>
      <circle cx="6" cy="18.5" r="2" />
      <circle cx="18" cy="5.5" r="2" />
      <path d="M8 18.5h7.5a3.2 3.2 0 0 0 0-6.5h-7a3.2 3.2 0 0 1 0-6.5H16" />
    </>
  ),
  bookmark: <path d="M6 3h12v18l-6-4-6 4z" />,
  labels: (
    <>
      <path d="M3 7h11.5l5.5 5-5.5 5H3z" />
      <path d="M7 12h5" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 1-1 1.7v.5M12 17h.01" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  play: <path d="M7 4v16l13-8z" fill="currentColor" />,
  pause: (
    <>
      <path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  /** A person standing on the ground: eye level. */
  person: (
    <>
      <circle cx="12" cy="4.5" r="2.2" />
      <path d="M12 8v6.5M8 11h8M9.5 20l2.5-5.5 2.5 5.5" />
      <path d="M5 21h14" />
    </>
  ),
  plane: <path d="M2 16.5 22 9l-9 13-2.5-6.5z" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93" />
      <path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13 19.07" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  /** A crosshair around a dot: go to this device's location. */
  locate: (
    <>
      <circle cx="12" cy="12" r="6.5" />
      <circle cx="12" cy="12" r="2" fill="currentColor" />
      <path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22" />
    </>
  ),
  command: <path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  check: <path d="m5 12 5 5 9-10" />,
  warning: (
    <>
      <path d="M12 3 2 21h20z" />
      <path d="M12 10v5M12 18h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7h.01" />
    </>
  ),
  /** Viewfinder corner brackets around a lens: viewfinder mode. */
  viewfinder: (
    <>
      <path d="M3.5 8V5.5a2 2 0 0 1 2-2H8M16 3.5h2.5a2 2 0 0 1 2 2V8M20.5 16v2.5a2 2 0 0 1-2 2H16M8 20.5H5.5a2 2 0 0 1-2-2V16" />
      <circle cx="12" cy="12" r="3.5" />
    </>
  ),
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  undo: <path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />,
  /** A skyline with the sun setting behind it: the horizon panorama. */
  panorama: (
    <>
      <path d="M2.5 19.5h19" />
      <path d="m2.5 16 4.5-5.5 3.5 3.5 4-6 7 8" />
      <circle cx="17.5" cy="5.5" r="2" />
    </>
  ),
  /** An outline with corners: an area drawn on the map. */
  area: (
    <>
      <path d="M5 9 13 4.5 19.5 11 16 19 7 18z" />
      <circle cx="5" cy="9" r="1.6" fill="currentColor" />
      <circle cx="13" cy="4.5" r="1.6" fill="currentColor" />
      <circle cx="19.5" cy="11" r="1.6" fill="currentColor" />
      <circle cx="16" cy="19" r="1.6" fill="currentColor" />
      <circle cx="7" cy="18" r="1.6" fill="currentColor" />
    </>
  ),
  /** A house: Home Range. */
  home: (
    <>
      <path d="M3.5 11.5 12 4l8.5 7.5" />
      <path d="M6 9.8V19.5h12V9.8M10 19.5v-5.5h4v5.5" />
    </>
  ),
  /** Sightlines fanning out from a target beacon: viewshed analysis overlay. */
  viewshed: (
    <>
      <path d="M2.5 12s3.8-6.5 9.5-6.5S21.5 12 21.5 12s-3.8 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
      <path d="M12 2.5v2M4.5 5.5l1.5 1.5M19.5 5.5 18 7" />
    </>
  ),
  /** An attitude indicator with a level horizon: level the horizon (remove roll). */
  horizon: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5v3" />
    </>
  ),
  /** A crescent moon and a star: the light pollution (night sky brightness) overlay. */
  night: (
    <>
      <path d="M19.5 14.8A7.5 7.5 0 0 1 9.2 4.5a7.5 7.5 0 1 0 10.3 10.3z" />
      <path d="M17 3.5v4M15 5.5h4" />
    </>
  ),
  now: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="2" fill="currentColor" />
    </>
  ),
  /** Two pins connected by a sightline to a target: Camera → Subject shot alignment. */
  alignment: (
    <>
      <circle cx="5.5" cy="18.5" r="2.2" fill="currentColor" />
      <path d="M7.3 16.7 15.8 8.2" strokeDasharray="2 2" />
      <circle cx="18" cy="6" r="3" />
      <path d="M18 1.5v1.3M18 9.2v1.3M13.5 6h1.3M21.2 6h1.3" />
    </>
  ),
  /** Sliders: more options. */
  options: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  /** Two rulers and a pencil's worth of tools: the Tools menu. */
  tools: (
    <>
      <path d="m14.5 6.5 3-3 3 3-3 3M14.5 6.5l3 3M14.5 6.5 4 17v3h3L17.5 9.5" />
      <path d="M4 5.5h5M6.5 3v5M15.5 18.5h5" />
    </>
  ),
  /** Swap two items vertically. */
  swap: (
    <>
      <path d="M7 16V4M7 4 4 7M7 4l3 3" />
      <path d="M17 8v12M17 20l-3-3M17 20l3-3" />
    </>
  ),
  /** Camera shutter: capture viewfinder composition. */
  camera: (
    <>
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H8l1.4-2h5.2L16 5h1.5A2.5 2.5 0 0 1 20 7.5v10A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z" />
      <circle cx="12" cy="12.5" r="3.5" />
    </>
  ),
  /** Side-by-side frames: compare compositions. */
  compare: (
    <>
      <rect x="3" y="4.5" width="7.5" height="15" rx="1.5" />
      <rect x="13.5" y="4.5" width="7.5" height="15" rx="1.5" />
    </>
  ),
  /** Split curtain: A/B composition slider. */
  split: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M12 3v18M9 12H6.5M17.5 12H15" />
    </>
  ),
  /** 2×2 grid: gallery view. */
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  /** Export / save file to disk. */
  download: (
    <>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  /** Import file from disk. */
  upload: (
    <>
      <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4.5 19.5h15" />
    </>
  )
}

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 18, style }: { name: IconName; size?: number; style?: CSSProperties }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={style}
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}
