/**
 * The audits' automatic checks (src/project/auditChecks.js) on synthetic
 * measurements: each warning fires past its threshold and not before.
 */
import { describe, test, expect } from 'vitest'
import { checkLayer, layerLevels, defaultReference, countByKind, THRESHOLDS } from '../../src/project/auditChecks.js'

/** A file's facts: a plain, well-behaved file unless overridden. */
const file = (o = {}) => ({
  path: 'lib/a.ogg', duration: 2, loudness: -20, evenDb: 0, gainDb: 0, capped: false, volumes: [0.5, 0.5, 0.5],
  peakDb: -20, medianDb: -24, startDb: -40, endDb: -60, nearEndDb: -50, head: 0, tail: 0, fadeIn: 0, fadeOut: 0, loops: false, crossfade: 0,
  ...o,
})
const layer = (name, sets, o = {}) => ({ name, tags: ['necro'], published: true, master: 1, sets, levels: layerLevels(sets, 1), ...o })
const kinds = (ws) => ws.map((w) => w.kind)

describe('audit checks: levels', () => {
  test('a layer\'s level: median file as played plus its set volume, per energy; silent where no set plays', () => {
    const lv = layerLevels({ a: [file({ loudness: -20, volumes: [0, 1, 0.5] }), file({ loudness: -22, volumes: [0, 1, 0.5] }), file({ loudness: -30, volumes: [0, 1, 0.5] })] })
    expect(lv[0]).toBeNull()
    expect(lv[1]).toBeCloseTo(-22, 1)
    expect(lv[2]).toBeCloseTo(-22 - 6.02, 1)
    // Two sets: one sound at a time (power mean), or stems playing together (summed, +3 dB).
    const two = { a: [file({ volumes: [1, 1, 1] })], b: [file({ volumes: [1, 1, 1] })] }
    expect(layerLevels(two)[1]).toBeCloseTo(-20, 1)
    expect(layerLevels(two, 1, { sum: true })[1]).toBeCloseTo(-17, 0)
  })

  test('a layer far under its tag\'s median and reference may be too quiet; within the threshold it is fine', () => {
    const others = ['b', 'c', 'd'].map((n, i) => layer(n, { s: [file({ loudness: -20 - i })] }))
    const quiet = layer('q', { s: [file({ loudness: -30 })] })
    const ws = checkLayer(quiet, { layers: [...others, quiet] })
    const level = ws.filter((w) => w.kind === 'level')
    expect(level).toHaveLength(3) // energy 0, 1, 2
    expect(level[0].text).toMatch(/under the necro median.*may be too quiet/)
    expect(level[0].clip).toBe('level:0:layer')
    const near = layer('n', { s: [file({ loudness: -21 - THRESHOLDS.levelLu + 0.5 })] })
    expect(kinds(checkLayer(near, { layers: [...others, near] }))).not.toContain('level')
  })

  test('the default reference is the tag\'s layer closest to its median; a chosen one is used instead', () => {
    const ls = [layer('a', { s: [file({ loudness: -10 })] }), layer('b', { s: [file({ loudness: -20 })] }), layer('c', { s: [file({ loudness: -26 })] })]
    expect(defaultReference('necro', ls)).toBe('b')
    const loud = layer('x', { s: [file({ loudness: -15 })] })
    // Against b (−20, 5 LU) it warns; against a (−10, 5 LU the other way) too, as louder vs quieter.
    expect(checkLayer(loud, { layers: ls }).find((w) => w.kind === 'level').text).toMatch(/above b \(reference/)
    expect(checkLayer(loud, { layers: ls, references: { necro: 'a' } }).find((w) => w.kind === 'level').text).toMatch(/under a \(reference/)
  })

  test('a layer getting quieter as energy rises', () => {
    const l = layer('br', { s: [file({ volumes: [1, 0.8, 0.5] })] }, { tags: [] })
    expect(checkLayer(l).map((w) => w.text).join()).toMatch(/quieter as energy rises/)
    expect(kinds(checkLayer(layer('ok', { s: [file({ volumes: [0.5, 0.8, 1] })] }, { tags: [] })))).toEqual([])
  })

  test('peaks near the limiter, as played at the set\'s loudest', () => {
    const hot = layer('h', { s: [file({ peakDb: -6, volumes: [1, 1, 1] })] }, { tags: [] })
    const w = checkLayer(hot)
    expect(w.map((x) => x.text).join()).toMatch(/may hit the limiter/)
    expect(w[0].clip).toBe('even:s:lib/a.ogg')
    expect(checkLayer(layer('c', { s: [file({ peakDb: -6, volumes: [0.25, 0.25, 0.25] })] }, { tags: [] }))).toEqual([])
  })
})

describe('audit checks: set evenness', () => {
  const set = (...fs) => ({ s: fs.map((f, i) => file({ path: `lib/${i}.ogg`, ...f })) })
  test('a file 4+ LU off its set as played', () => {
    const ws = checkLayer(layer('l', set({ loudness: -20 }, { loudness: -20.5 }, { loudness: -25 })), { layers: [] })
    expect(ws.filter((w) => w.kind === 'evenness').map((w) => w.file)).toEqual(['lib/2.ogg'])
    expect(ws[0].text).toMatch(/4\.5 LU quieter than its set/)
    // Its own volume counts: turned up 5 dB, it's even.
    expect(checkLayer(layer('l', set({ loudness: -20 }, { loudness: -20.5 }, { loudness: -25, gainDb: 5 })), { layers: [] })).toEqual([])
  })

  test('too short to measure, gain at the cap, peaky', () => {
    const ws = checkLayer(layer('l', set({ loudness: null }, { capped: true, evenDb: 12 }, {}, { peakDb: -20 + THRESHOLDS.peakyDb })), { layers: [] })
    const t = ws.map((w) => w.text).join('\n')
    expect(t).toMatch(/0\.ogg is too short .*never evened/)
    expect(t).toMatch(/1\.ogg: its evening gain is at the cap \(\+12 dB\)/)
    expect(t).toMatch(/3\.ogg is peaky/)
    expect(countByKind(ws)).toEqual({ evenness: 3 })
  })
})

describe('audit checks: ends and joins', () => {
  test('a file still near full level 0.1 s before its end, with no fade-out, is cut off; a fade covers it', () => {
    const cut = layer('l', { s: [file({ nearEndDb: -26 })] }, { tags: [] })
    const w = checkLayer(cut)
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ kind: 'ends', clip: 'ends:s:lib/a.ogg', set: 's', file: 'lib/a.ogg' })
    expect(checkLayer(layer('l', { s: [file({ nearEndDb: -26, fadeOut: 0.1 })] }, { tags: [] }))).toEqual([])
    expect(checkLayer(layer('l', { s: [file({ nearEndDb: -24 - THRESHOLDS.cutDb - 1 })] }, { tags: [] }))).toEqual([])
  })

  test('hard starts only on long files', () => {
    expect(checkLayer(layer('l', { s: [file({ startDb: -24, duration: 10 })] }, { tags: [] }))).toEqual([])
    expect(checkLayer(layer('l', { s: [file({ startDb: -24, duration: 40 })] }, { tags: [] }))[0].text).toMatch(/hard start/)
    expect(checkLayer(layer('l', { s: [file({ startDb: -24, duration: 40, fadeIn: 1 })] }, { tags: [] }))).toEqual([])
  })

  test('loop seams that dip (quiet ends outlasting the crossfade) or jump in level, only where the layer loops', () => {
    const dip = file({ loops: true, head: 0.4, tail: 4.4, crossfade: 0.05, fadeIn: 0.05, fadeOut: 0.05 })
    const w = checkLayer(layer('m', { s: [dip] }, { tags: [] }))
    expect(w.map((x) => x.kind)).toEqual(['joins'])
    expect(w[0].text).toMatch(/dips for about 4\.8 s/)
    expect(checkLayer(layer('m', { s: [{ ...dip, crossfade: 4.8 }] }, { tags: [] }))).toEqual([])
    expect(checkLayer(layer('m', { s: [{ ...dip, loops: false }] }, { tags: [] }))).toEqual([])
    const jump = file({ loops: true, startDb: -60, endDb: -30, fadeOut: 0.05 })
    expect(checkLayer(layer('m', { s: [jump] }, { tags: [] }))[0].text).toMatch(/jumps 30\.0 dB at its loop join/)
  })
})
