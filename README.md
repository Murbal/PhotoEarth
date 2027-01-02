<img src="assets/icon.svg" width="64" height="64" alt="">

# PhotoEarth

A desktop 3D globe for photography location scouting: explore photorealistic terrain, read elevation, and simulate the sun, moon and Milky Way for any date and time to see where light and shadow fall, when the moon rises, and when the Galactic Core clears the skyline in dark skies.

*A 29-second tour, no download or API keys needed. Map data © Google and its data providers, credited on screen.*

https://github.com/user-attachments/assets/1b3ec6e6-b9c6-404b-9c83-880da5392b10



> **Status:** a personal project, shared as is under the [MIT License](LICENSE). It isn't maintained for others: issues and pull requests won't be answered, and there are no prebuilt releases. Fork it freely. You'll need your own Google Maps Platform key and Cesium ion token (see [API keys](#api-keys)).

> **Fully vibe coded:** all of the code in this project was written by AI. Expect rough edges, and review it yourself before relying on it.

## Getting started

Requires Node.js 22.12+ (CI uses Node 24).

```bash
npm install
npm run dev          # electron-vite dev server with hot reload
npm run build        # production bundles in out/
npm start            # run the production build
npm run package:win  # Windows x64 NSIS installer in release/ (works from WSL too; package:linux for an AppImage, package:mac for an Apple Silicon DMG)
```

The Electron binary is downloaded on the first run.

### API keys

On first launch PhotoEarth asks for two keys, validates them with a test request, and shows which APIs are enabled:

