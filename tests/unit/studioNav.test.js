/**
 * The Studio's addresses (studio/src/state/nav.ts): a place, layer, set and file
 * survive a round trip through the address, old places land in the Soundscape,
 * and going somewhere clears what no longer applies.
 */
import { describe, test, expect } from 'vitest'
import { parseWhere, addressOf, crumbs, useNav } from '../../studio/src/state/nav.ts'

describe('studio addresses', () => {
  test('a place, layer, set and file round trip', () => {
    const w = { place: 'layer', layer: 'birds', set: 'dawn chorus', file: 'xc/bell bird.mp3' }
    expect(parseWhere(addressOf(w))).toEqual(w)
  })

  test('other things in the address are kept', () => {
    const a = addressOf({ place: 'soundscape', layer: null, set: null, file: null }, '?view=forecast&set=old')
    const q = new URLSearchParams(a)
    expect(q.get('view')).toBe('forecast')
    expect(q.get('set')).toBeNull()
  })

  test('old places land in the Soundscape', () => {
    for (const p of ['listen', 'rules', 'streams']) expect(parseWhere(`?place=${p}`).place).toBe('soundscape')
  })

  test('with no place, the fallback is used', () => {
    expect(parseWhere('', { place: 'library', layer: 'rain' })).toEqual({ place: 'library', layer: 'rain', set: null, file: null })
  })

  test('a new layer clears the set and file unless given', () => {
    const { go } = useNav.getState()
    go({ place: 'layer', layer: 'a', set: 'main', file: 'x.wav' })
    expect(useNav.getState()).toMatchObject({ layer: 'a', set: 'main', file: 'x.wav' })
    go({ layer: 'b' })
    expect(useNav.getState()).toMatchObject({ layer: 'b', set: null, file: null })
    go({ set: 'main', file: 'y.wav' })
    // a new layer whose set has the same name as the last one's
    go({ layer: 'c', set: 'main' })
    expect(useNav.getState()).toMatchObject({ layer: 'c', set: 'main', file: null })
  })

  test('another place closes the file unless one is given', () => {
    const { go } = useNav.getState()
    go({ place: 'layer', layer: 'a', set: 'main', file: 'x.wav' })
    go({ place: 'library' })
    expect(useNav.getState()).toMatchObject({ place: 'library', layer: 'a', file: null })
    go({ place: 'layer', file: 'x.wav' })
    expect(useNav.getState()).toMatchObject({ place: 'layer', set: 'main', file: 'x.wav' })
  })

  test('breadcrumbs name each step', () => {
    expect(crumbs({ place: 'layer', layer: 'birds', set: 'dawn', file: 'a/b.wav' }).map((c) => c.label)).toEqual(['Layers', 'birds', 'dawn', 'b.wav'])
  })
})
