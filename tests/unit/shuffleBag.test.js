/**
 * Shuffle bag: every file plays once per round, in a seeded order, and a new
 * round never starts with the file that just played.
 */
import { describe, test, expect } from 'vitest'
import { selectFile } from '../../src/utils/audio.js'
import { withRng } from '../../src/utils/rng.js'
import { makeRng } from '../../src/utils/hash.js'

const files = ['a', 'b', 'c', 'd', 'e']
const picks = (seed, n) =>
  withRng(makeRng(seed), () => {
    const state = {}
    let last = null
    const out = []
    for (let i = 0; i < n; i++) out.push((last = selectFile(files, state, last, false, 0, 'shuffle')))
    return out
  })

describe('shuffle bag', () => {
  test('each round plays every file once', () => {
    const p = picks('s', 50)
    for (let r = 0; r < 10; r++) expect([...p.slice(r * 5, r * 5 + 5)].sort()).toEqual(files)
  })

  test('no file plays twice in a row, even across rounds', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
      const p = picks(seed, 200)
      for (let i = 1; i < p.length; i++) expect(p[i]).not.toBe(p[i - 1])
    }
  })

  test('the order is deterministic per seed and differs between seeds', () => {
    expect(picks('x', 20)).toEqual(picks('x', 20))
    expect(picks('x', 20)).not.toEqual(picks('y', 20))
  })
})
