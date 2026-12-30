import type { HostFs } from './fs'

/** How long a failed background write waits before it is tried again, doubling up to the cap. */
const RETRY_MS = 2000
const MAX_RETRY_MS = 60_000

/**
 * A small JSON file store: synchronous read at startup, debounced atomic writes
 * (write to a temp file, then rename) so a crash never leaves a truncated file.
 */
export class JsonFile<T> {
  private value: T
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Whether `value` has changes that aren't on disk yet. */
  private dirty = false
  /** An unreadable file that couldn't be renamed is still in place; it is never overwritten. */
  private blocked = false
  /**
   * The file existed but couldn't be read, so the store started from defaults (the
   * unreadable file is kept as `<name>.corrupt-<time>`). Its contents are unknown, so
   * nothing that depends on them, such as cleaning up files it referred to, should run.
   */
  readonly recovered: boolean

  constructor(
    private readonly fs: HostFs,
    private readonly file: string,
    private readonly sanitize: (raw: unknown) => T,
    private readonly delayMs = 300
  ) {
    const { value, recovered } = this.load()
    this.value = value
    this.recovered = recovered
  }

  /** The unreadable file couldn't be renamed: nothing is written until it can be. */
  get stuck(): boolean {
    return this.blocked
  }

  get(): T {
    return this.value
  }

  set(value: T): void {
    this.value = value
    this.dirty = true
    this.schedule(this.delayMs)
  }

  /** Writes pending changes, if any, immediately (used on quit). Throws if the file can't be written. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.dirty) return
    if (this.blocked) this.setAside()
    this.fs.writeText(this.file, JSON.stringify(this.value, null, 2))
    this.dirty = false
  }

  private schedule(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        this.flush()
      } catch (err) {
        // A full disk, or a file briefly locked by a virus scanner or sync tool (EPERM/EBUSY
        // on Windows). Keep the value in memory and try again, rather than throwing from a timer.
        const retry = Math.min(MAX_RETRY_MS, Math.max(RETRY_MS, delayMs * 2))
        console.error(`[photoearth] Could not write ${this.file}, retrying in ${retry / 1000} s:`, err)
        if (!this.timer) this.schedule(retry)
      }
    }, delayMs)
  }

  private setAside(): void {
    if (this.fs.exists(this.file)) this.fs.rename(this.file, `${this.file}.corrupt-${Date.now()}`)
    this.blocked = false
  }

  private load(): { value: T; recovered: boolean } {
    if (!this.fs.exists(this.file)) return { value: this.sanitize(undefined), recovered: false }
    try {
      return { value: this.sanitize(JSON.parse(this.fs.readText(this.file))), recovered: false }
    } catch (err) {
      // Keep the unreadable file for inspection instead of silently overwriting it.
      this.blocked = true
      try {
        this.setAside()
      } catch {
        /* tried again before the first write */
      }
      console.error(`[photoearth] Could not read ${this.file}, using defaults:`, err)
      return { value: this.sanitize(undefined), recovered: true }
    }
  }
}
