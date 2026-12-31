/**
 * The file operations the stores need, synchronous and path-based, implemented on node:fs in
 * main/nodeFs.ts. Paths use `/` on every platform.
 */
export interface HostFs {
  exists(path: string): boolean
  /** Throws when the file is missing or unreadable. */
  readText(path: string): string
  /** Throws when the file is missing or unreadable. */
  readBytes(path: string): Uint8Array
  /** Size in bytes and time of the last change (ms); null when the file doesn't exist. */
  stat(path: string): { size: number; modified: number } | null
  /** Atomic: written to a temporary file, then renamed over the target. Creates parent folders. */
  writeText(path: string, text: string): void
  /** Atomic, like writeText. */
  writeBytes(path: string, bytes: Uint8Array): void
  copy(from: string, to: string): void
  rename(from: string, to: string): void
  /** No error when the file doesn't exist. */
  remove(path: string): void
  /** Entry names in a folder ([] when it doesn't exist). */
  list(dir: string): string[]
}

/** Joins path segments with `/` (Node accepts it on Windows too). */
export function joinPath(...parts: string[]): string {
  return parts
    .filter((p) => p !== '')
    .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
    .join('/')
}
