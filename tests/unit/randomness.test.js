/**
 * The transport's "has randomness" check (studio/src/transport/randomness.ts,
 * audit 3.7): the seed control is greyed out only when nothing the engine
 * randomises for a layer alone applies.
 */
import { describe, test, expect } from 'vitest'
import { compileLayer } from '../../src/project/compile.js'
import { randomnessOf } from '../../studio/src/transport/randomness.ts'

const plain = (extra = {}) => compileLayer({ folder: 'f', sets: { a: { files: ['a\\.ogg'] }, b: { files: ['b\\.ogg'] } }, spacing: 5, ...extra })
const ones = { a: 1, b: 1 }

describe('randomnessOf', () => {
  test('stems that start anywhere: the seed moves where the piece starts (and loops)', () => {
    const stems = compileLayer({ folder: 'f', preset: 'stems', startAt: 'anywhere', sets: { a: { files: ['a\\.ogg'] }, b: { files: ['b\\.ogg'] } } })
    expect(randomnessOf(stems, ones)).toEqual(['where the piece starts (and so where it loops)'])
    expect(randomnessOf(plain({ sets: { a: { files: ['a\\.ogg'], startAt: 'anywhere' }, b: { files: ['b\\.ogg'] } } }), ones)).toEqual(['where it starts in the file'])
  })

  test('one file per set, constant spacing, centred: nothing random', () => {
    expect(randomnessOf(plain(), ones)).toEqual([])
    expect(randomnessOf(plain({ jitter: 0, position: 'centre' }), ones)).toEqual([])
  })

  test('unknown file counts or layer count as random', () => {
    expect(randomnessOf(plain(), null).length).toBeGreaterThan(0)
    expect(randomnessOf(plain(), { a: 1 }).length).toBeGreaterThan(0)
    expect(randomnessOf(null, ones).length).toBeGreaterThan(0)
  })

  test('several files in a set: random, unless files take turns', () => {
    expect(randomnessOf(plain(), { a: 3, b: 1 })).toEqual(['set a picks among 3 files'])
    expect(randomnessOf(plain({ play: 'files-in-turn' }), { a: 3, b: 1 })).toEqual([])
  })

  test('jitter, position, pitch and bursts are random', () => {
    expect(randomnessOf(plain({ jitter: 2 }), ones)).toEqual(['jitter'])
    expect(randomnessOf(plain({ position: 'per-sound' }), ones)).toEqual(['position per sound'])
    expect(randomnessOf(plain({ position: 'per-appearance' }), ones)).toEqual(['position per appearance'])
    expect(randomnessOf(plain({ pitch: [0.9, 1.1] }), ones)).toEqual(['pitch range'])
    expect(randomnessOf(plain({ pitch: [1, 1] }), ones)).toEqual([])
    expect(randomnessOf(plain({ burst: { count: [2, 4], gap: [0.1, 0.1] } }), ones)).toEqual(['burst'])
    expect(randomnessOf(plain({ burst: { count: [3, 3], gap: [0.2, 0.2] } }), ones)).toEqual([])
  })

  test('jitter at an intensity point is random', () => {
    const l = plain({ intensity: [{ at: 0, jitter: 0 }, { at: 1.5, jitter: 1 }] })
    expect(randomnessOf(l, ones)).toEqual(['jitter at 1.5'])
  })

  test('holding one of several sets is random', () => {
    expect(randomnessOf(plain({ hold: 'set' }), ones)).toEqual(['it holds one of its sets, picked at random'])
    expect(randomnessOf(plain({ hold: 'file' }), ones)).toEqual([])
  })

  test('a stems layer with one piece: nothing random; several pieces: random', () => {
    const stems = compileLayer({ folder: 'm', preset: 'stems', stemFiles: 'piece {n}\\.ogg' })
    expect(randomnessOf(stems, { 0: 1, 1: 1, 2: 1, 3: 1 })).toEqual([])
    expect(randomnessOf(stems, { 0: 2, 1: 2, 2: 2, 3: 2 }).length).toBe(4)
  })
})
