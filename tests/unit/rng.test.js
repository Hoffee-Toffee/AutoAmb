import { describe, test, expect, beforeEach } from 'vitest'
import { seedRng, resetRng, random } from '../../src/utils/rng.js'

describe('rng', () => {
  beforeEach(() => resetRng())

  test('random() returns values in [0, 1)', () => {
    for (let i = 0; i < 100; i++) {
      const v = random()
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }
  })

  test('seeded sequence is deterministic', () => {
    seedRng('test-seed-001')
    const a = [random(), random(), random()]

    seedRng('test-seed-001')
    const b = [random(), random(), random()]

    expect(a).toEqual(b)
  })

  test('different seeds produce different sequences', () => {
    seedRng('seed-A')
    const a = random()

    seedRng('seed-B')
    const b = random()

    expect(a).not.toBe(b)
  })

  test('resetRng restores non-deterministic mode', () => {
    seedRng('fixed')
    const seeded = random()

    resetRng()
    // After reset, Math.random() is used — just ensure no crash and returns [0,1)
    const v = random()
    expect(v).toBeGreaterThanOrEqual(0)
    expect(v).toBeLessThan(1)
  })
})
