/**
 * In-turn layers start each appearance with their first set, so the set order
 * (dragged in the Studio) decides e.g. that breathing starts with an inhale.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer } from '../../src/project/compile.js'
import { reorderSet } from '../../studio/src/model/sets.ts'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 120 }
const files = () => ({
  validFiles: { breathe_out: ['o1.ogg', 'o2.ogg'], breathe_in: ['i1.ogg', 'i2.ogg'] },
  playCounts: { breathe_out: {}, breathe_in: {} },
  lastPlayedFiles: { breathe_out: null, breathe_in: null },
  durations: { breathe_out: [1.5, 2], breathe_in: [1, 1.2] },
})
// Like necro_wheezer: out listed first.
const wheezer = {
  sets: { breathe_out: { files: ['o1.ogg', 'o2.ogg'] }, breathe_in: { files: ['i1.ogg', 'i2.ogg'] } },
  intensity: [{ at: 0, volume: 1, spacing: 20, sets: { breathe_in: { spacing: 5 }, breathe_out: { spacing: 0.5 } } }],
  play: 'in-turn',
  spacingFrom: 'end',
}

/** The set of the first sound in each epoch. */
function firsts(json, seed) {
  const layer = { ...compileLayer(json), isConstant: true }
  const ss = createSoundscape({ config: { ...config, seed }, director: {}, layers: { w: layer } }, { w: files() }, { director: { intensityAt: () => 1, activationsInRange: () => [] } })
  const events = ss.eventsInWindow(T, T + 1200, { includeEarlier: false }).sort((a, b) => a.start - b.start)
  const epochs = new Map()
  for (const e of events) {
    const k = Math.floor(e.start / config.constantEpoch)
    if (!epochs.has(k)) epochs.set(k, e.set)
  }
  return [...epochs.values()]
}

describe('set order', () => {
  test('an in-turn layer starts with its first set', () => {
    for (const seed of ['a', 'b', 'c']) {
      const out = firsts(wheezer, seed)
      expect(out.length).toBeGreaterThan(3)
      expect(new Set(out)).toEqual(new Set(['breathe_out']))
    }
  })

  test('moving a set to the front makes it start', () => {
    const moved = reorderSet(wheezer, 'breathe_in', 0)
    expect(Object.keys(moved.sets)).toEqual(['breathe_in', 'breathe_out'])
    for (const seed of ['a', 'b', 'c']) expect(new Set(firsts(moved, seed))).toEqual(new Set(['breathe_in']))
  })
})
