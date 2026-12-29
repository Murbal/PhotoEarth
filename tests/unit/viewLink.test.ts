import { describe, expect, it } from 'vitest'
import { formatViewLink, isViewLink, parseViewLink } from '@shared/viewLink'

const FULL = 'photoearth://view?at=46.57750,7.98530&eye=2.5&heading=300&pitch=-2&focal=35&sensor=apsc&portrait=1&time=2027-10-16T07:15'
const MINIMAL = 'photoearth://view?at=-33.8688,151.2093&heading=0&pitch=0&focal=24'

describe('view links', () => {
  it('reads every parameter', () => {
    expect(parseViewLink(FULL)).toEqual({
      latitude: 46.5775,
      longitude: 7.9853,
      eye: 2.5,
      heading: 300,
      pitch: -2,
      focal: 35,
      sensor: 'apsc',
      aspect: 'native',
      portrait: true,
      time: { date: '2027-10-16', minutes: 435 }
    })
  })

  it('has defaults for the optional ones', () => {
    expect(parseViewLink(MINIMAL)).toMatchObject({ eye: 1.7, sensor: 'ff', portrait: false, time: null })
  })

  it('accepts what browsers and the clipboard do to a link', () => {
    expect(parseViewLink(`  ${FULL.replace('view?', 'view/?')}\n`)).not.toBeNull()
    expect(parseViewLink(FULL.replace('46.57750,7', '46.57750%2C7').replace('07:15', '07%3A15'))).toEqual(parseViewLink(FULL))
  })

  it.each([
    ['no position', MINIMAL.replace('at=', 'to=')],
    ['a third coordinate', MINIMAL.replace('151.2093', '151.2093,5')],
    ['latitude out of range', MINIMAL.replace('-33.8688', '-93')],
    ['an empty coordinate', MINIMAL.replace('-33.8688', '')],
    ['no heading', MINIMAL.replace('&heading=0', '')],
    ['a pitch past vertical', MINIMAL.replace('pitch=0', 'pitch=91')],
    ['a focal length out of range', MINIMAL.replace('focal=24', 'focal=2')],
    ['numbers in other notations', MINIMAL.replace('focal=24', 'focal=0x18')],
    ['an eye below the ground', `${MINIMAL}&eye=-5`],
    ['an unknown sensor', `${MINIMAL}&sensor=huge`],
    ['a custom sensor', `${MINIMAL}&sensor=custom`],
    ['a day that does not exist', `${MINIMAL}&time=2027-02-30T10:00`],
    ['a time that does not exist', `${MINIMAL}&time=2027-02-20T24:00`],
    ['another action', MINIMAL.replace('view?', 'delete?')],
    ['another scheme', MINIMAL.replace('photoearth:', 'https:')]
  ])('refuses %s', (_what, link) => {
    expect(parseViewLink(link)).toBeNull()
  })

  it('recognizes broken links as links', () => {
    expect(isViewLink('photoearth://nonsense')).toBe(true)
    expect(isViewLink('46.5, 7.9')).toBe(false)
  })

  it('formats links that round-trip through parseViewLink', () => {
    const parsed = parseViewLink(FULL)!
    const formatted = formatViewLink(parsed)
    expect(formatted).toBe('photoearth://view?at=46.5775,7.9853&eye=2.5&heading=300&pitch=-2&focal=35&sensor=apsc&portrait=1&time=2027-10-16T07:15')
    expect(parseViewLink(formatted)).toEqual(parsed)

    const minimal = parseViewLink(MINIMAL)!
    const minimalUrl = formatViewLink(minimal)
    expect(minimalUrl).toBe('photoearth://view?at=-33.8688,151.2093&eye=1.7&heading=0&pitch=0&focal=24')
    expect(parseViewLink(minimalUrl)).toEqual(minimal)
  })

  it('keeps the frame shape, and leaves it out when it is the sensor\'s own', () => {
    const view = { latitude: 46.5, longitude: 7.9, heading: 10, pitch: 0, focal: 35 }
    const url = formatViewLink({ ...view, aspect: '65:24' })
    expect(url).toContain('frame=65:24')
    expect(parseViewLink(url)?.aspect).toBe('65:24')
    expect(formatViewLink({ ...view, aspect: 'native' })).not.toContain('frame=')
    expect(parseViewLink(formatViewLink(view))?.aspect).toBe('native')
    expect(parseViewLink(`${formatViewLink(view)}&frame=7:1`)).toBeNull()
  })

  it('handles custom sensors gracefully by converting to 35 mm full-frame equivalent', () => {
    // 18×12 mm sensor has crop factor 2.0 relative to 36×24 mm full-frame: 25 mm → 50 mm eq.
    const url = formatViewLink({
      latitude: 46.5,
      longitude: 7.9,
      eye: 1.7,
      heading: 180,
      pitch: 5,
      focal: 25,
      sensor: 'custom',
      customSensor: { width: 18, height: 12 },
      portrait: false,
      time: null
    })
    const parsed = parseViewLink(url)!
    expect(parsed).not.toBeNull()
    expect(parsed.sensor).toBe('ff')
    expect(parsed.focal).toBe(50)

    // Without custom dimensions, still falls back cleanly to ff.
    const fallbackUrl = formatViewLink({
      latitude: 46.5,
      longitude: 7.9,
      heading: 180,
      pitch: 0,
      focal: 35,
      sensor: 'custom'
    })
    expect(parseViewLink(fallbackUrl)).toMatchObject({ sensor: 'ff', focal: 35, eye: 1.7 })
  })

  it('clamps out-of-range values and normalizes headings without scientific notation', () => {
    const url = formatViewLink({
      latitude: 1e-8,
      longitude: -1e-8,
      eye: 250_000,
      heading: -45,
      pitch: 95,
      focal: 4,
      sensor: 'ff',
      time: { date: '2027-02-30', minutes: 600 }
    })
    expect(url).not.toContain('e-')
    expect(url).not.toContain('time=')
    expect(parseViewLink(url)).toEqual({
      aspect: 'native',
      latitude: 0,
      longitude: 0,
      eye: 100_000,
      heading: 315,
      pitch: 90,
      focal: 8,
      sensor: 'ff',
      portrait: false,
      time: null
    })
  })
})
