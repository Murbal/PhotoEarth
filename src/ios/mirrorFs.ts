import type { HostFs } from '../host/fs'
import { callNative, toBase64 } from './native'

/**
 * HostFs over the app's data folder for the iOS bridge. The stores need synchronous reads, but
 * the page can only reach the disk asynchronously, so this keeps a mirror: it starts from the
 * snapshot the native side injects at launch (contents of the JSON files, names of everything),
 * answers reads from it, and sends every change to the native side in order. The native side
 * writes atomically (temporary file + rename) and on a background task, so a change that has
 * been sent survives the app being suspended right after.
 */
export class MirrorFs implements HostFs {
  private readonly texts = new Map<string, string>()
  private readonly entries = new Set<string>()
  /** The last write sent; flush() waits for it. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(files: Record<string, string>, entries: Iterable<string>) {
    for (const entry of entries) this.entries.add(entry)
    for (const [name, text] of Object.entries(files)) {
      this.texts.set(name, text)
      this.entries.add(name)
    }
  }

  exists(path: string): boolean {
    return this.entries.has(path)
  }

  readText(path: string): string {
    const text = this.texts.get(path)
    if (text === undefined) throw new Error(`${path}: not available`)
    return text
  }

  writeText(path: string, text: string): void {
    this.texts.set(path, text)
    this.entries.add(path)
    this.send('fs.write', { path, text })
  }

  writeBytes(path: string, bytes: Uint8Array): void {
    this.texts.delete(path)
    this.entries.add(path)
    this.send('fs.write', { path, base64: toBase64(bytes) })
  }

  copy(from: string, to: string): void {
    if (!this.entries.has(from)) throw new Error(`${from}: no such file`)
    const text = this.texts.get(from)
    if (text !== undefined) this.texts.set(to, text)
    this.entries.add(to)
    this.send('fs.copy', { from, to })
  }

  rename(from: string, to: string): void {
    if (!this.entries.has(from)) throw new Error(`${from}: no such file`)
    const text = this.texts.get(from)
    this.texts.delete(from)
    this.entries.delete(from)
    if (text !== undefined) this.texts.set(to, text)
    this.entries.add(to)
    this.send('fs.rename', { from, to })
  }

  remove(path: string): void {
    if (!this.entries.delete(path)) return
    this.texts.delete(path)
    this.send('fs.remove', { path })
  }

  list(dir: string): string[] {
    const prefix = dir ? `${dir}/` : ''
    const out: string[] = []
    for (const entry of this.entries) {
      if (entry.startsWith(prefix) && !entry.slice(prefix.length).includes('/')) out.push(entry.slice(prefix.length))
    }
    return out
  }

  /** Resolves once every change sent so far is on disk. */
  settled(): Promise<void> {
    return this.last.then(() => undefined)
  }

  private send(op: string, args: Record<string, unknown>): void {
    // The native side handles messages in the order they are posted.
    this.last = callNative(op, args).catch((err) => console.error(`[photoearth] ${op} failed:`, err))
  }
}
