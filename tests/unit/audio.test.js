import { describe, test, expect, beforeEach } from 'vitest'
import { seedRng, resetRng } from '../../src/utils/rng.js'
import {
  normalizeSets,
  weightedRandomFile,
  selectFile,
} from '../../src/utils/audio.js'

describe('normalizeSets', () => {
  test('string → { main: [string] }', () => {
    expect(normalizeSets('foo.wav')).toEqual({ main: ['foo.wav'] })
  })

  test('array → { main: array }', () => {
    expect(normalizeSets(['a.wav', 'b.wav'])).toEqual({
      main: ['a.wav', 'b.wav'],
    })
  })

  test('object with string values → { key: [string] }', () => {
    expect(normalizeSets({ a: 'x.wav', b: 'y.wav' })).toEqual({
      a: ['x.wav'],
      b: ['y.wav'],
    })
  })

  test('object with array values is unchanged', () => {
    const input = { a: ['x.wav', 'y.wav'] }
    expect(normalizeSets(input)).toEqual(input)
  })

  test('null/undefined → empty object', () => {
    expect(normalizeSets(null)).toEqual({})
    expect(normalizeSets(undefined)).toEqual({})
  })
})

describe('weightedRandomFile', () => {
  const files = ['a.wav', 'b.wav', 'c.wav']

  beforeEach(() => resetRng())

  test('never returns the lastPlayed file if alternatives exist', () => {
    seedRng('weight-avoid-last')
    for (let i = 0; i < 50; i++) {
      const result = weightedRandomFile(files, {}, 'b.wav')
      expect(result).not.toBe('b.wav')
    }
  })

  test('returns the lastPlayed file when it is the only option', () => {
    seedRng('weight-only-option')
    const result = weightedRandomFile(['solo.wav'], {}, 'solo.wav')
    expect(result).toBe('solo.wav')
  })

  test('files with lower play counts are selected more often', () => {
    seedRng('weight-counts')
    const playCounts = { 0: 100, 1: 0, 2: 100 }
    const selections = Array.from({ length: 200 }, () =>
      weightedRandomFile(files, playCounts, null),
    )
    const bCount = selections.filter((f) => f === 'b.wav').length
    // b.wav has play count 0 so it should dominate
    expect(bCount).toBeGreaterThan(100)
  })

  test('is deterministic with same seed', () => {
    seedRng('weight-determinism')
    const a = Array.from({ length: 10 }, () =>
      weightedRandomFile(files, {}, null),
    )

    seedRng('weight-determinism')
    const b = Array.from({ length: 10 }, () =>
      weightedRandomFile(files, {}, null),
    )

    expect(a).toEqual(b)
  })
})

describe('selectFile', () => {
  const files = ['a.wav', 'b.wav', 'c.wav']

  beforeEach(() => resetRng())

  test('cycleFiles mode cycles by index', () => {
    expect(selectFile(files, {}, null, true, 0)).toBe('a.wav')
    expect(selectFile(files, {}, null, true, 1)).toBe('b.wav')
    expect(selectFile(files, {}, null, true, 2)).toBe('c.wav')
    expect(selectFile(files, {}, null, true, 3)).toBe('a.wav') // wraps
  })

  test('non-cycle mode uses weighted selection', () => {
    seedRng('select-weighted')
    const result = selectFile(files, {}, null, false, 0)
    expect(files).toContain(result)
  })

  test('returns null for empty files array', () => {
    expect(selectFile([], {}, null, false, 0)).toBeNull()
    expect(selectFile(null, {}, null, false, 0)).toBeNull()
  })
})
