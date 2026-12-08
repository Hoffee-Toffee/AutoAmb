/**
 * Stem-level starting points (Studio "Start from" on a stems layer): how many
 * stems play at a time (a sliding window), and a shape. Any number of stems.
 */
import { describe, test, expect } from 'vitest'
import { stemPreset, mostAtOnce, PEAK } from '../../studio/src/model/stems.ts'
import { compileLayer, STEM_BUILD } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const heard = (rows) => rows.map((r) => r.levels.map((v, j) => (v > 0 ? j + 1 : 0)).filter(Boolean).join('+'))

describe('stemPreset', () => {
  test('2 of 4 at a time: 1, 1+2, 2+3, 3+4', () => {
    const rows = stemPreset(4, 2, 'build')
    expect(heard(rows)).toEqual(['1', '1+2', '2+3', '3+4'])
    expect(rows.map((r) => r.at)).toEqual([0, 0.6, 1.2, 1.8])
    expect(mostAtOnce(rows)).toBe(2)
  })

  test('all at a time: the plain build, close to the shared build', () => {
    const rows = stemPreset(4, 4, 'build')
    expect(heard(rows)).toEqual(['1', '1+2', '1+2+3', '1+2+3+4'])
    rows.forEach((r) => r.levels.forEach((v, j) => expect(Math.abs(v - (STEM_BUILD[r.at][`${j}_volume`] ?? 0))).toBeLessThanOrEqual(0.1 + 1e-9)))
  })

  test('one at a time, and other stem counts', () => {
    expect(heard(stemPreset(4, 1, 'even'))).toEqual(['1', '2', '3', '4'])
    const six = stemPreset(6, 3, 'build')
    expect(heard(six)).toEqual(['1', '1+2', '1+2+3', '2+3+4', '3+4+5', '4+5+6'])
    expect(six.at(-1).at).toBe(PEAK)
    expect(stemPreset(1, 1, 'build')).toEqual([{ at: 0, levels: [0.5] }])
  })

  test('base dips: the newest stem leads and the earlier ones step down', () => {
    const last = stemPreset(4, 4, 'dip').at(-1).levels
    expect(last[3]).toBeGreaterThan(last[2])
    expect(last[2]).toBeGreaterThan(last[1])
  })

  test('out-of-range counts are clamped', () => {
    expect(heard(stemPreset(3, 9, 'build'))).toEqual(['1', '1+2', '1+2+3'])
    expect(heard(stemPreset(3, 0, 'build'))).toEqual(['1', '2', '3'])
  })
})

describe('stems layers with other stem counts', () => {
  const sets = { pad: { files: ['p.ogg'] }, bass: { files: ['b.ogg'] }, lead: { files: ['l.ogg'] } }

  test('levels go to the stem sets in order, by name', () => {
    const json = { preset: 'stems', sets, stemLevels: stemPreset(3, 3, 'build') }
    expect(checkLayer(json, {})).toEqual([])
    const c = compileLayer(json)
    expect(c.intensity[0]).toMatchObject({ pad_volume: 0.5, bass_volume: 0, lead_volume: 0 })
    expect(c.intensity[PEAK].lead_volume).toBeGreaterThan(0)
  })

  test("a four-stem layer's numbered sets compile as before", () => {
    const json = { preset: 'stems', stemFiles: 'Piece {n}.ogg', stemLevels: [{ at: 0, levels: [0.5, 0, 0, 0] }] }
    expect(compileLayer(json).intensity[0]).toEqual({ '0_volume': 0.5, '1_volume': 0, '2_volume': 0, '3_volume': 0 })
  })
})
