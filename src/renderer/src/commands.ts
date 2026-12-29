import type { QualityPreset } from '@shared/types'
import type { IconName } from './components/Icon'
import { getEngine } from './engine/instance'
import { saveCurrentView } from './lib/locations'
import { GUIDES, nudgeFocal, stepFocal } from './lib/lens'
import { captureViewfinderShot } from './lib/shots'
import { copyCurrentViewLink } from './lib/viewLinks'
import { astroNight, LOW_MOON_ILLUMINATION } from './lib/milkyWay'
import { SKY_TARGETS, skyTargetReadings } from './lib/nightSky'
import { shortcutLabel } from './lib/platform'
import { addDays } from './lib/time'
import { bringSheetForward, isSheetOpen } from './hooks/useSheets'
import { appState, type Sheet } from './store/appStore'

export type CommandGroup = 'View' | 'Navigation' | 'Time & light' | 'Layers' | 'Tools' | 'App'

export interface Command {
  id: string
  title: string
  group: CommandGroup
  /** Display form of the shortcut, if any. */
  keys?: string
  keywords?: string
  /** Offered before anything is typed in the palette, with this icon. */
  suggest?: IconName
  run: () => void
}

const engine = () => getEngine()

function toggleSetting(fn: (d: ReturnType<typeof appState>['settings']) => void): () => void {
  return () => appState().patchSettings(fn)
}

function setQuality(preset: QualityPreset): () => void {
  return () =>
    appState().patchSettings((d) => {
      d.quality.preset = preset
    })
}

/** Changes the viewfinder's lens and makes sure the viewfinder is showing it. */
function viewfinder(fn: (d: ReturnType<typeof appState>['settings']['viewfinder']) => void): () => void {
  return () => {
    appState().patchSettings((d) => fn(d.viewfinder))
    appState().set({ viewfinder: true })
  }
}

function zoom(steps: number): () => void {
  return () => void engine()?.camera.zoomBy(steps > 0 ? 0.5 : 2)
}

/** Closes a single open panel (used by Escape and sheet toggles). */
export function closeSheet(sheet: Sheet): void {
  const s = appState()
  switch (sheet) {
    case 'time':
    case 'layers':
      return s.togglePanel(sheet, false)
    case 'bookmarks':
      s.set({ activeLocation: null })
      return s.togglePanel('bookmarks', false)
    case 'viewfinder':
      return s.set({ viewfinder: false })
    case 'alignment':
      return engine()?.alignment.close()
    case 'horizon':
      return engine()?.horizon.close()
    case 'viewshed':
      return engine()?.viewshed.clear()
    case 'faceLight':
      return engine()?.faceLight.close()
    case 'homeRange':
      return engine()?.homeRange.close()
    case 'profile':
      return engine()?.profile.clear()
  }
}

/** Opens a panel, brings it forward when another one covers it, or closes it. */
export function toggleSheet(sheet: Sheet): void {
  if (bringSheetForward(sheet)) return
  const s = appState()
  if (isSheetOpen(s, sheet)) return closeSheet(sheet)
  switch (sheet) {
    case 'time':
    case 'layers':
    case 'bookmarks':
      return s.togglePanel(sheet, true)
    case 'viewfinder':
      return s.set({ viewfinder: true })
    case 'alignment':
      return engine()?.toggleAlignment()
    case 'horizon':
      return engine()?.toggleHorizon()
    case 'viewshed':
      return engine()?.toggleViewshed()
    case 'faceLight':
      return engine()?.faceLight.start()
    case 'homeRange':
      return void engine()?.homeRange.open()
    case 'profile':
      return engine()?.startProfile()
  }
}

