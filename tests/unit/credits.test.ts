import { describe, expect, it } from 'vitest'
import { creditList, wrapCredits } from '../../src/renderer/src/lib/credits'

describe('capture credits', () => {
  it('names Google Maps first and drops blanks and repeats', () => {
    expect(creditList(['Cesium ion', '', 'Google', ' Landsat /\n Copernicus ', 'Cesium ion', 'Google'])).toEqual([
      'Google Maps',
      'Cesium ion',
      'Landsat / Copernicus'
    ])
  })

  it('wraps between credits, and within one only when it is too long for a line', () => {
    const width = (t: string) => t.length
    expect(wrapCredits(['Google Maps', 'Cesium ion', 'Airbus'], 25, width)).toEqual(['Google Maps · Cesium ion', 'Airbus'])
    expect(wrapCredits(['Google Maps', 'one two three four five'], 14, width)).toEqual(['Google Maps', 'one two three', 'four five'])
    expect(wrapCredits([], 10, width)).toEqual([])
  })
})