| Key | Used for | Where |
|---|---|---|
| Google Maps Platform API key | Place search (Places API (New)) and the road map draped on the terrain globe while the 3D Tiles aren't available (Map Tiles API; satellite isn't offered because Google doesn't serve it to EEA accounts) | [Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials). Enable **Map Tiles API** and **Places API (New)**. |
| Cesium ion access token | Photorealistic 3D Tiles (streamed through Cesium ion) and Cesium World Terrain: profiles, long-range terrain shadows, horizon, visible area | [ion.cesium.com/tokens](https://ion.cesium.com/tokens) |

The place names on the map and the horizon need no key: they come from OpenStreetMap through [OpenFreeMap](https://openfreemap.org).

Both work on their free tiers. Either can be skipped and added later in **Settings → API keys**. Cesium ion's free Community plan allows 1,000 Photorealistic 3D Tiles sessions a month, and each app launch starts one. So does loading them again after a failure, which happens only when you press *Retry*, come back online or change the token. For UI work that doesn't need the tiles, set `PHOTOEARTH_NO_3D_TILES=1` (see `.env.example`) and the terrain globe shows instead.

For development, `npm run dev` also reads keys from a `.env` file in the project root (gitignored). Variables already set in the environment win:

```sh
GOOGLE_CLOUD_API_TOKEN=AIza...
CESIUM_ION_API_TOKEN=eyJ...
```

They're loaded in the main process only, so they never end up in the renderer bundle, and they're used for the session without being written to the encrypted key store. Keys entered in Settings replace them as usual. Packaged and test builds ignore `.env`.

- Keys are encrypted with Electron `safeStorage` (DPAPI on Windows) and never written in plaintext. If the OS has no keyring (for example Linux without libsecret), keys are kept for the session only.
- Tile requests necessarily carry the Google key, so **restrict the key by API** (Map Tiles + Places). If you restrict it by HTTP referrer instead, allow `https://photoearth.local/*`: the app sends that fixed `Referer` on all Google requests.

## Using it

The bar on the left holds the main tools:

- **Time**: the clock, date and day slider, with the details in tabs: *Sun & moon*, *Milky Way*, *Weather* and *Season*.
- **Viewfinder**: the view through a real lens.
- **Tools**: *Horizon*, *Shot alignment*, *Visible area*, *Face light*, *Home Range*, *Elevation profile* and *Fly mode*.
- **Layers**: what the map shows. One overlay at a time colors the ground (clouds, rain and snow, light pollution or light on slopes), with its legend at the top of the map. Place names, saved places, footpaths, extra trees, shadows, the stars and their names switch on and off by themselves.
- **Saved**: your scouting locations, and routes from GPX files. *Import GPX* there, or drop the files on the window: tours exported from komoot, recordings from a watch or any other GPX track or route. They are kept in the app and drawn on the ground, fainter where trees hide them. Waypoints in the files are left out.

Side panels open one at a time beside the bar, and tool panels one at a time at the bottom, with tabs when several are open. The camera controls are at the bottom right.

| | |
|---|---|
| Left-drag | Pan (grab the ground); in the viewfinder, look around in place |
| Any drag within 10 m of the ground | Look around in place |
| Right-drag / Ctrl+Left-drag | Orbit around the point under the cursor |
| Middle-drag / Shift+Left-drag | Rotate heading around the point under the cursor |
| Scroll wheel | Zoom toward the cursor |
| Trackpad: two-finger scroll / pinch | Pan (near the ground or in the viewfinder: look around) / zoom toward the cursor |
| Trackpad: `Alt`/`⌥` + two-finger scroll | Orbit around the point under the cursor |
| Double-click | Fly closer to the point |
| Click | Inspect a point: coordinates, elevation, and when the sun actually reaches it over the terrain |
| `W A S D`, `Q`/`E`, arrows | Move (ground-relative), descend/ascend, look. Hold `Shift` for faster, `Alt` for precise |
| `F` | First-person fly mode (pointer lock; `Esc` exits) |
| `G` | Eye level (1.7 m) at the cursor; WASD then walks along the ground |
| Location button (bottom right) | Fly to this device's location and pin it |
| `N` / `U` / `R` | Face north / top-down / level horizon |
| `Ctrl+K` | Search places, paste coordinates (decimal, DMS, Google Maps URLs) or a view link, saved locations, compositions and profiles, commands |
| `Ctrl+B` | Save the view as a scouting location |
| `T` / `L` / `P` | Time / layers / elevation profile |
| `V` | Viewfinder: frame the view through a real sensor and focal length |
| `Shift+V` | Visible area: highlight all terrain with line of sight to a target point or area |
| `H` | Horizon: the skyline with the sun, moon and Milky Way paths |
| `Shift+H` | Home Range: where public transport can take you from home, and back |
| `X` | Shot alignment: dates when the sun, moon or Milky Way lines up with a subject |
| `,` / `.`, `Shift+,` / `Shift+.` | Viewfinder: previous / next focal length preset, ∓5 % |
| `M` | Place names on / off |
| `Space`, `[` `]`, `Shift+[` `]` | Play/pause the sun, ±15 min, ±1 day |
| `?` | All shortcuts |

On a touch screen, one finger pans, pinching zooms, twisting turns and two fingers moved up or down tilt; tapping inspects a point and double-tapping flies closer. The help button lists all gestures.

### View links

A `photoearth://` link opens one exact view in the viewfinder: position, direction, lens and time. Open it anywhere on macOS, Windows or Linux with the installed app, or paste it into the search box.

`photoearth://view?at=46.5775,7.9853&heading=152&pitch=4&focal=35&sensor=apsc&time=2027-06-21T05:30`

| Parameter | Meaning |
| --- | --- |
| `at` | Camera position, `latitude,longitude` |
| `heading`, `pitch` | Degrees from true north, and above (+) or below (−) the horizon |
| `focal` | Real focal length, 8 to 800 mm |
| `sensor` | `ff` (default), `apsc`, `apsc-canon`, `m43`, `1in`, `mf44` or `phone` |
| `frame` | Frame shape: `3:2`, `4:3`, `1:1`, `4:5`, `5:4`, `16:9` or `65:24`. Without it, the sensor's own |
| `portrait` | `1` for an upright frame |
| `eye` | Camera height above the ground in meters, 1.7 by default |
| `time` | Local time at the camera. Without it, the simulated time stays |

The height is measured from the surface on screen when the link opens. Sunlight is switched on.

### Horizon

`H` (or *Horizon* in the Tools menu, on the inspect card or in the palette) answers "does the sun set into that notch or behind the peak, and when?". From the inspected point (else the search pin or the view center) it traces the terrain skyline through 360° out to ~300 km on Cesium World Terrain, and draws it as a strip chart of altitude against compass direction. Over it go the sun's, moon's and Galactic Core's paths for the chosen date, marked hourly, solid where they are above the skyline and dashed behind it, with the times they clear and drop behind the terrain (compared with a flat-horizon sunrise and sunset) and the hours of direct sun, plus the Milky Way arch at the simulated instant. Named peaks on the skyline are labeled from Google Places.

Scroll to zoom, drag to turn, or jump to the sunrise or sunset close-up; *True proportions* in its options shows true angles instead of the stretched skyline. Hovering shows the direction, altitude, distance and height of the skyline and draws the line of sight on the map. Clicking the sun or moon path sets the time to that moment, and *Look* stands you at the observer at eye level, facing the selected direction. While the panorama is open and in front, clicking the map moves the observer. It needs the Cesium ion token.

### Visible area

`Shift+V` (or *Visible area* in the Tools menu, on the inspect card or in the palette) answers "where can I stand to see that mountain peak or landmark?". Using three nested grids of Cesium World Terrain heights centered on the target (5 / 15 / 30 / 50 km radius, sharing the terrain-shadow tile cache), a GPU compute pass ray-marches line of sight with Earth curvature and terrestrial refraction (`k = 0.13`) and drapes the visible terrain onto the Photorealistic 3D Tiles (or the terrain globe standing in for them) alongside terrain shadows.

The target can also be an area, for a mountain face that a single point doesn't stand for: *Draw area*, click the corners around it, and double-click to finish (`Enter` also finishes, `Backspace` removes the last corner, up to about 5 km across). Up to 24 points spread evenly over the face are traced one by one, and the terrain that sees any of them is tinted by how much of the area is in view. The area itself stays uncolored.

Choose the radius in the panel; its options hold the target height (0 m for a peak, more for a tower or drone, up to 500 m), the viewer height, opacity, coloring by distance and distance rings. The panel shows how much of the terrain can see the target. Clicking any point while exploring inspects it as usual, reports whether it has unobstructed line of sight to the target (with distance, bearing, elevation angle and clearance), and lets you drop straight to eye level or open the viewfinder aimed back at the target. Needs a Cesium ion token.

### Face light

*Face light* (in the Tools menu or the palette) answers "when does this face get good light?". Draw an outline around a rock face, or start from the visible area's outline. The chart shows the whole year, one column per day and one row per time of day, colored by how much of the face is in direct sun, with the shadows of the surrounding terrain included. Narrow it down with *Low sun* (at most 10° up), *Raking* (light at 30° or less to the surface, which brings out texture) and *From the side*, seen straight on or from the current view. Click a point on the chart to set that date and time.

It uses Cesium World Terrain, not the 3D Tiles. Where the terrain is too smooth to hold a steep wall, the direction of the outline you drew is used instead.

### Light on slopes

*Light on slopes* (an overlay in *Layers*) shades the surface by its angle to the sun and warms the light when the sun is low. *Plain clay* swaps the photo for plain gray, so only the shape of the light is left. It is a preview, not an exposure: the photo already has shadows from the day it was taken, and clay shows the flat facets of the 3D model.

### Home Range

`Shift+H` (or *Home Range* in the Tools menu or the palette) answers "where can I get to from home without a car, and still get back?". It colors everything public transport reaches within a time limit (30 minutes to 3 hours) on the date set in the time panel: *Get there* leaves home at a time, *Get back* has you home by a time, and *There and back* shows only places where both work. Travel times include waiting and walking. The stops in range stand on the map with their names and travel times, the busiest first; zoom in for smaller ones (*Stop names* in the options turns them off). The panel lists the saved locations in range, and inspecting a point shows its travel time, the stop to use and the walk from there.

It runs entirely on your computer, from timetables you import once. Nothing about your home or your searches is sent anywhere.

1. Set your home: pick it on the map, or use your location or the last search result.
2. Import one or more GTFS `.zip` files (below). Near a border, import the neighboring country's too: connections across timetables are found by walking distance between stops. Only stops within 300 km of home are kept, so import again after moving far.

Import a newer file with the same name to replace the old one. The panel says so when the timetables don't cover the chosen date.

Its limits: timetables are planned times, without delays or cancellations. Walking is estimated from straight-line distance at 4.5 km/h, ignoring rivers and slopes. It shows where you can get to, not which connection to take, so check the operator's journey planner before you go.

#### Where to get timetables

[Mobility Database](https://mobilitydatabase.org/) lists GTFS feeds from more than 100 countries, with maps of what each covers. Some countries publish everything in one place; each source has its own terms of use:

| Country | Source | Notes |
|---|---|---|
| Austria | [Mobilitätsverbünde Österreich](https://data.mobilitaetsverbuende.at/) | One file per region, plus one for rail: import both, long-distance trains are only in the rail file |
| Germany | [gtfs.de](https://gtfs.de/en/feeds/) | Free files cover the next 30 days |
| Switzerland | [opentransportdata.swiss](https://data.opentransportdata.swiss/) | One file per timetable year |
| France | [transport.data.gouv.fr](https://transport.data.gouv.fr/datasets?type=public-transit) | Many regional files |
| Netherlands | [OVapi](https://gtfs.ovapi.nl/nl/) | `gtfs-nl.zip` |
| Norway | [Entur](https://developer.entur.org/stops-and-timetable-data) | One national file |
| Sweden | [Trafiklab](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sweden/) | Needs a free API key |
| Ireland | [Transport for Ireland](https://www.transportforireland.ie/transitData/PT_Data.html) | One national file |
| United Kingdom | [Bus Open Data Service](https://www.gov.uk/guidance/find-and-use-bus-open-data) | Mainly buses; national rail isn't published as GTFS |
| Spain | [National Access Point](https://nap.transportes.gob.es/) | One file per operator |
| Australia | [New South Wales](https://opendata.transport.nsw.gov.au/data/dataset/timetables-complete-gtfs), [Victoria](https://opendata.transport.vic.gov.au/dataset/gtfs-schedule) | One file per state |

### Shot alignment & reverse date finder

`X` (or *Shot alignment* in the Tools menu or the palette, or *Align* on the inspect card or in the horizon panel) plans sun, moon and Milky Way shots with specific landmarks, peaks or buildings:

- **Camera → Subject pins**: pick a Camera spot (with configurable eye/tripod height above ground, defaulting to 1.7 m) and a Subject point on terrain or 3D tiles, or adopt the active inspect/search pin. The 3D map draws both pins, a ground reference track, and a 3D sightline colored green when clear or dashed red with a **Blocked** marker at the worst obstructing ridge when terrain intercepts the view. Closing the panel hides them and keeps them for next time; *Clear* removes them.
- **Geometry & framing readouts**: true compass bearing and geodesic reverse bearing, apparent vertical elevation angle (including Earth curvature and standard terrestrial refraction `k = 0.13`), horizontal and 3D slope distance, elevation difference, line-of-sight clearance, apparent Sun/Moon linear disc width at the subject distance (including lunar apogee–perigee range), and framing coverage in the active Viewfinder lens.
- **Reverse Sun & Moon date finder**: searches forward across 30 days, 90 days, 1 year, 2 years or a custom date range (in the observer's local time zone, across DST transitions) for exact dates and times when the Sun or Moon aligns within configurable azimuth and altitude tolerances. The filters next to the date range hold the tolerances and, for Moon shots, the minimum illumination and sky light (golden hour, blue hour, twilight, night or daylight). Clicking a result sets the time to that exact instant; the figure beside it also stands you at the Camera pin aimed at the Subject.
- **Milky Way nights**: choose *Milky Way* in the finder for the nights when the Galactic Core stands above the Subject, by default 2–20° above it and within 5° sideways, in astronomical darkness with the moon down. The filters set the height range, the sideways tolerance and the moon: down, down or thin (the *Milky Way* tab's *Allow thin moon*), or any. Each result is a night with its usable times, the best moment (the core most directly above the Subject), and the moon. Clicking it sets the time to the best moment; the figure beside it, *Look* and *Frame* aim between the Subject and the core, keeping the Subject in the frame. With no nights, the panel says whether the core never stands there from this Camera spot, or only in twilight, daylight or moonlight in this date range. Terrain behind the Subject is taken into account once the horizon panel is open at the Camera (*Check it* opens it); buildings and trees behind it aren't.

- **Where to stand**: the finder the other way round. Set a Subject and a date, and it lists and draws the camera spots within 15 km that put the Sun or Moon right behind it, with the time for each. Click a spot to use it as the Camera, or its figure icon to look from there. Spots are checked against bare terrain, so trees and buildings may still be in the way. Close spots on steep ground are left out because the terrain isn't accurate enough there; on steep ground the others can still be off by about a degree, so check the view.

### Saved scouting locations

`Ctrl+B` (or *Save current view* under *Saved*) saves the view as a location: its camera, lens and, optionally, the simulated date and time, plus the spot itself (the inspected point or search pin, else the view center). Give it notes, tags, a free-text "best time", a *to visit* / *visited* status, reference photos, and elevation profiles. The list filters by status and tags, and the map shows a pin for each location it lists (except in the viewfinder); clicking a pin or a list entry flies there and restores the saved time. Photos are copied into the app's own data folder (at most 40 MB each), so moving or deleting the originals doesn't affect them. A drawn elevation profile can be saved (*Save path*) on its own or with a location, and reopened later. Bookmarks from earlier versions become locations to visit; the original `bookmarks.json` is kept as `bookmarks.v1.backup.json`. If `bookmarks.json` can't be read, it is set aside as `bookmarks.json.corrupt-…`, the app says so, and no photo files are cleaned up while that file is there.

### Viewfinder

`V` (or *Viewfinder* in the bar) answers "what does a 200 mm shot from this ridge look like?". Set the focal length, from 8 to 800 mm, and the orientation. In the options, pick a sensor (full frame, APS-C, Micro Four Thirds, 1″, 44 × 33 medium format, a phone's main camera by its 35 mm-equivalent focal length, or a custom size), a frame (the sensor's own ratio, 3:2, 4:3, 1:1, 4:5, 5:4, 16:9 or 65:24 panorama) and guides. The largest frame of that ratio that fits above the panels shows exactly the lens's angle of view; the rest of the view is dimmed. The guides are rule of thirds, phi grid, center cross and diagonals. The panel reads out the angles of view and the compass bearing and tilt the lens points at.

Dragging turns the camera in place to aim the lens, at any height; right-drag still orbits and WASD moves. The scroll wheel still moves the camera rather than zooming the lens, and `G` (eye level) plus WASD walk you to the spot. Looking around (dragging, arrow keys, fly mode) slows down in proportion to the narrower field of view. The lens settings are remembered, and a bookmark saved in viewfinder mode reopens framed with the same lens.

### Compositions

`C` (or the shutter in the viewfinder) captures the frame as a composition: the image together with everything needed to rebuild the view, that is the camera, lens, time and light. `Shift+C` opens them all: compare up to four side by side with their differences listed, slide between two, or open one to rename it, add notes and rebuild its exact view.

A composition captured at a saved location (within 2 km of it, after flying there or with it open) is filed under it; the message after capturing says which, and *Location* in its details changes it. Compositions also show up in the search box and as orange pins on the map, which *Layers → Saved places* hides.

*Export PNG* writes the image with the view embedded, including the current name and notes: drop such a file on the compositions window to import it. The map data credits are drawn in the corner of the image. Google's terms limit how images of its maps may be used, so check them before publishing one.

## Development

```bash
npm run lint
npm run typecheck   # main/preload, renderer, and tests
npm test            # Vitest unit tests
npm run build:test  # a build that exposes the engine and a made-up world on `window`, for scripts driving the app
npm run drive       # build and drive an isolated copy of the app from the command line
```

Normal builds don't expose anything on `window`.

`scripts/drive.mjs` shows a change working in the real app without API keys. `start` builds the working tree into a temp folder and launches it with an empty profile, on a virtual display on Linux (needs `xvfb`) and with a hidden window elsewhere. The 3D view then shows made-up mountains (`testWorld.ts`), both as terrain and as 3D tiles that load like Google's. Place names, paths, weather and trees (off at first, because they load slowly) still come from their free servers, for the real place. It needs Node 22.18 or later.

```bash
node scripts/drive.mjs start
node scripts/drive.mjs go 46.5 8 --height 900 --pitch -15 --time 2027-06-21T18:00
node scripts/drive.mjs click Layers
node scripts/drive.mjs eval "T.appState().panels"
node scripts/drive.mjs shot        # prints the path of the picture
node scripts/drive.mjs stop
node scripts/drive.mjs help        # everything else
```

The sun-position tests compare SunCalc against [astronomy-engine](https://github.com/cosinekitty/astronomy) (VSOP87-based, sub-arcminute) as an independent reference. They cover nine locations, including Tromsø, Longyearbyen and McMurdo for polar day and night, and require ±0.5°. Observed agreement is within 0.1° above 2° altitude. Tests run under `TZ=Pacific/Chatham` to prove results depend only on the viewed location's zone.

The moon goes the other way round: it runs on astronomy-engine (topocentric, so parallax is included), and SunCalc's independent moon series checks it. Agreement is within 0.05° in position and a minute in rise, transit and set across six time zones.

### Weather forecast

The *Weather* tab of the time panel (`T`) shows the [Open-Meteo](https://open-meteo.com/) forecast for the view center, for today and the next 15 days. It needs no key.

- **Cloud bands** under the time slider: high, mid and low cloud through the selected day, brighter where there's more, lined up with the hours above. High cloud is the canvas for sunrise and sunset colour; low cloud hides it.
- **Day strip**: one chip per day with a sunrise (↑) and a sunset (↓) rating from *Poor* to *Great*, plus *fog*/*fog?* when fog is likely or possible around sunrise and *wind* when daylight gusts reach 12 m/s. Clicking ↑ or ↓ sets the date and time to that sunrise or sunset; the tooltip explains the rating.
- **The rating** is a heuristic: colour needs mid or high cloud overhead to catch the light (scattered to broken is best, overcast is dull), little low cloud overhead, and a clear path for the light. That path is judged from the forecast 150 km toward where the sun sets (or rises), so "high cloud plus a clear western horizon" comes out as *Great*, and the same sky with a bank of low cloud to the west as *Poor*. Rain chance lowers it.
- **At the selected hour**: high, mid and low cloud, visibility, wind and gusts (with what they mean for drones and long exposures in the tooltip), rain chance and fog risk. Open-Meteo has no fog probability, so fog is estimated: *likely* when the model forecasts fog or visibility under 1 km, *possible* in near-saturated, still air or mist. Valley radiation fog forms below the model's resolution, so treat *possible* on a calm, clear night as worth a look.

Each request sends only coordinates to Open-Meteo: the view center and the two points 150 km toward the sunset and sunrise. It's made from the main process once the view settles, only while the *Weather* or *Milky Way* tab is open, and at most once an hour per place (forecasts are reused within 3 km). Switch it off with *Turn off* in the *Weather* tab.

### Weather on the map

*Layers → Clouds* and *Rain, snow* drape the forecast over the landscape for the time on the slider, so you can see which valleys should clear and when a front arrives. It is off by default.

- **Forecast models**: the finest one that covers the view and time. Météo-France AROME (1 km cells, about two days) for France and its neighbours, from up to about 25 km above the ground; ARPEGE (10 km, about four days) for the rest of Europe; NOAA GFS (13 km, 16 days) everywhere else and for later days. Point at the legend on the map for the one on screen and when it was started.
- **Clouds** are gray, darker the lower they are, so that they show on snow. They say how much cloud to expect in a cell, not its shape or height.
- **Close to the ground** it fades out (below 2.5 km, gone at 1 km), because a single cell would fill the view; the *Weather* tab is the better tool there.

The data are the model files Open-Meteo publishes in a public AWS bucket. They need no key and don't count toward the forecast API's limits. Only the cells around the view are downloaded, by HTTP range: about 0.5 to 1.5 MB per forecast hour. The hours around the chosen time are loaded ahead, and the whole day while the time panel is open. While something loads, a spinner in the legend says so. Pointing at either overlay already asks for the latest forecast's times and opens the connections; that says which model covers the view, not where it is. The requests show that bucket roughly where you are looking.

### Milky Way and dark sky

The *Milky Way* tab of the time panel (`T`) and the horizon panel (`H`) include astrophotography planning for the **Galactic Core** (Sagittarius A*) and the **Milky Way arch**:

- **Core readout & arch framing**: the live direction, clickable rise/transit/set times (handling DST days and latitudes where the core never rises or is circumpolar), plus the arch's peak elevation and core tilt (*Horizontal pano*, *Diagonal / pano*, or *Vertical / overhead*).
- **Dark sky**: intersects astronomical night (sun below −18°), moonless skies (or optionally ≤ 10 % crescent moon), Galactic Core visibility above a configurable minimum altitude (and above the traced terrain skyline while the horizon panel is open), and Open-Meteo cloud cover when within the 16-day forecast. Click a dark-window time, peak core, or a day's `✦` button in the forecast strip to jump straight to that instant.
- **Horizon and direction line**: switch on *Milky Way* in the horizon panel's options to overlay the Galactic Core path, terrain rise/set crossings and the Milky Way arch at the current instant; switch on *Line on map* in the time panel's *Milky Way* tab (or in the command palette) to draw a 3D direction arrow and ray toward the core on the map and show its bearing in the viewfinder.

## Architecture

```
src/
  main/        Electron main: window, app:// protocol, CSP header, Referer, permissions, secrets.json
               (safeStorage), photo picker, photo:// protocol, node:fs and net.fetch for host/
  host/        Electron-free backend of window.photoearth: settings.json / bookmarks.json
               (locations, profiles) / photos/ stores over a HostFs, IPC handlers and input checks,
               Places, place name tiles, Open-Meteo, short links + key validation over an HttpClient, CSP
  preload/     contextBridge → typed window.photoearth API
  shared/      types, settings and location sanitization + migration, IPC channels, API error classification
  renderer/src/
    engine/    Engine (owns the CesiumWidget) and its managers:
               TilesetManager, TerrainManager, GoogleImagery, CameraController,
               SunController, MoonController, MilkyWayController, GlobeMaterial, ProfileTool, HorizonTool,
               ViewshedTool, AlignmentTool, StandFinder, FaceLightTool, HomeRangeTool, StopLabels, PointInspector, Readouts,
               MapPins, TerrainShadows, quality presets
    components/ React overlay UI (the canvas belongs to Cesium)
    store/     Zustand app state; React writes it, the engine subscribes to it
    lib/       pure, unit-tested logic: time zones, sun, moon, milky way & astro windows, alignment, seasons, coordinates, geoid,
               profile math, terrain-shadow & viewshed ray marching, horizon panorama,
               weather outlook, units
      homeRange/ GTFS import, journey search and travel-time grid (run in a worker, stored in IndexedDB)
```

Notable decisions:

- **`app://photoearth/` protocol** instead of `file://`, so Cesium's module workers and wasm load from a real origin, and the strict CSP (no `unsafe-eval`) has a `'self'`. The window runs with `contextIsolation`, `sandbox`, `nodeIntegration: false`; navigation and new windows are blocked (external links open in the browser).
- **Places API calls and key validation run in the main process.** Places are searched only on `Enter` or the *Search* button, never while typing: one Autocomplete request per search, then one Place Details request for the picked result. That request asks only for the location and viewport, which keeps it on the cheapest billing tier (the name comes from the picked suggestion).
- **Place names come from OpenStreetMap vector tiles** in the [OpenMapTiles layout](https://openmaptiles.org/schema/), served free and without a key by [OpenFreeMap](https://openfreemap.org). *Place names source* in Settings takes the TileJSON address of any other host with that layout, such as MapTiler (the address, with any key in it, is stored in plain text). Once the camera settles, up to eight tiles around the view load: the 2×2 block of the finest tiles that span the view, and the block two zooms coarser. A flight loads those of its destination as it starts. The main process fetches and decodes them and passes on only names, positions, ranks and heights. A place's kind and rank decide its size, how far away it stays visible and who wins the space on screen; a summit shows from farther the wider the tile it stands out in, and higher summits win. Only the best names of each tile are kept. Labels stay upright, anchored on the ground (a downward CPU ray cast onto the loaded 3D tiles or terrain, redone once finer tiles have loaded), and are hidden as a whole when a CPU ray cast finds a ridge or building in the line of sight. These ray casts run on a time budget while the camera rests, never while it moves, and only for labels that would find room on screen. Labels fade with distance; states, cantons and countries fade in as the camera rises.
- **Heights are shown above mean sea level.** Google tiles and Cesium terrain report ellipsoidal heights; readouts and profiles are corrected with the EGM96 geoid (loaded lazily).
- **The terrain globe stands in for the 3D Tiles** when they aren't loaded (no token, `PHOTOEARTH_NO_3D_TILES`, or an outage). Its material (`GlobeMaterial`) draws the same terrain shadows and viewshed the tiles get from their custom shader.
- **Weather on the map** is read by `src/host/omFile.ts`, this project's own reader for Open-Meteo's `.om` files. It was written from the published file layout and the files themselves, because Open-Meteo's reader is GPL-2.0; please don't port code from it. `src/host/weatherGrids.ts` picks the byte ranges. The bucket is in Oregon, so round trips cost the most: it asks for many small ranges at once over two names of the bucket, opens connections early, keeps what it downloaded, and bypasses Chromium's HTTP cache, which would run requests for one file one after another. That reader gives the renderer one small grid per hour, and the same GLSL draws the cells on the 3D Tiles and on the stand-in globe from one small texture, looked up by latitude and longitude. The file of the hour a forecast starts has no rain, and for AROME and GFS no clouds either, so that hour shows the next one's sky.
- **Light pollution on the 3D Tiles** is drawn by the tileset's custom shader, which looks up each fragment's latitude and longitude in two Web Mercator mosaics of the overlay's source tiles: a detailed block reaching at least 150 km around the view center, and, when the camera is high enough to see past it, a coarser half-resolution one out to the horizon that the detailed block fades into. They move along when the camera stops, never while it moves. The stand-in globe gets the overlay as an ordinary imagery layer. While it shows, neither is shaded by day and night, so its colors read as the legend says.
- **Local time follows the camera target.** The app opens at the current time there. The time slider is wall-clock time in the target's IANA zone, resolved offline. Crossing into another zone keeps the local time, so "07:30" means 07:30 wherever you look.
- **Google 2D Tiles** (the stand-in globe's road map) use the session-token flow, with renewal before expiry and on repeated 4xx tile failures. Attribution comes from the viewport endpoint for what's on screen. The 3D tileset shows its copyright data on screen.
- **Tiles load ahead of a moving camera.** Cesium skips requesting tiles that are on screen only briefly while the camera moves, so a fast flight used to load little until it slowed down. `TilePreloader` drives Cesium's preload-flight pass with the camera's pose predicted 1.5 s ahead (smoothed velocity and turn rate, widened culling for turns) whenever it moves faster than 2 m/s, so tiles arrive before the view does. This covers fly mode, fast pans and inertia glides, in Photorealistic mode; Cesium's own `flyTo` animations preload their destination instead, at the detail and with the lens it will be seen with. Either pass is a full extra tileset traversal, so it runs on every 6th frame only, and for a predicted pose at half the level of detail. A jump (a saved shot, a view link) doesn't count as motion.
- **Tile requests: order and number** (`TileRequests.ts`). Loading a view means waiting for Google's server, about 75 ms per tile. Cesium loads the middle of the view to full detail first, and a tile is drawn only once all its siblings are there, so views stayed coarse until nearly everything had arrived. PhotoEarth first requests what holds up the coarsest part of the picture, 48 tiles at once instead of 18. On the reference machine, first visits at the Ultra preset load in about 4 to 7 s instead of 8 to 13 s and are recognizable after 2 to 4 s. Google allows 12,000 tile requests per minute and project: a budget of 3,500 requests, refilled at 140 per second, keeps every minute below that. Only opening several new places within a minute at the Ultra preset uses it up; loading then falls back to about its old speed. Answers from the browser's cache don't count. Cesium sends requests once per frame; here the next one goes out as soon as an answer arrives.
- **Flights load in this order:** the destination as the moving camera will show it on arrival, then the land on the way, then the destination's full detail, which leaves half of the 48 slots free so that the land on the way doesn't stay blurred. At the Ultra preset the view looks finished 2 to 3.5 s after landing instead of 3.5 to 5.5 s.
- **Tiles outside the view come last.** Cesium draws a tile's children only once all of them are there, also those outside the view: about every sixth request. At rest and in flights the picture no longer waits for them; while you steer the camera it still does, or the edges would turn coarse.
- **Land behind mountains stays coarse** (`HiddenTiles.ts`, `hiddenTerrain.ts`). Around the eye, a table in 360 directions holds how steeply the terrain at each distance blocks the view. It counts ground only as high as the bottom of the tile box that holds it, so a tile counts as hidden only when it can't be seen. Hidden tiles are still drawn, for shadows and for when the camera moves, but aren't refined, load last, and nothing waits for them. On the reference machine at the High preset, mountain views up to 500 m above the ground needed 24 to 63 % fewer tiles; views from high up and cities gain little.
- **Clicks and flights don't wait for heights.** A click drops its pin at once, and a double-click takes it back. Searches and eye level take off with an estimated ground height, and the exact one is blended in on the way (`LandingHeight.ts`).
- **Tiles stay in memory** for going back: 2.5 GB, about three Ultra views, on computers with 16 GB of memory or more, otherwise 1.5 GB. The browser's disk cache may take 1 GB, for as long as Google's cache headers allow.
- **Quality presets** set tileset/terrain screen-space error, shadow map size and cascades, soft shadows, shadow distance, terrain shadow resolution, MSAA/FXAA and resolution scale. Each value can be overridden in Settings. The scene uses request-render mode, so idle views cost nothing.

## Frame rate while the camera moves

Panning, orbiting and tilting over Google's 3D tiles hold 60 fps and more on the reference machine (RTX 3060, Windows, High preset, 1440×900, low sun over Zermatt); before this work they ran at 5–17 fps. Almost all of a frame is CesiumJS on the main thread, so the work goes into doing less of it per frame, and never stalling it:

- **No GPU read-backs.** CPU picking (camera collision, surface heights, label line of sight) read vertex buffers back from the GPU on every pick in WebGL 2, a full pipeline flush. The tileset keeps CPU copies of its geometry instead (`enablePick`), ray–mesh tests run in model space, and the app's own per-frame picks (status bar heights, view-center target, label clamping) were replaced by values Cesium already computed or by estimates refined when the camera stops.
- **Less detail while moving.** From camera move start to move end, tiles settle for 1.5× the screen-space error (their already-loaded parents), and full detail returns when the camera stops. This is what brings panning from ~60 to ~75 fps; without it panning holds ~55–60.
- **Shadow casters near the camera only.** With heightmap terrain shadows on, the detail shadow map draws only tiles that can shade its range; at a low sun it used to draw every visible tile, kilometres away, into all four cascades.
- **Bounded work between frames.** While the camera moves, at most two newly arrived tiles per frame create their content, and only if the frame has time left (`ContentGate`); those still waiting when it stops follow in steps of 40 per frame, GPU uploads are capped at 2 ms per job type and frame (`uploadBudget.ts`), and terrain-shadow grids wait to re-center until the camera stops.
- **Cesium patches** (`vite/cesium.ts`, applied at build time and to the dev server's pre-bundled Cesium; the build fails if Cesium changes underneath one, and `tests/unit/cesiumPatches.test.ts` checks them): strips Cesium's debug-only argument checks (its own release build does too), keeps pick geometry on WebGL 2, model-space picking, the shadow caster cut-off, a coarser and less frequent preload pass with a few frames' grace for its requests, the tile content gate, a flight's destination at full detail, not waiting for tiles outside the view or behind mountains, keeping compiled shader programs when their last tile unloads (recompiling one took 60–120 ms), no per-pass copy of the texture statistics, no transform product for tiles without a transform of their own, and the idle "deferred requests" traversal at most 4× a second (it ran on every display refresh, a full CPU core at 144 Hz).

To profile: `PHOTOEARTH_PROFILE=1 npm run build` keeps the renderer bundle unminified, so CPU profiles name Cesium's and the app's functions.

## Shadows

Cesium's shadow maps on Google's 3D tiles miss off-screen and distant ridges, lose detail with range, and (because the tiles have no normals) show acne stripes at low sun. So terrain shadows come from a heightmap instead, and shadow maps only add near detail:

- **Terrain shadows** (needs the ion token): three nested grids of Cesium World Terrain heights follow the view. With the High preset they are ±5 km at ~20 m, ±20 km at ~80 m and ±80 km at ~400 m. Tiles are fetched directly from the provider, independent of what the globe has loaded, and rasterized into a local tangent-plane frame (`engine/shadows/HeightField.ts`).
- **GPU ray-march** (`engine/shadows/ShadowCompute.ts`, `shaders.ts`): a pass inside Cesium's compute stage marches each cell toward the sun through all three grids. It accounts for earth curvature, terrestrial refraction and the sun setting behind the horizon beyond the data. Each cell stores a *shadow top*, the height above which its vertical is sunlit, plus the occluder distance. Receivers compare their own height with it, so roofs, tree tops and cliff faces inside a coarse cell still shade correctly. Each cell also stores how far its ground is from the shadow top: seen from far away, the 3D tiles are coarse and lie off the real ground, and height differences that small are ignored (otherwise dark patches appear). The penumbra widens with occluder distance from the sun's 0.53° disc. The pass reruns only when the sun or the data changes, one level per frame, so playback stays smooth and a still sun costs nothing.
- **Receivers**: the 3D tiles' custom shader and the stand-in globe's material share one GLSL receiver (`RECEIVER_GLSL`). It cross-fades between levels.
- **Detail shadows** of buildings and trees (Photorealistic mode; *Detail shadow range* in Settings changes or turns them off): a short-range Cesium shadow map near a low camera (600 m–2.5 km by preset; off on Low). A patch to Cesium's receive shader (`detailShadowPatch.ts`) derives normals for the normal-less tiles to remove acne, and folds the result into the terrain shadow instead of darkening twice.
- Without an ion token, shadow maps do everything (previous behavior, with the acne fix).
- The CPU reference in `lib/terrainShadow.ts` mirrors the GPU pass. Unit tests cover its geometry.

## Trees

In some regions Google's 3D tiles have modeled trees; in others the forest is only a photo on flat ground, and a spot seems to have a free view that it doesn't have. *Layers → Extra trees* (on by default) draws them there, within 3 km of a camera less than 2 km above the ground. At eye level a note says when they may block the view.

- **Heights** come from Meta and WRI's [Canopy Height Map v2](https://registry.opendata.aws/dataforgood-fb-forests/) (worldwide, about 1 m pixels). In Tyrol they come from Land Tirol's 50 cm airborne laser scan, which also gives buildings. `host/canopy.ts` reads only the blocks a view needs, by HTTP range. This sends the area around the camera, not a precise position, to Meta's AWS bucket and Land Tirol's map server. Laser-scan blocks are cached on disk (up to 300 MB).
- **Where they're drawn**: while the camera rests, rays cast onto the loaded tiles compare them with the terrain model at some of the trees (`lib/treeCoverage.ts`). Blocks whose trees the tiles already have are left alone; the others are drawn on the tiles' own ground.
- **The shapes are rough** and the heights are estimates. Thin rows and single trees can be too low or missing, and the images behind the worldwide map are several years old. No trees in the app doesn't prove a free view.
- They're for looking only: the horizon, visible area, sun times and place name tools don't take them into account.

## Footpaths and tracks

*Layers → Footpaths and tracks* (off by default) draws the paths around what the camera looks at, from up to 10 km above the ground. They reach 3 km out from a low camera and up to 9 km from a high one; where a city has too many, only the nearest are drawn. Footpaths are orange, forest and farm tracks pale. Trees in front make them fainter instead of hiding them; hills hide them. Roads are left out.

- **The lines** are OpenStreetMap's, from the same vector tiles as the place names, at zoom 14 (some 45 tiles for one place in the Alps, up to 200 from high up). `lib/paths.ts` joins the pieces across tiles and rounds the corners. From high up the points along them are farther apart.
- **Their heights** are read from the tiles on screen while the camera rests. In a new area the paths appear shortly after it stops, and shift as finer tiles come in. Where trees and roofs are modeled, the surface isn't the ground: it is estimated from the low points along each path. Under dense trees or next to cliffs a line can be some meters off.
- Paths can also be some meters off the photo, and not every path is mapped. A line doesn't say that a path is open, passable or easy.

## Known limitations

- It's developed and tested mainly on Windows (RTX 3060). The automated suite is unit tests only and runs without keys, so rendering with live Google and Cesium data is checked by hand.
- The first time a new shader variant is needed (a new kind of tile, a setting change) Cesium compiles it synchronously, a 60–120 ms hitch with a cold GPU shader cache. Chromium's on-disk shader cache makes later sessions much faster.
- Terrain shadows cover ±80 km around the view. Wider views (camera above ~100 km) get no cast shadows outside that area, where they'd be sub-pixel anyway. They follow Cesium World Terrain, so they're only as accurate as its heights (bare earth in most places, so forest canopy doesn't cast).
- OpenFreeMap runs on donations and promises no uptime. Its terms don't allow collecting data in bulk, so the app only loads the tiles a view needs, at most 120 a minute for names and 400 for paths (a guard against runaway requests). Coverage follows OpenStreetMap: dense in the Alps, thinner in remote regions.
- The forecast is Open-Meteo's "best match" blend of weather models: higher-resolution ones for the first days, coarser global ones further out, so the later days are rough and local effects (valley fog, a lake's own cloud) are missed. The sunrise/sunset rating is a heuristic from cloud cover, not a model of sky colour.
- Google Maps short links (`maps.app.goo.gl`) can't be resolved offline; paste the full URL.
- *Go to my location* asks the operating system, so it's only as accurate as its answer (Wi-Fi or a rough network position on most PCs), and location access must be allowed there. On Linux, Chromium uses Google's geolocation service instead, which needs a key with the Geolocation API in the `GOOGLE_API_KEY` environment variable; without one the button reports that there's no location.
- Linux and macOS are best effort. The macOS build (`npm run package:mac`, Apple Silicon only, must run on a Mac) is signed ad hoc, not with a Developer ID, so it isn't notarized: on first launch Gatekeeper blocks it, and you allow it under **System Settings → Privacy & Security → Open Anyway** (or run `xattr -dr com.apple.quarantine /Applications/PhotoEarth.app`).

## Attribution & terms

Google imagery and 3D geometry can't be exported, cached beyond the standard HTTP cache, or bulk-downloaded. The Google Maps and Cesium ion logos are always shown in the status bar, with the data providers beside them or, where they don't fit, under *Data sources*.

Tree heights are from the [Meta and WRI Canopy Height Map v2](https://registry.opendata.aws/dataforgood-fb-forests/) and Land Tirol – tiris (both CC BY 4.0), credited under *Data sources* while they show.

Weather data is by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0), credited in the time panel next to the forecast, and with the weather layer, whose forecasts come from Météo-France and NOAA. Its free API is for non-commercial use (up to 10,000 requests a day); commercial use needs one of its API plans.

## License

[MIT](LICENSE). The license covers this code only. Google Maps Platform, Cesium ion and Open-Meteo each have their own terms, which apply to whoever supplies the keys and runs the app.
