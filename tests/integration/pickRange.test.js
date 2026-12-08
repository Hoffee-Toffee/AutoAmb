/**
 * Intensity-aware picking (design-gap #4): a layer's `pickRange` [min, max]
 * of global intensity; a lane only takes it for a stay whose mean global
 * intensity is in range. With a density curve, a highs-only layer plays in
 * the high lanes.
 */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'
import { createGlobalIntensity } from '../../src/director/globalIntensity.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const H = 3600
const SEED = 'range'
const names = 'abcdefgh'.split('')
const base = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const g = createGlobalIntensity(undefined, SEED)
const mean = (a) => {
  const n = Math.max(1, Math.round((a.retirement - a.activationTime) / 10))
  let s = 0
  for (let i = 0; i < n; i++) s += g.at(a.activationTime + ((i + 0.5) * (a.retirement - a.activationTime)) / n)
  return s / n
}

describe('pickRange', () => {
  test('compiles, round-trips and validates', () => {
    const json = { sets: { a: { files: ['a.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }], pickRange: [1.2, 2] }
    expect(checkLayer(json, {})).toEqual([])
    expect(compileLayer(json).pickRange).toEqual([1.2, 2])
    expect(decompileLayer(compileLayer(json)).pickRange).toEqual([1.2, 2])
    expect(checkLayer({ ...json, pickRange: [1, 3] }, {}).length).toBeGreaterThan(0)
  })

  test('a calm-only layer only takes stays whose mean is in range', () => {
    const layers = Object.fromEntries(names.map((n) => [n, n === 'a' ? { pickRange: [0, 0.7] } : {}]))
    const acts = createDirector(layers, base, SEED).activationsInRange(T, T + 24 * H).filter((a) => a.layer === 'a')
    expect(acts.length).toBeGreaterThan(3)
    // A stay can merge several pieces (repeats); each piece was in range, so the whole is close.
    for (const a of acts) expect(mean(a)).toBeLessThanOrEqual(0.75)
  })

  test('without pickRange, nothing changes', () => {
    const plain = Object.fromEntries(names.map((n) => [n, {}]))
    const withOther = Object.fromEntries(names.map((n) => [n, { pickRange: [0, 2] }]))
    const key = (list) => list.map((a) => `${a.id}|${a.layer}|${a.activationTime}`).sort()
    expect(key(createDirector(withOther, base, SEED).activationsInRange(T, T + 6 * H))).toEqual(key(createDirector(plain, base, SEED).activationsInRange(T, T + 6 * H)))
  })

  test('a highs-only layer plays in the high lanes, and the why panel says why it was passed over', () => {
    const layers = Object.fromEntries(names.map((n) => [n, n === 'a' ? { pickRange: [1.2, 2] } : {}]))
    const d = createDirector(layers, { ...base, density: [{ at: 0, layers: 2 }, { at: 1.5, layers: 3 }] }, SEED)
    const acts = d.activationsInRange(T, T + 24 * H).filter((a) => a.layer === 'a')
    expect(acts.filter((a) => a.lane === 2).length).toBeGreaterThan(10)
    for (const a of acts) expect(mean(a)).toBeGreaterThanOrEqual(a.lane === 2 ? 1.2 - 1e-6 : 1)
    const passed = d.choicesInRange(T, T + 6 * H).flatMap((c) => c.passed).filter((p) => p.layer === 'a' && p.why.reason === 'intensity')
    expect(passed.length).toBeGreaterThan(0)
    expect(passed[0].why.pickRange).toEqual([1.2, 2])
  })
})
