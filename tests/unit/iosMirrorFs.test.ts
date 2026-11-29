import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BookmarkStore } from '../../src/host/bookmarks'
import { MirrorFs } from '../../src/ios/mirrorFs'
import { toBase64 } from '../../src/ios/native'

type Message = { op: string } & Record<string, unknown>
let sent: Message[] = []

beforeEach(() => {
  sent = []
  // The native message handler of WebViewController.swift.
  ;(globalThis as { window?: unknown }).window = {
    webkit: { messageHandlers: { photoearth: { postMessage: async (m: Message) => void sent.push(m) } } }
  }
})
afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

const camera = { longitude: 7.8, latitude: 46.48, height: 6500, heading: 55, pitch: -15, roll: 0 }

describe('MirrorFs', () => {
  it('answers from the launch snapshot and sends every change in order', async () => {
    const fs = new MirrorFs({ 'settings.json': '{"a":1}' }, ['photos/x.jpg'])
    expect(fs.exists('settings.json')).toBe(true)
    expect(fs.readText('settings.json')).toBe('{"a":1}')
    expect(fs.list('photos')).toEqual(['x.jpg'])
    expect(() => fs.readText('photos/x.jpg')).toThrow()

    fs.writeText('settings.json', '{"a":2}')
    fs.copy('settings.json', 'backup.json')
    fs.rename('backup.json', 'old.json')
    fs.remove('photos/x.jpg')
    fs.remove('missing.json')
    await fs.settled()

    expect(fs.readText('old.json')).toBe('{"a":2}')
    expect(fs.exists('backup.json')).toBe(false)
    expect(fs.list('')).toEqual(['settings.json', 'old.json'])
    expect(sent.map((m) => m.op)).toEqual(['fs.write', 'fs.copy', 'fs.rename', 'fs.remove'])
  })

  it('sends bytes as base64', () => {
    const fs = new MirrorFs({}, [])
    fs.writeBytes('photos/a.png', new Uint8Array([0, 1, 254, 255]))
    expect(sent[0]).toMatchObject({ op: 'fs.write', path: 'photos/a.png', base64: 'AAH+/w==' })
    expect(toBase64(new Uint8Array(100_000).fill(65))).toBe(btoa('A'.repeat(100_000)))
  })

  it('holds the stores: a location saved in one session is there in the next', async () => {
    const fs = new MirrorFs({}, [])
    const store = new BookmarkStore(fs, '')
    const saved = store.create({ name: 'Ridge', camera })
    store.flush()
    await fs.settled()
    const write = sent.findLast((m) => m.op === 'fs.write' && m.path === 'bookmarks.json')
    expect(write).toBeDefined()

    // The next launch's snapshot holds what was written.
    const next = new BookmarkStore(new MirrorFs({ 'bookmarks.json': write!.text as string }, []), '')
    expect(next.list().map((b) => [b.id, b.name])).toEqual([[saved.id, 'Ridge']])
  })
})
