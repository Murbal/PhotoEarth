import { describe, expect, it } from 'vitest'
import { isCovered, sheetOrder } from '@renderer/hooks/useSheets'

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

describe('isCovered (desktop: one side panel and one tool panel show at a time)', () => {
  it('covers a panel by a later one in the same place only', () => {
    expect(isCovered(['horizon', 'viewfinder'], 'horizon')).toBe(true)
    expect(isCovered(['horizon', 'viewfinder'], 'viewfinder')).toBe(false)
    expect(isCovered(['alignment', 'layers'], 'alignment')).toBe(true)
    expect(isCovered(['horizon', 'layers', 'time'], 'horizon')).toBe(false)
  })

  it('never covers the time bar or a closed panel', () => {
    expect(isCovered(['time', 'horizon', 'layers'], 'time')).toBe(false)
    expect(isCovered(['viewfinder'], 'horizon')).toBe(false)
  })
})