export function getCommands(): Command[] {
  return [
    {
      id: 'toggle-place-labels',
      title: 'Show / hide place names',
      group: 'View',
      keys: 'M',
      keywords: 'labels map names cities towns peaks',
      run: () => {
        const st = appState()
        if (!st.keys.googleApiKey && !st.settings.googleNames) {
          st.showToast('Add a Google Maps Platform API key and enable Google place names in Settings')
        } else if (!st.keys.googleApiKey) {
          st.showToast('Add a Google Maps Platform API key in Settings to show place names')
        } else if (!st.settings.googleNames) {
          st.showToast('Google place names are off in Settings')
        } else {
          st.patchSettings((d) => void (d.placeLabels = !d.placeLabels))
        }
      }
    },
    {
      id: 'copy-view-link',
      title: 'Copy view link (photoearth://)',
      group: 'View',
      keywords: 'share url link camera lens deep copy',
      run: () => void copyCurrentViewLink()
    },
    {
      id: 'toggle-light-pollution',
      title: 'Light pollution overlay on / off (sky brightness)',
      group: 'View',
      keys: 'K',
      keywords: 'night sky dark sky astrophotography astro milky way stars sqm viirs black marble atlas',
      run: toggleSetting((d) => void (d.lightPollution.enabled = !d.lightPollution.enabled))
    },
    {
      id: 'light-pollution-atlas',
      title: 'Light pollution: sky brightness atlas (2025)',
      group: 'View',
      keywords: 'night sky sqm lorenz falchi zenith',
      run: toggleSetting((d) => {
        d.lightPollution.enabled = true
        d.lightPollution.source = 'atlas-2025'
      })
    },
    {
      id: 'light-pollution-black-marble',
      title: 'Light pollution: NASA Black Marble night lights',
      group: 'View',
      keywords: 'night sky viirs city lights emitted',
      run: toggleSetting((d) => {
        d.lightPollution.enabled = true
        d.lightPollution.source = 'black-marble'
      })
    },
    {
      id: 'toggle-hiking-trails',
      title: 'Hiking trails on / off',
      group: 'View',
      keywords: 'hike walking routes paths waymarked trails openstreetmap osm map overlay',
      run: toggleSetting((d) => void (d.hikingTrails.enabled = !d.hikingTrails.enabled))
    },
    {
      id: 'toggle-viewfinder',
      title: 'Viewfinder: see the view through your lens',
      group: 'View',
      keys: 'V',
      keywords: 'camera lens focal length sensor frame crop field of view fov composition',
      suggest: 'viewfinder',
      run: () => toggleSheet('viewfinder')
    },
    {
      id: 'focal-longer',
      title: 'Viewfinder: next longer focal length',
      group: 'View',
      keys: '.',
      keywords: 'zoom lens telephoto',
      run: viewfinder((v) => void (v.focalLength = stepFocal(v.focalLength, 1)))
    },
    {
      id: 'focal-shorter',
      title: 'Viewfinder: next shorter focal length',
      group: 'View',
      keys: ',',
      keywords: 'zoom lens wide angle',
      run: viewfinder((v) => void (v.focalLength = stepFocal(v.focalLength, -1)))
    },
    { id: 'focal-nudge-up', title: 'Viewfinder: focal length +5 %', group: 'View', keys: shortcutLabel('Shift+.'), run: viewfinder((v) => void (v.focalLength = nudgeFocal(v.focalLength, 1))) },
    { id: 'focal-nudge-down', title: 'Viewfinder: focal length −5 %', group: 'View', keys: shortcutLabel('Shift+,'), run: viewfinder((v) => void (v.focalLength = nudgeFocal(v.focalLength, -1))) },
    {
      id: 'viewfinder-orientation',
      title: 'Viewfinder: portrait / landscape',
      group: 'View',
      keywords: 'rotate vertical horizontal orientation',
      run: viewfinder((v) => void (v.portrait = !v.portrait))
    },
    {
      id: 'viewfinder-guide',
      title: 'Viewfinder: next composition guide',
      group: 'View',
      keywords: 'rule of thirds golden ratio phi grid diagonals center',
      run: viewfinder((v) => {
        const i = GUIDES.findIndex((g) => g.id === v.guide)
        v.guide = GUIDES[(i + 1) % GUIDES.length].id
      })
    },
    {
      id: 'capture-viewfinder',
      title: 'Viewfinder: capture composition image & exact view',
      group: 'View',
      keys: 'C',
      keywords: 'screenshot snapshot photo save viewfinder image frame capture composition',
      run: () => void captureViewfinderShot()
    },
    {
      id: 'open-compositions',
      title: 'Viewfinder: compare saved compositions',
      group: 'View',
      keys: shortcutLabel('Shift+C'),
      keywords: 'compare gallery shots split ab side by side reconstruct restore png',
      run: () => appState().set({ compositionsOpen: true })
    },
    { id: 'toggle-shadows', title: 'Toggle shadows', group: 'Time & light', run: toggleSetting((d) => void (d.shadows = !d.shadows)) },
    {
      id: 'toggle-lighting',
      title: 'Switch lighting: simulated sun / flat',
      group: 'Time & light',
      keywords: 'neutral light',
      run: toggleSetting((d) => void (d.lighting = d.lighting === 'sun' ? 'flat' : 'sun'))
    },
    { id: 'toggle-sun-indicator', title: 'Toggle sun direction indicator', group: 'Time & light', run: toggleSetting((d) => void (d.showSunIndicator = !d.showSunIndicator)) },
    { id: 'toggle-moon-indicator', title: 'Toggle moon direction indicator', group: 'Time & light', run: toggleSetting((d) => void (d.showMoonIndicator = !d.showMoonIndicator)) },
    {
      id: 'toggle-milky-way-indicator',
      title: 'Toggle Milky Way / Galactic Core direction indicator',
      group: 'Time & light',
      keywords: 'milky way galactic core sagittarius astro night sky direction arrow',
      run: toggleSetting((d) => void (d.showMilkyWayIndicator = !d.showMilkyWayIndicator))
    },
    {
      id: 'toggle-night-sky',
      title: 'Night sky simulation (Milky Way, stars & planets) on / off',
      group: 'Time & light',
      keywords: 'milky way core orion stars planets constellations astro night sky',
      run: toggleSetting((d) => void (d.nightSky.enabled = !d.nightSky.enabled))
    },
    {
      id: 'toggle-constellations',
      title: 'Constellation lines on / off',
      group: 'Time & light',
      keywords: 'orion scorpius sagittarius cassiopeia ursa major crux constellations night sky',
      run: toggleSetting((d) => void (d.nightSky.constellations = !d.nightSky.constellations))
    },
    {
      id: 'toggle-sky-labels',
      title: 'Night sky labels on / off',
      group: 'Time & light',
      keywords: 'galactic core orion m42 andromeda pleiades sirius planets stars labels night sky',
      run: toggleSetting((d) => void (d.nightSky.labels = !d.nightSky.labels))
    },
    {
      id: 'toggle-moon-label',
      title: 'Moon label (night sky) on / off',
      group: 'Time & light',
      keywords: 'moon lunar label reticle finder night sky',
      run: toggleSetting((d) => void (d.nightSky.moonLabel = !d.nightSky.moonLabel))
    },
    ...(['galactic-core', 'orion', 'm31', 'm45', 'polaris'] as const).map((id): Command => {
      const def = SKY_TARGETS.find((t) => t.id === id)!
      return {
        id: `look-sky-${id}`,
        title: `Look at ${def.name} in the 3D sky`,
        group: 'Time & light',
        keywords: `night sky astro look aim ${def.name.toLowerCase()} milky way stars constellations`,
        run: () => {
          const eng = engine()
          const s = appState()
          if (!eng) return
          const lat = s.target?.latitude ?? s.camera?.latitude ?? 0
          const lon = s.target?.longitude ?? s.camera?.longitude ?? 0
          const reading = skyTargetReadings(eng.sun.utc, lat, lon).find((r) => r.id === id)
          if (!reading) return
          if (reading.altitude < -2) {
            appState().showToast(`${def.name} is below the horizon (${reading.altitude.toFixed(1)}°) — try Next peak in Time › Milky Way`)
          }
          void eng.lookAtSky(reading.azimuth, Math.max(0, reading.altitude))
        }
      }
    }),
    {
      id: 'jump-milky-way-peak',
      title: 'Jump to peak Galactic Core dark window',
      group: 'Time & light',
      keywords: 'milky way galactic core astro dark window night peak',
      run: () => {
        const s = appState()
        const eng = engine()
        if (!eng) return
        const useHorizon = s.horizon.open && s.horizon.horizon && s.horizon.observer
        const lat = useHorizon ? s.horizon.observer!.latitude : (s.target?.latitude ?? 0)
        const lon = useHorizon ? s.horizon.observer!.longitude : (s.target?.longitude ?? 0)
        const nightDate = s.sim.minutes < 360 ? addDays(s.sim.date, -1) : s.sim.date
        const night = astroNight(nightDate, s.sim.timeZone, lat, lon, {
          minCoreAltitude: s.settings.astro.minCoreAltitude,
          maxMoonIllumination: s.settings.astro.allowLowMoon ? LOW_MOON_ILLUMINATION : 0,
          horizon: useHorizon ? s.horizon.horizon : null
        })
        const targetUtc = night.peakCore?.utc ?? night.moonlessDark[0]?.start ?? night.astroDark[0]?.start ?? null
        if (targetUtc !== null) {
          eng.sun.setInstant(targetUtc)
          s.togglePanel('time', true)
          s.set({ timeTab: 'night' })
        } else {
          appState().showToast('No astronomical dark window on this night')
        }
      }
    },
    {
      id: 'toggle-detail-shadows',
      title: 'Toggle building & tree shadows',
      group: 'Time & light',
      keywords: 'detail shadow map near',
      run: toggleSetting((d) => void (d.detailShadows = !d.detailShadows))
    },
    {
      id: 'toggle-forecast',
      title: 'Weather forecast on / off (clouds, fog, wind)',
      group: 'Time & light',
      keywords: 'weather clouds cloud cover fog mist wind gusts visibility rain precipitation open-meteo sunrise sunset rating twilight',
      run: toggleSetting((d) => void (d.forecast = !d.forecast))
    },
    {
      id: 'toggle-time-panel',
      title: 'Time: sun, moon and light through the day',
      suggest: 'sun',
      group: 'Time & light',
      keys: 'T',
      keywords: 'moon phase moonrise moonset milky way galactic core astro dark window',
      run: () => toggleSheet('time')
    },
    { id: 'play-pause', title: 'Play / pause sun animation', group: 'Time & light', keys: 'Space', run: () => engine()?.sun.togglePlay() },
    { id: 'time-now', title: 'Set time to now', group: 'Time & light', run: () => engine()?.sun.setNow() },
    { id: 'time-back', title: 'Time −15 min', group: 'Time & light', keys: '[', run: () => engine()?.sun.nudgeMinutes(-15) },
    { id: 'time-forward', title: 'Time +15 min', group: 'Time & light', keys: ']', run: () => engine()?.sun.nudgeMinutes(15) },
    { id: 'day-back', title: 'Date −1 day', group: 'Time & light', keys: shortcutLabel('Shift+['), run: () => engine()?.sun.nudgeDays(-1) },
    { id: 'day-forward', title: 'Date +1 day', group: 'Time & light', keys: shortcutLabel('Shift+]'), run: () => engine()?.sun.nudgeDays(1) },
    { id: 'reset-north', title: 'Reset heading to north', group: 'Navigation', keys: 'N', run: () => void engine()?.camera.resetNorth() },
    {
      id: 'reset-tilt',
      title: 'Switch between top-down and tilted view',
      group: 'Navigation',
      keys: 'U',
      keywords: 'tilt pitch top down nadir oblique',
      run: () => void engine()?.camera.toggleTilt()
    },
    { id: 'level-horizon', title: 'Level horizon', group: 'Navigation', keys: 'R', run: () => void engine()?.camera.levelHorizon() },
    {
      id: 'my-location',
      title: 'Go to my location',
      suggest: 'locate',
      group: 'Navigation',
      keywords: 'current device gps center here locate',
      run: () => void engine()?.goToDeviceLocation()
    },
    {
      id: 'eye-level',
      title: 'Eye level on / off (1.7 m, at the pin or cursor)',
      group: 'Navigation',
      keys: 'G',
      keywords: 'ground standing walk marker',
      run: () => void engine()?.toggleEyeLevel()
    },
    { id: 'fly-mode', title: 'Toggle first-person fly mode', group: 'Navigation', keys: 'F', run: () => engine()?.camera.toggleFlyMode() },
    { id: 'zoom-in', title: 'Zoom in', group: 'Navigation', keys: '+', run: zoom(1) },
    { id: 'zoom-out', title: 'Zoom out', group: 'Navigation', keys: '−', run: zoom(-1) },
    {
      id: 'save-bookmark',
      title: 'Save this view as a location',
      suggest: 'plus',
      group: 'Tools',
      keys: shortcutLabel('Mod+B'),
      keywords: 'bookmark scouting spot place notes photos',
      run: () => void saveCurrentView()
    },
    {
      id: 'toggle-bookmarks',
      title: 'Saved locations',
      group: 'Tools',
      keywords: 'bookmarks scouting spots list tags visited',
      run: () => toggleSheet('bookmarks')
    },
    {
      id: 'toggle-bookmark-include-time',
      title: 'Save locations with the simulated date & time on / off',
      group: 'Tools',
      keywords: 'bookmarks scouting include time instant',
      run: toggleSetting((d) => void (d.bookmarkIncludeTime = !d.bookmarkIncludeTime))
    },
    {
      id: 'toggle-location-markers',
      title: 'Show / hide saved locations and compositions on the map',
      group: 'View',
      keywords: 'bookmarks pins markers scouting spots shots',
      run: toggleSetting((d) => void (d.showLocationMarkers = !d.showLocationMarkers))
    },
    { id: 'profile-start', title: 'Elevation profile: draw a path', group: 'Tools', keys: 'P', keywords: 'path chart distance', suggest: 'profile', run: () => toggleSheet('profile') },
    { id: 'profile-clear', title: 'Clear elevation profile', group: 'Tools', run: () => engine()?.profile.clear() },
    {
      id: 'horizon-panorama',
      title: 'Horizon: skyline with sun, moon and Milky Way paths',
      suggest: 'panorama',
      group: 'Tools',
      keys: 'H',
      keywords: 'panorama skyline peakfinder photopills sunrise sunset moonrise moonset milky way galactic core arch astro peaks mountains notch ridge',
      run: () => toggleSheet('horizon')
    },
    {
      id: 'toggle-horizon-moon',
      title: 'Horizon: moon path on / off',
      group: 'Tools',
      keywords: 'skyline moonrise moonset',
      run: toggleSetting((d) => void (d.horizon.moon = !d.horizon.moon))
    },
    {
      id: 'toggle-horizon-milky-way',
      title: 'Horizon: Milky Way & Galactic Core on / off',
      group: 'Tools',
      keywords: 'skyline milky way galactic core arch astro',
      run: toggleSetting((d) => void (d.horizon.milkyWay = !d.horizon.milkyWay))
    },
    {
      id: 'toggle-horizon-peaks',
      title: 'Horizon: peak names on / off',
      group: 'Tools',
      keywords: 'skyline mountains summits labels',
      run: toggleSetting((d) => void (d.horizon.peakNames = !d.horizon.peakNames))
    },
    {
      id: 'home-range-toggle',
      title: 'Home Range: where public transport can take you',
      suggest: 'home',
      group: 'Tools',
      keys: shortcutLabel('Shift+H'),
      keywords: 'transit train bus tram reach isochrone travel time commute gtfs timetable day trip',
      run: () => toggleSheet('homeRange')
    },
    {
      id: 'home-range-set-home',
      title: 'Home Range: pick home on map',
      group: 'Tools',
      keywords: 'transit public transport address start move',
      run: () => void engine()?.pickHome()
    },
    {
      id: 'viewshed-toggle',
      title: 'Visible area: where a place can be seen from',
      suggest: 'viewshed',
      group: 'Tools',
      keys: shortcutLabel('Shift+V'),
      keywords: 'viewshed visibility line of sight los vantage point peak landmark sightline coverage',
      run: () => toggleSheet('viewshed')
    },
    {
      id: 'viewshed-pick',
      title: 'Visible area: pick target on map',
      group: 'Tools',
      keywords: 'viewshed visibility line of sight los target move',
      run: () => engine()?.pickViewshedTarget('point')
    },
    {
      id: 'viewshed-pick-area',
      title: 'Visible area: draw target area on map',
      group: 'Tools',
      keywords: 'viewshed visibility line of sight los target mountain face wall slope polygon outline',
      run: () => engine()?.pickViewshedTarget('area')
    },
    {
      id: 'viewshed-clear',
      title: 'Visible area: clear',
      group: 'Tools',
      keywords: 'viewshed visibility line of sight hide off',
      run: () => engine()?.viewshed.clear()
    },
    {
      id: 'viewshed-rings',
      title: 'Visible area: distance rings on / off',
      group: 'Tools',
      keywords: 'viewshed range circles focal length',
      run: toggleSetting((d) => void (d.viewshed.showRings = !d.viewshed.showRings))
    },
    {
      id: 'viewshed-color-mode',
      title: 'Visible area: color by distance on / off',
      group: 'Tools',
      keywords: 'viewshed palette gradient green',
      run: toggleSetting((d) => void (d.viewshed.colorMode = d.viewshed.colorMode === 'distance' ? 'solid' : 'distance'))
    },
    {
      id: 'face-light',
      title: 'Face light: when the sun hits a mountain face or wall',
      suggest: 'faceLight',
      group: 'Tools',
      keywords: 'sun direct raking side grazing low light cliff wall facade slope aspect year season heatmap texture',
      run: () => toggleSheet('faceLight')
    },
    {
      id: 'face-light-draw',
      title: 'Face light: draw a face on map',
      group: 'Tools',
      keywords: 'sun raking outline cliff wall facade',
      run: () => engine()?.drawFace()
    },
    {
      id: 'toggle-light-preview',
      title: 'Light on slopes on / off',
      group: 'Layers',
      keywords: 'light preview relight directional warm golden hour shading slopes',
      run: toggleSetting((d) => {
        d.lightPreview = d.lightPreview === 'off' ? 'photo' : 'off'
        if (d.lightPreview !== 'off') d.lighting = 'sun'
      })
    },
    {
      id: 'light-preview-clay',
      title: 'Light on slopes: plain clay on / off',
      group: 'Layers',
      keywords: 'light preview grey gray form shape shading',
      run: toggleSetting((d) => {
        d.lightPreview = d.lightPreview === 'clay' ? 'photo' : 'clay'
        d.lighting = 'sun'
      })
    },
    {
      id: 'toggle-fog',
      title: 'Fog and low cloud on / off',
      group: 'Layers',
      keywords: 'air sea of fog clouds inversion mist atmosphere mood valley weather forecast stratus',
      run: () => void engine()?.setFog(!appState().settings.air.fog)
    },
    {
      id: 'air-source',
      title: 'Fog, low cloud and haze: from the forecast / by hand',
      group: 'Layers',
      keywords: 'air weather open-meteo manual clouds mist',
      run: () => void engine()?.setAirSource(appState().settings.air.source === 'forecast' ? 'manual' : 'forecast')
    },
    {
      id: 'toggle-haze',
      title: 'Haze on / off',
      group: 'Layers',
      keywords: 'air fog mist atmosphere depth layers ridges aerial perspective visibility mood',
      run: toggleSetting((d) => void (d.air.haze = !d.air.haze))
    },
    {
      id: 'alignment-stand',
      title: 'Where to stand: put the sun or moon behind a subject',
      group: 'Tools',
      keywords: 'align alignment camera spot position moonrise sunset behind tower peak find',
      run: () => engine()?.openStandFinder()
    },
    {
      id: 'toggle-alignment',
      title: 'Shot alignment: line up the sun, moon or Milky Way with a subject',
      suggest: 'alignment',
      group: 'Tools',
      keys: 'X',
      keywords: 'align alignment sun moon milky way galactic core date finder reverse ephemeris camera subject line of sight los bearing azimuth elevation landmark',
      run: () => toggleSheet('alignment')
    },
    {
      id: 'alignment-pick-camera',
      title: 'Shot alignment: pick camera pin on map',
      group: 'Tools',
      keywords: 'align observer tripod position',
      run: () => engine()?.alignment.open('camera')
    },
    {
      id: 'alignment-pick-subject',
      title: 'Shot alignment: pick subject pin on map',
      group: 'Tools',
      keywords: 'align target landmark peak building',
      run: () => engine()?.alignment.open('subject')
    },
    {
      id: 'alignment-look',
      title: 'Shot alignment: look from camera toward subject',
      group: 'Tools',
      keywords: 'align frame shot eye level viewfinder',
      run: () => void engine()?.lookAlongAlignment()
    },
    {
      id: 'alignment-clear',
      title: 'Shot alignment: clear pins',
      group: 'Tools',
      keywords: 'align reset remove',
      run: () => engine()?.alignment.clearPins()
    },
    { id: 'clear-marker', title: 'Clear inspection marker', group: 'Tools', keys: 'Esc', run: () => engine()?.inspector.clear() },
    { id: 'clear-search-pin', title: 'Clear search result pin', group: 'Tools', keywords: 'destination marker', run: () => engine()?.searchMarker.clear() },
    { id: 'toggle-layers-panel', title: 'Layers: what the map shows', group: 'Layers', keys: 'L', keywords: 'light pollution hiking trails night sky shadows labels exaggeration', suggest: 'layers', run: () => toggleSheet('layers') },
    { id: 'exaggeration-reset', title: 'Reset vertical exaggeration to 1.0×', group: 'Layers', run: toggleSetting((d) => void (d.verticalExaggeration = 1)) },
    { id: 'quality-low', title: 'Quality: Low', group: 'App', run: setQuality('low') },
    { id: 'quality-medium', title: 'Quality: Medium', group: 'App', run: setQuality('medium') },
    { id: 'quality-high', title: 'Quality: High', group: 'App', run: setQuality('high') },
    { id: 'quality-ultra', title: 'Quality: Ultra', group: 'App', run: setQuality('ultra') },
    { id: 'toggle-fps', title: 'Toggle FPS indicator', group: 'App', run: toggleSetting((d) => void (d.quality.showFps = !d.quality.showFps)) },
    {
      id: 'toggle-dpr',
      title: 'Device-pixel-ratio rendering on / off',
      group: 'App',
      keywords: 'hidpi retina resolution sharp quality',
      run: toggleSetting((d) => void (d.quality.devicePixelRatioAware = !d.quality.devicePixelRatioAware))
    },
    {
      id: 'toggle-invert-fly-y',
      title: 'Invert Y in fly mode on / off',
      group: 'Navigation',
      keywords: 'mouse look first-person',
      run: toggleSetting((d) => void (d.navigation.invertFlyY = !d.navigation.invertFlyY))
    },
    { id: 'toggle-units',title: 'Switch units: metric / imperial', group: 'App', run: toggleSetting((d) => void (d.units = d.units === 'metric' ? 'imperial' : 'metric')) },
    { id: 'toggle-coord-format', title: 'Switch coordinates: decimal / DMS', group: 'App', run: toggleSetting((d) => void (d.coordFormat = d.coordFormat === 'decimal' ? 'dms' : 'decimal')) },
    { id: 'toggle-theme', title: 'Switch theme: dark / light', group: 'App', run: toggleSetting((d) => void (d.theme = d.theme === 'dark' ? 'light' : 'dark')) },
    { id: 'open-settings', title: 'Open settings', group: 'App', keys: shortcutLabel('Mod+,'), keywords: 'api key preferences', suggest: 'settings', run: () => appState().set({ settingsOpen: true }) },
    { id: 'open-shortcuts', title: 'Controls & shortcuts', group: 'App', keys: '?', keywords: 'keyboard mouse trackpad help', suggest: 'help', run: () => appState().set({ shortcutsOpen: true }) },
    { id: 'retry-providers', title: 'Retry loading map data', group: 'App', run: () => void engine()?.retryProviders() },
    { id: 'reload-window', title: 'Reload window', group: 'App', keywords: 'restart refresh', run: () => window.location.reload() }
  ]
}

export function runCommand(id: string): void {
  getCommands()
    .find((c) => c.id === id)
    ?.run()
}
