/**
 * Friendly-name renames before the new Studio (R3, R7, R11) and the single
 * pickWeight rule (R6). The engine's own field names are unchanged.
 */
import { describe, test, expect } from 'vitest'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { createDirector } from '../../src/director/stateless.js'
import { normalizeLayers } from '../../src/engine/soundscape.js'

const base = { folder: 'x', sets: { a: { files: ['a'] } } }

describe('renamed fields', () => {
  test('hold: file, set, or both', () => {
    expect(compileLayer({ ...base, hold: 'file' })).toMatchObject({ holdFile: true })
    expect(compileLayer({ ...base, hold: 'set' })).toMatchObject({ holdSet: true })
    const both = compileLayer({ ...base, hold: ['set', 'file'] })
    expect([both.holdFile, both.holdSet]).toEqual([true, true])
    expect(decompileLayer(both).hold).toEqual(['set', 'file'])
  })

  test('position maps to the engine directionality', () => {
    for (const [p, d] of [['centre', 'none'], ['per-appearance', 'shared'], ['per-sound', 'unique']]) {
      expect(compileLayer({ ...base, position: p }).directionality).toBe(d)
      expect(decompileLayer(compileLayer({ ...base, position: p })).position).toBe(p)
    }
  })

  test('intensityRange gives the same mapping as follow / restIntensity', () => {
    const l = compileLayer({ ...base, intensityRange: [0.3, 1.4] })
    const at = (g) => l.restIntensity + l.follow * (g - l.restIntensity)
    expect(at(0)).toBeCloseTo(0.3, 9)
    expect(at(2)).toBeCloseTo(1.4, 9)
    expect(decompileLayer(l).intensityRange).toEqual([0.3, 1.4])
    expect(compileLayer({ ...base, intensityRange: [0, 2] })).toMatchObject({ follow: 1 })
  })
})

describe('pickWeight (one rule)', () => {
  const share = (w) => {
    const layers = normalizeLayers({
      x: { sets: { a: 'a' }, pickWeight: w, intensity: { 0: {} } },
      ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`o${i}`, { sets: { a: 'a' }, intensity: { 0: {} } }])),
    })
    const d = createDirector(layers, { mode: 'v2', maxLayers: 1, minDuration: 60, maxDuration: 60 }, 'share')
    const acts = d.activationsInRange(0, 600 * 3600)
    const mine = acts.filter((a) => a.layer === 'x').reduce((s, a) => s + (a.retirement - a.activationTime), 0)
    return mine / acts.reduce((s, a) => s + (a.retirement - a.activationTime), 0)
  }

  test('a fraction above 1 now counts: 1.4 gets more turns than 1 and fewer than 2', () => {
    const [one, onePointFour, two] = [share(1), share(1.4), share(2)]
    expect(onePointFour).toBeGreaterThan(one * 1.15)
    expect(onePointFour).toBeLessThan(two)
  })

  test('below 1 it stays a chance per round', () => {
    expect(share(0.25)).toBeLessThan(share(1) * 0.5)
  })
})
