/**
 * A sound's volume over a chunk as an FFmpeg expression (chunkProcessor
 * volumeExpression): piecewise linear through its envelope points.
 */
import { describe, test, expect } from 'vitest'
import { volumeExpression } from '../../src/processor/chunkProcessor.js'

/** Evaluates the expression the way FFmpeg would at chunk time t. */
const at = (expr, t) => Function('t', 'clip', `return ${expr}`)(t, (x, a, b) => Math.min(b, Math.max(a, x)))

describe('volumeExpression', () => {
  test('follows the envelope between its points', () => {
    const e = { volumeEnvelope: [{ time: 100, volume: 1 }, { time: 102, volume: 0 }] }
    const x = volumeExpression(e, 100, 10, 0, 10)
    expect(at(x, 0)).toBeCloseTo(1, 6)
    expect(at(x, 1)).toBeCloseTo(0.5, 6)
    expect(at(x, 5)).toBeCloseTo(0, 6)
  })

  test('two points closer than its 4 decimals never divide by 0 (they were NaN samples)', () => {
    // e.g. a music fade starting under a stinger, and that stinger's duck starting a sample later
    const e = { volumeEnvelope: [{ time: 100, volume: 1 }, { time: 103.35, volume: 1 }, { time: 103.35002, volume: 0.5 }, { time: 105, volume: 0 }] }
    const x = volumeExpression(e, 100, 10, 0, 10)
    expect(x).not.toMatch(/\/0\.0000[,)]/)
    for (const t of [0, 3.35, 3.35001, 3.35002, 4, 5, 9]) expect(Number.isFinite(at(x, t))).toBe(true)
    expect(at(x, 3.4)).toBeCloseTo(0.5 - (0.5 * 0.04998) / 1.64998, 3)
  })
})
