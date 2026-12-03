/**
 * normalize: per-file gains from measured loudness. A number targets that
 * loudness; 'layer' evens files to the layer's median (stems: one gain per
 * piece, so each piece keeps its own stem balance); false leaves files alone.
 */
import { describe, test, expect } from 'vitest'
import { normalizeGains } from '../../src/engine/normalize.js'

const db = (g) => 20 * Math.log10(g)
const files = (sets) => ({
  validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
  loudness: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, l]) => l)])),
})

describe('normalize', () => {
  const plain = files({ main: [['a.ogg', -20], ['b.ogg', -30], ['c.ogg', -26], ['tick.ogg', -70]] })

  test('a number scales each file to that loudness; too-short files are left alone', () => {
    const g = normalizeGains({ normalize: -24 }, plain)
    expect(db(g('main', 'a.ogg'))).toBeCloseTo(-4, 6)
    expect(db(g('main', 'b.ogg'))).toBeCloseTo(6, 6)
    expect(g('main', 'tick.ogg')).toBe(1)
  })

  test("'layer' evens files to the layer's median, from the project default unless the layer says otherwise", () => {
    const g = normalizeGains({}, plain, 'layer') // median of -30, -26, -20 is -26
    expect(db(g('main', 'a.ogg'))).toBeCloseTo(-6, 6)
    expect(db(g('main', 'b.ogg'))).toBeCloseTo(4, 6)
    expect(db(g('main', 'c.ogg'))).toBeCloseTo(0, 6)
    expect(normalizeGains({ normalize: false }, plain, 'layer')('main', 'a.ogg')).toBe(1)
    expect(normalizeGains({}, plain, undefined)('main', 'a.ogg')).toBe(1)
  })

  test('stems: one gain per piece, so the balance between a piece’s stems is kept', () => {
    const stems = files({
      0: [['1. Quiet 01.mp3', -36], ['2. Loud 01.mp3', -20]],
      1: [['1. Quiet 02.mp3', -22], ['2. Loud 02.mp3', -16]],
      2: [['1. Quiet 03.mp3', -12], ['2. Loud 03.mp3', -10]],
    })
    const g = normalizeGains({ cycleMode: 'stems' }, stems, 'layer')
    const quiet = ['0', '1', '2'].map((s, i) => db(g(s, `1. Quiet 0${i + 1}.mp3`)))
    const loud = ['0', '1', '2'].map((s, i) => db(g(s, `2. Loud 0${i + 1}.mp3`)))
    expect(new Set(quiet.map((x) => x.toFixed(6))).size).toBe(1) // one gain for the whole piece
    expect(new Set(loud.map((x) => x.toFixed(6))).size).toBe(1)
    // pieces end up equally loud (power mean of their stems)
    const power = (ls) => 10 * Math.log10(ls.reduce((a, l) => a + 10 ** (l / 10), 0) / ls.length)
    expect(power([-36, -22, -12]) + quiet[0]).toBeCloseTo(power([-20, -16, -10]) + loud[0], 6)
  })

  test('gains are capped at +12 / -24 dB', () => {
    const g = normalizeGains({ normalize: -10 }, files({ main: [['quiet.ogg', -50], ['hot.ogg', 0]] }))
    expect(db(g('main', 'quiet.ogg'))).toBeCloseTo(12, 6)
    expect(db(g('main', 'hot.ogg'))).toBeCloseTo(-10, 6)
  })
})
