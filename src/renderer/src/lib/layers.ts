// Everything the Layers panel switches, defined once: the panel, the command palette, the
// shortcuts and the shortcuts overlay are all made from these two lists. Pure.
import type { LightingMode, OverlayId, Settings } from '@shared/types'

/** Something that shows or doesn't, whatever else does. */
export interface Layer {
  /** The command that toggles it. */
  command: string
  section: 'map' | 'sky'
  label: string
  title?: string
  keys?: string
  keywords: string
  on: (s: Settings) => boolean
  /** Also switches on what the layer can't show without. */
  set: (d: Settings, on: boolean) => void
}

/** A choice within an overlay. */
export interface OverlayOption {
  command: string
  label: string
  title: string
  on: (s: Settings) => boolean
  set: (d: Settings) => void
}

/** Something that colors the ground; one shows at a time. */
export interface Overlay {
  id: Exclude<OverlayId, 'none'>
  command: string
  label: string
  title: string
  keys?: string
  keywords: string
  options?: readonly OverlayOption[]
  opacity?: { get: (s: Settings) => number; set: (d: Settings, opacity: number) => void }
}

export function setOverlay(d: Settings, overlay: OverlayId): void {
  d.overlay = overlay
  if (overlay === 'slopes') d.lighting = 'sun'
}

export function toggleOverlay(d: Settings, overlay: OverlayId): void {
  setOverlay(d, d.overlay === overlay ? 'none' : overlay)
}

export function setLighting(d: Settings, lighting: LightingMode): void {
  d.lighting = lighting
  if (lighting === 'flat' && d.overlay === 'slopes') d.overlay = 'none'
}

const weatherOpacity: Overlay['opacity'] = {
  get: (s) => s.weatherLayer.opacity,
  set: (d, opacity) => void (d.weatherLayer.opacity = opacity)
}

export const OVERLAY_LIST: readonly Overlay[] = [
  {
    id: 'clouds',
    command: 'toggle-clouds',
    label: 'Clouds',
    title: 'Forecast clouds at the time of the slider, from Open-Meteo’s public files',
    keywords: 'weather forecast cloud cover open-meteo',
    opacity: weatherOpacity
  },
  {
    id: 'rain',
    command: 'toggle-rain',
    label: 'Rain, snow',
    title: 'Forecast rain and snow at the time of the slider, from Open-Meteo’s public files',
    keywords: 'weather forecast precipitation open-meteo',
    opacity: weatherOpacity
  },
  {
    id: 'light-pollution',
    command: 'toggle-light-pollution',
    label: 'Light pollution',
    title: 'How bright the night sky is. Click the map for a point’s value',
    keys: 'K',
    keywords: 'night sky brightness dark sky astrophotography astro milky way stars',
    options: [
      {
        command: 'light-pollution-atlas',
        label: 'Sky brightness',
        title: 'Brightness overhead on a clear, moonless night (Light Pollution Atlas 2025)',
        on: (s) => s.lightPollution.source === 'atlas-2025',
        set: (d) => void (d.lightPollution.source = 'atlas-2025')
      },
      {
        command: 'light-pollution-black-marble',
        label: 'City lights',
        title: 'Light sent upward, not sky brightness (NASA Black Marble 2016). Clicked points still show sky brightness',
        on: (s) => s.lightPollution.source === 'black-marble',
        set: (d) => void (d.lightPollution.source = 'black-marble')
      }
    ],
    opacity: {
      get: (s) => s.lightPollution.opacity,
      set: (d, opacity) => void (d.lightPollution.opacity = opacity)
    }
  },
  {
    id: 'slopes',
    command: 'toggle-light-preview',
    label: 'Light on slopes',
    title: 'Slopes facing the sun glow and those turned away darken, warmer for a low sun. A preview, not a forecast of colors',
    keywords: 'light preview relight directional warm golden hour shading',
    options: [
      {
        command: 'light-preview-photo',
        label: 'On the photo',
        title: 'On the photorealistic surface, which already has the light it was photographed in',
        on: (s) => s.slopeSurface === 'photo',
        set: (d) => void (d.slopeSurface = 'photo')
      },
      {
        command: 'light-preview-clay',
        label: 'Plain clay',
        title: 'Plain gray surfaces: shows only the shape of the light',
        on: (s) => s.slopeSurface === 'clay',
        set: (d) => void (d.slopeSurface = 'clay')
      }
    ]
  }
]

export const LAYERS: readonly Layer[] = [
  {
    command: 'toggle-place-labels',
    section: 'map',
    label: 'Place names',
    keys: 'M',
    keywords: 'labels map cities towns peaks',
    on: (s) => s.placeLabels,
    set: (d, on) => void (d.placeLabels = on)
  },
  {
    command: 'toggle-location-markers',
    section: 'map',
    label: 'Saved places',
    title: 'Pins for your saved locations and compositions',
    keywords: 'locations compositions markers pins bookmarks',
    on: (s) => s.showLocationMarkers,
    set: (d, on) => void (d.showLocationMarkers = on)
  },
  {
    command: 'toggle-paths',
    section: 'map',
    label: 'Footpaths and tracks',
    title:
      'Orange: footpaths. Pale: forest and farm tracks. Fainter where trees hide them. From OpenStreetMap: they can be some meters off the photo, and not every path is mapped.',
    keywords: 'hiking trails openstreetmap osm',
    on: (s) => s.paths,
    set: (d, on) => void (d.paths = on)
  },
  {
    command: 'toggle-trees',
    section: 'map',
    label: 'Extra trees',
    title:
      'Rough trees where the 3D view is flat. Heights are estimates and single trees can be missing: a clear view here may not be clear on site. From Meta and WRI’s tree heights and, in Tyrol, the state’s laser scan; sends the area around the camera to their servers.',
    keywords: 'forest canopy flat',
    on: (s) => s.trees,
    set: (d, on) => void (d.trees = on)
  },
  {
    command: 'toggle-shadows',
    section: 'sky',
    label: 'Shadows',
    title: 'Of mountains out to about 80 km and, close to the camera, of buildings and trees (their range depends on the quality in Settings)',
    keywords: 'terrain building tree detail',
    on: (s) => s.lighting === 'sun' && s.shadows,
    set: (d, on) => {
      d.shadows = on
      if (on) setLighting(d, 'sun')
    }
  },
  {
    command: 'toggle-night-sky',
    section: 'sky',
    label: 'Stars and Milky Way',
    title: 'Placed for the time of the slider, and visible after sunset',
    keywords: 'night sky simulation core planets astro',
    on: (s) => s.lighting === 'sun' && s.nightSky.enabled,
    set: (d, on) => {
      d.nightSky.enabled = on
      if (on) setLighting(d, 'sun')
    }
  },
  {
    command: 'toggle-sky-labels',
    section: 'sky',
    label: 'Sky names and constellations',
    title: 'Names of stars, planets, the moon and the Milky Way core, and constellation lines',
    keywords: 'night sky labels moon orion scorpius andromeda pleiades',
    on: (s) => s.lighting === 'sun' && s.nightSky.enabled && s.nightSky.labels,
    set: (d, on) => {
      d.nightSky.labels = on
      if (!on) return
      d.nightSky.enabled = true
      setLighting(d, 'sun')
    }
  }
]

/** Keys of single layers and overlays: what the shortcuts overlay lists, and key → command. */
export const LAYER_KEYS: ReadonlyArray<{ keys: string; label: string; command: string }> = [...LAYERS, ...OVERLAY_LIST].flatMap(
  ({ keys, label, command }) => (keys ? [{ keys, label, command }] : [])
)
