import { describe, expect, it } from 'vitest'
import { dragLooks } from '../../src/renderer/src/lib/dragLook'

describe('dragLooks', () => {
  const high = { eyeLevel: false, viewfinder: false, heightAboveGround: 500 }

  it('pans and orbits from the air', () => {
    expect(dragLooks(high, true)).toBe(false)
    expect(dragLooks(high, false)).toBe(false)
    expect(dragLooks({ ...high, heightAboveGround: null }, true)).toBe(false)
  })

  it('looks around with every drag at eye level and near the ground', () => {
    for (const main of [true, false]) {
      expect(dragLooks({ ...high, eyeLevel: true, heightAboveGround: null }, main)).toBe(true)
      expect(dragLooks({ ...high, heightAboveGround: 2 }, main)).toBe(true)
    }
  })

  it('aims the viewfinder with the main drag at any height, and still orbits', () => {
    expect(dragLooks({ ...high, viewfinder: true }, true)).toBe(true)
    expect(dragLooks({ ...high, viewfinder: true }, false)).toBe(false)
  })
})
