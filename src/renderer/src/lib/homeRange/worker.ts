// Imports and searches timetables off the main thread, so the map stays smooth meanwhile.
import type { LonLat } from './geo'
import { importGtfs, ImportError, timetableInfo, type Timetable, type TimetableInfo } from './gtfs'
import { buildReachGrid, type ReachGrid } from './raster'
import { buildNetwork, travelTimes, type Network, type SearchLimits, type Trip } from './router'
import { groupStops, reachableStops, type ReachStop, type StopGroups } from './stops'
import { deleteTimetable, loadTimetables, saveTimetable } from './store'

export type WorkerRequest =
  | { type: 'list' }
  | { type: 'import'; file: File; home: LonLat }
  | { type: 'remove'; id: string }
  | { type: 'search'; home: LonLat; trips: Trip[]; limits: SearchLimits }

export interface SearchResult {
  grid: ReachGrid
  stops: ReachStop[]
}

export type WorkerResult = TimetableInfo[] | SearchResult

export type WorkerReply =
  | { id: number; type: 'progress'; fraction: number }
  | { id: number; type: 'done'; result: WorkerResult }
  | { id: number; type: 'failed'; message: string }

const reply = (message: WorkerReply): void => (self as unknown as { postMessage: (m: WorkerReply) => void }).postMessage(message)

let timetables: Promise<Timetable[]> | null = null
let network: (Network & { groups: StopGroups }) | null = null

function stored(): Promise<Timetable[]> {
  timetables ??= loadTimetables().catch((error: unknown) => {
    // Read again next time instead of failing for good.
    timetables = null
    throw error
  })
  return timetables
}

const infos = (list: Timetable[]): TimetableInfo[] =>
  [...list].sort((a, b) => a.importedAt.localeCompare(b.importedAt)).map(timetableInfo)

async function handle(request: WorkerRequest, onProgress: (fraction: number) => void): Promise<WorkerResult> {
  const list = await stored()
  switch (request.type) {
    case 'list':
      return infos(list)
    case 'import': {
      const { file, home } = request
      const imported = await importGtfs(file, {
        name: file.name.replace(/\.zip$/i, ''),
        home,
        today: Math.floor(Date.now() / 86_400_000),
        onProgress
      })
      await saveTimetable(imported)
      // The same file again is an update of it.
      const replaced = list.filter((t) => t.name === imported.name)
      for (const t of replaced) await deleteTimetable(t.id)
      const next = [...list.filter((t) => !replaced.includes(t)), imported]
      timetables = Promise.resolve(next)
      network = null
      return infos(next)
    }
    case 'remove': {
      await deleteTimetable(request.id)
      const next = list.filter((t) => t.id !== request.id)
      timetables = Promise.resolve(next)
      network = null
      return infos(next)
    }
    case 'search': {
      if (!network) {
        const joined = buildNetwork(list)
        network = { ...joined, groups: groupStops(joined) }
      }
      const { home, trips, limits } = request
      const reach = { out: null as Float32Array | null, back: null as Float32Array | null }
      for (const trip of trips) reach[trip.direction] = travelTimes(network, home, trip, limits)
      return { grid: buildReachGrid(home, network.lon, network.lat, reach, limits), stops: reachableStops(network.groups, reach) }
    }
  }
}

// One request at a time, in order: an import changes what the next search sees.
let queue: Promise<void> = Promise.resolve()

self.onmessage = ({ data: { id, request } }: MessageEvent<{ id: number; request: WorkerRequest }>) => {
  queue = queue.then(async () => {
    try {
      let shown = 0
      const result = await handle(request, (fraction) => {
        if (fraction < shown + 0.01) return
        shown = fraction
        reply({ id, type: 'progress', fraction })
      })
      reply({ id, type: 'done', result })
    } catch (error) {
      console.error('[photoearth] home range', error)
      const message =
        error instanceof ImportError
          ? error.message
          : request.type === 'import'
            ? 'This timetable could not be read. The file may be damaged; try downloading it again.'
            : 'Your timetables could not be read.'
      reply({ id, type: 'failed', message })
    }
  })
}
