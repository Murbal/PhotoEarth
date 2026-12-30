import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostFs } from '../../src/host/fs'
import { JsonFile as HostJsonFile } from '../../src/host/jsonStore'
import { JsonFile } from '../../src/main/jsonStore'
import { nodeFs } from '../../src/main/nodeFs'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'photoearth-json-'))
  dirs.push(dir)
  return dir
}
const asObject = (raw: unknown) => (typeof raw === 'object' && raw !== null ? (raw as { n?: number }) : { n: 0 })

describe('JsonFile', () => {
  it('says when it started from defaults because the file was unreadable', () => {
    const dir = tempDir()
    expect(new JsonFile(join(dir, 'missing.json'), asObject).recovered).toBe(false)
    writeFileSync(join(dir, 'good.json'), '{"n":1}')
    expect(new JsonFile(join(dir, 'good.json'), asObject).recovered).toBe(false)
    writeFileSync(join(dir, 'bad.json'), '{ nope')
    const bad = new JsonFile(join(dir, 'bad.json'), asObject)
    expect(bad.recovered).toBe(true)
    expect(bad.get()).toEqual({ n: 0 })
  })

  it('retries a failed background write instead of throwing from the timer', () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const dir = tempDir()
    // The parent "directory" is a file, so every write fails until it is removed.
    writeFileSync(join(dir, 'blocked'), '')
    const path = join(dir, 'blocked', 'store.json')
    const store = new JsonFile(path, asObject, 10)
    store.set({ n: 5 })
    expect(() => vi.advanceTimersByTime(10)).not.toThrow()
    expect(console.error).toHaveBeenCalledTimes(1)
    rmSync(join(dir, 'blocked'))
    vi.advanceTimersByTime(2000)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ n: 5 })
  })

  it('writes on flush only when something changed', () => {
    const path = join(tempDir(), 'store.json')
    const store = new JsonFile(path, asObject)
    store.flush()
    expect(existsSync(path)).toBe(false)
    store.set({ n: 1 })
    store.flush()
    writeFileSync(path, '{"n":2}')
    store.flush()
    expect(readFileSync(path, 'utf8')).toBe('{"n":2}')
  })

  it('never overwrites an unreadable file that cannot be renamed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const dir = tempDir()
    const path = join(dir, 'store.json')
    writeFileSync(path, '{ nope')
    let locked = true
    const fs: HostFs = {
      ...nodeFs,
      rename: (from, to) => {
        if (locked) throw new Error('EBUSY')
        nodeFs.rename(from, to)
      }
    }
    const store = new HostJsonFile(fs, path, asObject)
    expect([store.recovered, store.stuck]).toEqual([true, true])
    store.set({ n: 3 })
    expect(() => store.flush()).toThrow('EBUSY')
    expect(readFileSync(path, 'utf8')).toBe('{ nope')
    // Once it can be moved, the change that was waiting is saved.
    locked = false
    store.flush()
    expect(store.stuck).toBe(false)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ n: 3 })
    const aside = readdirSync(dir).find((f) => f.startsWith('store.json.corrupt-'))!
    expect(readFileSync(join(dir, aside), 'utf8')).toBe('{ nope')
  })
})
