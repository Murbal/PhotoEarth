import { describe, expect, it } from 'vitest'
import { locationFailure, locationRange } from '@shared/deviceLocation'

describe('device location', () => {
  it('says where to allow location access on each platform', () => {
    expect(locationFailure('denied', 'win32')).toMatchObject({ ok: false, error: expect.stringContaining('Windows Settings') })
    expect(locationFailure('denied', 'darwin')).toMatchObject({ ok: false, error: expect.stringContaining('Location Services') })
    expect(locationFailure('denied', 'linux')).toEqual({ ok: false, error: 'Location access is off.' })
  })

  it('frames the error circle, within limits', () => {
    const at = (accuracy: number) => locationRange({ latitude: 0, longitude: 0, accuracy })
    expect(at(10)).toBe(1500)
    expect(at(1000)).toBe(4000)
    expect(at(5_000_000)).toBe(200_000)
  })
})
