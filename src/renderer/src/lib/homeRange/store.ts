// Imported timetables, kept in IndexedDB on this device.
import type { Timetable } from './gtfs'

const STORE = 'timetables'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('photoearth-home-range', 2)
    request.onupgradeneeded = () => {
      // Version 1 had no stop names: those timetables have to be imported again.
      if (request.result.objectStoreNames.contains(STORE)) request.result.deleteObjectStore(STORE)
      request.result.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Timetables could not be opened.'))
  })
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      // On completion, not on the request: only then is a write on disk.
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error ?? new Error('Timetables could not be saved.'))
    })
  } finally {
    db.close()
  }
}

export const loadTimetables = (): Promise<Timetable[]> => run('readonly', (s) => s.getAll() as IDBRequest<Timetable[]>)

export async function saveTimetable(timetable: Timetable): Promise<void> {
  await run('readwrite', (s) => s.put(timetable))
}

export async function deleteTimetable(id: string): Promise<void> {
  await run('readwrite', (s) => s.delete(id))
}
