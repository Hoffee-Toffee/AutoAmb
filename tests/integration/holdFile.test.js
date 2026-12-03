/**
 * holdFile: a layer keeps the file (or, for stems, the piece) it picked first
 * for the whole activation, instead of picking a new one every loop: one
 * room per activation, one alarm, one music piece looping.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000
const director = { intensityAt: () => 1, activationsInRange: () => [] }
const files = (sets) => ({
  validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
  playCounts: Object.fromEntries(Object.keys(sets).map((s) => [s, {}])),
  lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((s) => [s, null])),
  durations: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, d]) => d)])),
})
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600 }

function played(layer, fileSets, seed) {
  const mc = { config: { ...config, seed }, director: {}, layers: { l: { isConstant: true, category: '', ...layer } } }
  const ss = createSoundscape(mc, { l: files(fileSets) }, { director })
  return ss.eventsInWindow(T, T + 590, { includeEarlier: false })
}

const bedSets = { main: [['a.ogg', 20], ['b.ogg', 20], ['c.ogg', 20]] }
const bed = { sets: { main: 'x' }, bufferBetweenSounds: true, intensity: { 0: { volume: 1, frequency: 0 } } }

describe('holdFile', () => {
  test('without it, a looping bed hops between files', () => {
    const names = new Set(played(bed, bedSets, 'hop').map((e) => e.filename))
    expect(names.size).toBeGreaterThan(1)
  })

  test('with it, the bed keeps one file for the activation', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
      const events = played({ ...bed, holdFile: true }, bedSets, seed)
      expect(events.length).toBeGreaterThan(20)
      expect(new Set(events.map((e) => e.filename)).size).toBe(1)
    }
  })

  test('stems: one piece loops, every stem from the same piece', () => {
    const stems = {
      0: [['p1_s1', 30], ['p2_s1', 40]],
      1: [['p1_s2', 30], ['p2_s2', 40]],
    }
    const layer = {
      sets: { 0: 'x', 1: 'y' },
      cycleMode: 'stems',
      bufferBetweenSounds: true,
      holdFile: true,
      intensity: { 0: { '0_volume': 1, '1_volume': 1 } },
    }
    const events = played(layer, stems, 'piece')
    const pieces = new Set(events.map((e) => e.filename.slice(0, 2)))
    expect(events.length).toBeGreaterThan(20)
    expect(pieces.size).toBe(1)
  })
})
