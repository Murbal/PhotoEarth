import { describe, expect, it } from 'vitest'
import { isViewLink, parseViewLink } from '@shared/viewLink'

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
})
