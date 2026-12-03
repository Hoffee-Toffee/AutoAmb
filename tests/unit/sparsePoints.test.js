/**
 * Sparse intensity points (E1) and set level as a trim (E16): each value is
 * its own track; a point that doesn't define a value doesn't reset it.
 */
import { describe, test, expect } from 'vitest'
import { valueAt, volumeAt, weightAt } from '../../src/utils/intensity.js'
import { compileLayer } from '../../src/project/compile.js'

const layer = (points, extra = {}) => compileLayer({ folder: 'x', sets: { a: { files: ['a'] }, b: { files: ['b'] } }, intensity: points, ...extra })

describe('sparse points', () => {
  test('a value blends between the points that define it, and holds past the ends', () => {
    const l = layer([
      { at: 0, volume: 0.2, spacing: 10 },
      { at: 1, volume: 0.6 }, // no spacing here
      { at: 2, volume: 1, spacing: 2 },
    ])
    expect(1 / valueAt(l, 'a', 'frequency', 1)).toBeCloseTo(1 / (0.5 * (1 / 10) + 0.5 * (1 / 2)), 9) // blended (as a rate), not reset
    expect(volumeAt(l, 'a', 0.5)).toBeCloseTo(0.4, 9)
    expect(volumeAt(l, 'a', -1)).toBeCloseTo(0.2, 9)
    expect(volumeAt(l, 'a', 3)).toBeCloseTo(1, 9)
  })

  test('a point without a volume does not jump to full volume', () => {
    const l = layer([{ at: 0, volume: 0.3 }, { at: 1, spacing: 5 }, { at: 2, volume: 0.5 }])
    expect(volumeAt(l, 'a', 1)).toBeCloseTo(0.4, 9)
  })

  test('which sets are on carries forward from the last point that says so', () => {
    const l = layer([{ at: 0, volume: 1, on: ['a'] }, { at: 1, volume: 1 }, { at: 1.5, volume: 1, on: ['a', 'b'] }])
    expect(weightAt(l, 'b', 1.2)).toBe(0) // the point at 1 doesn't switch b on
    expect(weightAt(l, 'b', 1.6)).toBe(1)
    expect(weightAt(l, 'a', 1.2)).toBe(1)
  })

  test('with no points, values come from the set, then the layer', () => {
    const l = compileLayer({ folder: 'x', volume: 0.5, spacing: 4, sets: { a: { files: ['a'], spacing: 2, volume: 0.5 } } })
    expect(1 / valueAt(l, 'a', 'frequency', 1)).toBeCloseTo(2, 9)
    expect(volumeAt(l, 'a', 1)).toBeCloseTo(0.25, 9)
  })
})

describe('set level is a trim (E16)', () => {
  test('a set level at a point multiplies the layer curve instead of replacing it', () => {
    const l = layer([{ at: 0, volume: 0.8 }, { at: 2, volume: 0.4, sets: { b: { volume: 0.5 } } }])
    expect(volumeAt(l, 'a', 2)).toBeCloseTo(0.4, 9)
    expect(volumeAt(l, 'b', 2)).toBeCloseTo(0.2, 9) // 0.4 × 0.5
    expect(volumeAt(l, 'b', 0)).toBeCloseTo(0.4, 9) // the trim holds below its only point: 0.8 × 0.5
  })
})
