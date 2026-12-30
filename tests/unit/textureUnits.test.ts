import { describe, expect, it, vi } from 'vitest'
import { trackTextureUnits, type TrackedContext } from '@renderer/engine/textureUnits'

describe('trackTextureUnits', () => {
  it('knows what each unit holds and still makes every call', () => {
    const calls = { activeTexture: vi.fn(), bindTexture: vi.fn(), deleteTexture: vi.fn() }
    const gl = { TEXTURE0: 100, ...calls } as unknown as TrackedContext
    trackTextureUnits(gl)
    trackTextureUnits(gl)
    const a = {} as WebGLTexture
    const b = {} as WebGLTexture
    gl.bindTexture(1, a)
    gl.activeTexture(103)
    gl.bindTexture(1, b)
    expect([gl.boundTextures![0], gl.boundTextures![3]]).toEqual([a, b])
    expect(gl.boundTextures![0]).toBe(a)
    gl.deleteTexture(a)
    expect(gl.boundTextures![0]).toBeUndefined()
    gl.bindTexture(1, null)
    expect(gl.boundTextures![3]).toBeNull()
    expect(calls.bindTexture).toHaveBeenCalledTimes(3)
    expect(calls.activeTexture).toHaveBeenCalledTimes(1)
    expect(calls.deleteTexture).toHaveBeenCalledTimes(1)
  })
})
