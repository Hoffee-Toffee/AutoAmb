// The bar's rotating text: transitions, gaps, and the bar font (2026-12-09).
import { describe, expect, test } from 'vitest'
import { textFilters, resolveFont, assetsFor, ASSETS } from '../../src/stream/loop.js'
import { checkStreamConfig, fontName, findFont } from '../../src/stream/config.js'

const base = { loop: 120, fps: 30, size: [1920, 1080], files: ['a.txt', 'b.txt', 'c.txt'] }
const lines = ['one', 'two', 'three']

describe('rotating bar text', () => {
  test('each line takes its transition in, the line, its transition out, then the gap', () => {
    const { filters } = textFilters({ mode: 'rotate', lines, hold: 28, fade: 1, gap: 10 }, base)
    // slot = 1 + 28 + 1 + 10 = 40 s = 1200 frames, cycle 3600; line 2 shows frames 1200..2099 (30 s)
    expect(filters[1]).toContain('between(mod(n,3600),1200,2099)')
    expect(filters[0]).toContain('alpha=')
    // a cut takes no time: the line is all of its 30 s
    const cut = textFilters({ mode: 'rotate', lines, hold: 30, gap: 10, transition: 'cut' }, base).filters[1]
    expect(cut).toContain('between(mod(n,3600),1200,2099)')
  })
  test('cut has no alpha; slide moves y with the transition', () => {
    const cut = textFilters({ mode: 'rotate', lines, hold: 40, transition: 'cut' }, base).filters[0]
    expect(cut).not.toContain('alpha=')
    const slide = textFilters({ mode: 'rotate', lines, hold: 38, transition: 'slide', fade: 1 }, base).filters[0]
    expect(slide).toMatch(/:y='\(h-\(ascent-descent\)\)\/2\+\d+\*\(1-clip/)
    expect(slide).toContain('/30,0,1)') // 1 s at 30 fps
    expect(slide.match(/:y=/g)).toHaveLength(1)
  })
  test('lines × (transition + line + transition + gap) must divide the loop, with line lengths that fit', () => {
    // 3 × (0.6 + 30 + 0.6 + 5) = 108.6 s: no; the fix offers lines of 33.8 s (3 × 40 s)
    const config = { visuals: { loop: 120, layers: [], bar: { text: { mode: 'rotate', lines, hold: 30, gap: 5 } } }, streams: { main: {} } }
    const bad = checkStreamConfig(config, {}).find((x) => x.level === 'error')
    expect(bad.message).toContain('0.6 + 30 + 0.6 + gap 5')
    expect(bad.message).toMatch(/each line .*33\.8 s/)
    config.visuals.bar.text.hold = 33.8
    expect(checkStreamConfig(config, {}).filter((x) => x.level === 'error')).toEqual([])
  })
})

describe('bar font', () => {
  test('the bundled font when none is named; null for a missing one, with a warning', () => {
    expect(resolveFont(undefined)).toBe(ASSETS.font)
    expect(resolveFont('no-such-font.ttf', null)).toBeNull()
    expect(assetsFor({ bar: { font: 'no-such-font.ttf' } }, null).font).toBe(ASSETS.font)
    const p = checkStreamConfig({ visuals: { loop: 120, layers: [], bar: { font: 'no-such-font.ttf' } }, streams: { main: {} } }, {})
    expect(p.some((x) => x.where === 'visuals.bar.font' && x.level === 'warning')).toBe(true)
  })
  test('finds fonts in assets/fonts and reads their names', () => {
    const f = findFont('DejaVuSans-Bold.ttf', null)
    expect(f).toBe(ASSETS.font)
    expect(fontName(f)).toBe('DejaVu Sans Bold')
  })
})
