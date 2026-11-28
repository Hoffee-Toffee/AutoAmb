import { describe, test, expect, beforeEach } from 'vitest'
import { seedRng, resetRng } from '../../src/utils/rng.js'
import {
  poissonRandom,
  gaussianClamp,
  randomNormal,
} from '../../src/utils/math.js'

describe('poissonRandom', () => {
  beforeEach(() => seedRng('math-test'))

  test('returns 0 for lambda <= 0', () => {
    expect(poissonRandom(0)).toBe(0)
    expect(poissonRandom(-1)).toBe(0)
  })

  test('mean of samples approximates lambda (within ±1.5)', () => {
    seedRng('poisson-mean')
    const samples = Array.from({ length: 5000 }, () => poissonRandom(3))
    const mean = samples.reduce((s, v) => s + v, 0) / samples.length
    expect(mean).toBeGreaterThan(1.5) // must be positive and in the right ballpark
    expect(mean).toBeLessThan(4.5) // not wildly off
  })

  test('returns non-negative integers', () => {
    for (let i = 0; i < 100; i++) {
      const v = poissonRandom(2)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(Number.isInteger(v)).toBe(true)
    }
  })
})

describe('gaussianClamp', () => {
  beforeEach(() => seedRng('gauss-test'))

  test('output is clamped to [0, 1]', () => {
    for (let i = 0; i < 500; i++) {
      const v = gaussianClamp(0.5, 0.2)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  test('mean of samples is near the provided mean', () => {
    seedRng('gauss-mean')
    const samples = Array.from({ length: 2000 }, () => gaussianClamp(0.5, 0.1))
    const mean = samples.reduce((s, v) => s + v, 0) / samples.length
    expect(mean).toBeCloseTo(0.5, 1)
  })
})

describe('randomNormal', () => {
  beforeEach(() => seedRng('normal-test'))

  test('output is within [-7, 7]', () => {
    for (let i = 0; i < 500; i++) {
      const v = randomNormal()
      expect(v).toBeGreaterThanOrEqual(-7)
      expect(v).toBeLessThanOrEqual(7)
    }
  })

  test('mean is close to 0', () => {
    seedRng('normal-mean')
    const samples = Array.from({ length: 2000 }, () => randomNormal())
    const mean = samples.reduce((s, v) => s + v, 0) / samples.length
    expect(mean).toBeCloseTo(0, 0)
  })
})
