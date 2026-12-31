import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { CANOPY_BLOCK } from '@shared/canopy'
import { deflated, inflated } from '../../src/host/deflate'
import type { HostFs } from '../../src/host/fs'
import type { HttpClient } from '../../src/host/network'
import { TirolReader } from '../../src/host/tirol'

const http = (status: number): HttpClient => ({ requestBytes: vi.fn(async () => ({ status, body: new Uint8Array() })) }) as unknown as HttpClient

function memoryFs(): HostFs & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  return {
    files,
    list: (dir: string) => [...files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
    stat: (path: string) => (files.has(path) ? { size: files.get(path)!.length, modified: 0 } : null),
    readBytes: (path: string) => files.get(path)!,
    writeBytes: (path: string, bytes: Uint8Array) => void files.set(path, bytes),
    remove: (path: string) => void files.delete(path)
  } as unknown as HostFs & { files: Map<string, Uint8Array> }
}

describe('deflate', () => {
  it('reads zlib data and its own', async () => {
    const bytes = new Uint8Array([1, 2, 3, 3, 3])
    expect(await inflated(new Uint8Array(deflateSync(bytes)))).toEqual(bytes)
    expect(await inflated(await deflated(bytes))).toEqual(bytes)
  })
})

describe('TirolReader', () => {
  it('keeps finished blocks on disk for the next start', async () => {
    const fs = memoryFs()
    const data = new Int16Array(CANOPY_BLOCK * CANOPY_BLOCK).map((_, i) => (i % 200) - 100)
    await new TirolReader(http(0), fs, 'cache').store('1-2-3.bin', data)
    const next = new TirolReader(http(0), fs, 'cache')
    expect(await next.cached('1-2-3.bin')).toEqual(data)
    expect(await next.cached('1-2-4.bin')).toBeNull()
  })

  it('ignores a damaged cache file', async () => {
    const fs = memoryFs()
    fs.files.set('cache/a.bin', new Uint8Array([1, 2, 3]))
    expect(await new TirolReader(http(0), fs, 'cache').cached('a.bin')).toBeNull()
  })

  it('asks nothing outside Tyrol', async () => {
    const client = http(200)
    expect(await new TirolReader(client, memoryFs(), 'c').ndsm(1, 0, 0)).toBe('missing')
    expect(client.requestBytes).not.toHaveBeenCalled()
  })
})
