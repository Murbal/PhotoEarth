import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { HostFs } from '../host/fs'

function atomicWrite(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

/** HostFs on the local disk. */
export const nodeFs: HostFs = {
  exists: (path) => existsSync(path),
  readText: (path) => readFileSync(path, 'utf8'),
  readBytes: (path) => readFileSync(path),
  stat: (path) => {
    const s = statSync(path, { throwIfNoEntry: false })
    return s?.isFile() ? { size: s.size, modified: s.mtimeMs } : null
  },
  writeText: (path, text) => atomicWrite(path, text),
  writeBytes: (path, bytes) => atomicWrite(path, bytes),
  copy: (from, to) => copyFileSync(from, to),
  rename: (from, to) => renameSync(from, to),
  remove: (path) => rmSync(path, { force: true }),
  list: (dir) => (existsSync(dir) ? readdirSync(dir) : [])
}
