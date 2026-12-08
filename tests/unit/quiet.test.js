/**
 * Quiet regions and built-in fades (FILES-SPEC.md sections 2 and 5): pure
 * maths over a file's level envelope (dBFS per 50 ms frame).
 */
import { describe, test, expect } from 'vitest'
import { levelEnvelope, medianLevel, quietRegions, builtInFades, autoCrossfade, crossfadeSeconds, usesAutoCrossfade, FLOOR } from '../../src/utils/quiet.js'
import { seamPlan } from '../../src/utils/seam.js'

/** An envelope from runs of [seconds, dB] at 50 ms frames. */
function env(...runs) {
  const levels = runs.flatMap(([s, db]) => Array(Math.round(s / 0.05)).fill(db))
  return { frame: 0.05, duration: levels.length * 0.05, median: medianLevel(levels), levels }
}

describe('quietRegions', () => {
  // 2 s quiet, 5 s loud, 0.5 s gap, 5 s loud, 3 s quiet: median -10.
  const e = env([2, -40], [5, -10], [0.5, -40], [5, -10], [3, -40])

  test('stretches under median − 12 dB for at least 1 s, in seconds', () => {
    expect(e.median).toBe(-10)
    expect(quietRegions(e)).toEqual([[0, 2], [12.5, 15.5]])
  })

  test('a shorter minimum keeps short gaps (as between words)', () => {
    expect(quietRegions(e, { minLength: 0.5 })).toEqual([[0, 2], [7, 7.5], [12.5, 15.5]])
  })

  test('the threshold is relative to the file’s median, or an absolute level', () => {
    expect(quietRegions(e, { thresholdDb: 40 })).toEqual([])
    expect(quietRegions(e, { level: -5 })).toEqual([[0, 15.5]])
    expect(quietRegions(e, { level: -50 })).toEqual([])
  })

  test('loops: a quiet stretch across the seam is one region, its end past the length', () => {
    // Without loops the 3 s tail and 2 s head are two regions; with loops, one of 5 s.
    expect(quietRegions(e, { loops: true })).toEqual([[12.5, 17.5]])
    // Each end alone is under the minimum, together over it.
    const short = env([0.6, -40], [5, -10], [0.6, -40])
    expect(quietRegions(short)).toEqual([])
    expect(quietRegions(short, { loops: true })).toEqual([[5.6, 6.8]])
  })

  test('loops: a file loud at either end has nothing to join; a quiet file is one region', () => {
    const loudEnd = env([2, -40], [5, -10])
    expect(quietRegions(loudEnd, { loops: true })).toEqual(quietRegions(loudEnd))
    const silent = env([3, -80])
    expect(quietRegions(silent, { level: -60, loops: true })).toEqual([[0, 3]])
  })

  test('a short last frame ends the region at the file’s length', () => {
    const e2 = { frame: 0.05, duration: 2.03, median: -10, levels: [...Array(20).fill(-10), ...Array(21).fill(-40)] }
    expect(quietRegions(e2)).toEqual([[1, 2.03]])
  })
})

describe('built-in fades and the auto crossfade', () => {
  test('head and tail: the quieter ends, under the same threshold', () => {
    const e = env([1.5, -30], [10, -10], [0.5, -25], [10, -10], [2.25, -40])
    expect(builtInFades(e)).toEqual({ head: 1.5, tail: 2.25 })
    expect(builtInFades(env([10, -10]))).toEqual({ head: 0, tail: 0 })
    expect(builtInFades(env([2, -80]))).toEqual({ head: 0, tail: 0 }) // even: nothing quieter than its body
    expect(builtInFades(env([2, -80]), { level: -60 })).toEqual({ head: 2, tail: 0 }) // quiet throughout
  })

  test('auto crossfade is head + tail, capped at half the file', () => {
    expect(autoCrossfade([1.5, 2.25])).toBe(3.75)
    expect(autoCrossfade([3, 3], 10)).toBe(5)
    expect(autoCrossfade(undefined)).toBe(0)
  })

  test('crossfadeSeconds: a number as set; "auto" from the file’s own fades (set over layer)', () => {
    const layer = { crossfade: 'auto', fileFades: { a: [[1, 2], [0.5, 0]] }, b_crossfade: 4 }
    expect(crossfadeSeconds(layer, 'a', 0)).toBe(3)
    expect(crossfadeSeconds(layer, 'a', 1)).toBe(0.5)
    expect(crossfadeSeconds(layer, 'b', 0)).toBe(4)
    expect(crossfadeSeconds({ crossfade: 'auto' }, 'a', 0)).toBe(0) // not measured
    expect(crossfadeSeconds({ crossfade: 2 }, 'a', 0)).toBe(2)
    expect(crossfadeSeconds({}, 'a', 0)).toBeUndefined()
    expect(usesAutoCrossfade({ a_crossfade: 'auto' })).toBe(true)
    expect(usesAutoCrossfade({ crossfade: 3, epochCrossfade: 20 })).toBe(false)
  })
})

describe('levelEnvelope', () => {
  test('RMS dBFS per 50 ms, silence at the floor, the last frame short', () => {
    const rate = 1000
    const x = new Float32Array(2030)
    for (let i = 0; i < 1500; i++) x[i] = i % 2 ? 0.5 : -0.5 // -6 dBFS
    const e = levelEnvelope(x, rate)
    expect(e.levels.length).toBe(41)
    expect(e.levels[0]).toBeCloseTo(-6, 1)
    expect(e.median).toBeCloseTo(-6, 1)
    expect(e.levels.at(-1)).toBe(FLOOR)
    expect(e.duration).toBeCloseTo(2.03)
    expect(quietRegions(e, { minLength: 0.5 })).toEqual([[1.5, 2.03]])
  })
})

describe('the seam', () => {
  test('plain: the last 2 s then the first 2 s; with a crossfade, the start comes in that much early', () => {
    expect(seamPlan(30)).toMatchObject({ endPart: 2, startPart: 2, startsAt: 2, join: 2, length: 4, fadeIn: 0, fadeOut: 0 })
    expect(seamPlan(30, { crossfade: 3, fadeIn: 1, fadeOut: 2 })).toMatchObject({ endPart: 5, startsAt: 2, join: 3.5, length: 7, fadeIn: 1, fadeOut: 2 })
    expect(seamPlan(3, { crossfade: 2 })).toMatchObject({ crossfade: 1.5, endPart: 3, startsAt: 1.5 })
  })
})

import { fallingInto } from '../../src/utils/quiet.js'
describe('fallingInto', () => {
  test('walks back over the fall into a quiet point', () => {
    const levels = [...Array(40).fill(-10), -12, -15, -20, -25, -30, -40, ...Array(20).fill(-60)]
    const env = { frame: 0.05, duration: levels.length * 0.05, median: -10, levels }
    expect(fallingInto(env, 45 * 0.05)).toBeCloseTo(39 * 0.05, 6)
  })
})
