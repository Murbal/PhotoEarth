import type { LonLat } from './geo'
import type { TimetableInfo } from './gtfs'
import type { SearchLimits, Trip } from './router'
import type { SearchResult, WorkerReply, WorkerRequest, WorkerResult } from './worker'

interface Pending {
  resolve: (result: WorkerResult) => void
  reject: (error: Error) => void
  onProgress?: (fraction: number) => void
}

/** The timetable worker as async calls. The worker starts with the first one. */
export class HomeRangeClient {
  private worker: Worker | null = null
  private readonly pending = new Map<number, Pending>()
  private nextId = 1

  list(): Promise<TimetableInfo[]> {
    return this.call({ type: 'list' })
  }

  import(file: File, home: LonLat, onProgress: (fraction: number) => void): Promise<TimetableInfo[]> {
    return this.call({ type: 'import', file, home }, onProgress)
  }

  remove(id: string): Promise<TimetableInfo[]> {
    return this.call({ type: 'remove', id })
  }

  search(home: LonLat, trips: Trip[], limits: SearchLimits): Promise<SearchResult> {
    return this.call({ type: 'search', home, trips, limits })
  }

  destroy(): void {
    this.worker?.terminate()
    this.worker = null
    this.pending.clear()
  }

  private call<T extends WorkerResult>(request: WorkerRequest, onProgress?: (fraction: number) => void): Promise<T> {
    const worker = (this.worker ??= this.start())
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending['resolve'], reject, onProgress })
      worker.postMessage({ id, request })
    })
  }

  private start(): Worker {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      const call = this.pending.get(data.id)
      if (!call) return
      if (data.type === 'progress') return call.onProgress?.(data.fraction)
      this.pending.delete(data.id)
      if (data.type === 'done') call.resolve(data.result)
      else call.reject(new Error(data.message))
    }
    // Crashed (out of memory on a huge timetable, for one): the next call starts a new one.
    worker.onerror = (event) => {
      console.error('[photoearth] home range worker', event.message)
      worker.terminate()
      if (this.worker === worker) this.worker = null
      const calls = [...this.pending.values()]
      this.pending.clear()
      for (const call of calls) call.reject(new Error('Timetables stopped working unexpectedly. Try again.'))
    }
    return worker
  }
}
