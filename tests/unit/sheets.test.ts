import { describe, expect, it } from 'vitest'
import { sheetOrder } from '@renderer/hooks/useSheets'

describe('sheetOrder (phone layout: one panel in front)', () => {
  it('puts a newly opened panel in front', () => {
    expect(sheetOrder([], ['time'], null)).toEqual(['time'])
    expect(sheetOrder(['time'], ['time', 'horizon'], 'time')).toEqual(['time', 'horizon'])
  })

  it('brings a panel picked from the tool bar forward', () => {
    expect(sheetOrder(['time', 'horizon'], ['time', 'horizon'], 'time')).toEqual(['horizon', 'time'])
  })

  it('falls back to the panel opened before when the front one closes', () => {
    expect(sheetOrder(['layers', 'time', 'horizon'], ['layers', 'time'], 'horizon')).toEqual(['layers', 'time'])
  })

  it('a panel opened while another was picked still comes in front', () => {
    expect(sheetOrder(['time', 'horizon'], ['time', 'horizon', 'viewfinder'], 'time')).toEqual(['horizon', 'time', 'viewfinder'])
  })
})
