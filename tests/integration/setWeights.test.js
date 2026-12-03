/**
 * `<set>_weight` intensity keys: a set at weight 0 is switched off, keys act
 * as thresholds, and cycling keeps its turn order among the sets that are on
 * (how breath moves from calm to heavy tiers as intensity rises).
 */
import { describe, test, expect } from 'vitest'
import { setWeight } from '../../src/scheduler/scheduler.js'
import { createSoundscape } from '../../src/engine/soundscape.js'

const tiers = {
  isConstant: true,
  category: '',
  sets: { calm_in: 'ci.wav', calm_out: 'co.wav', heavy_in: 'hi.wav', heavy_out: 'ho.wav' },
  bufferBetweenSounds: true,
  cycleMode: 'sets',
  intensity: {
    0: { volume: 1, frequency: 4, calm_in_weight: 1, calm_out_weight: 1, heavy_in_weight: 0, heavy_out_weight: 0 },
    1: { volume: 1, frequency: 4, calm_in_weight: 1, calm_out_weight: 1, heavy_in_weight: 1, heavy_out_weight: 1 },
    1.5: { volume: 1, frequency: 4, calm_in_weight: 0, calm_out_weight: 0, heavy_in_weight: 1, heavy_out_weight: 1 },
  },
}

describe('set weights', () => {
  test('keys are thresholds: a set turns on exactly at its key', () => {
    expect(setWeight(tiers, 'heavy_in', 0)).toBe(0)
    expect(setWeight(tiers, 'heavy_in', 0.99)).toBe(0) // not blended in early
    expect(setWeight(tiers, 'heavy_in', 1)).toBe(1)
    expect(setWeight(tiers, 'calm_in', 1.49)).toBe(1)
    expect(setWeight(tiers, 'calm_in', 1.5)).toBe(0)
    expect(setWeight({ sets: {} }, 'x', 1)).toBe(1) // no keys: on
  })

  test('cycling moves up through the tiers with intensity, in/out kept in order', () => {
    const files = {
      validFiles: { calm_in: ['ci.wav'], calm_out: ['co.wav'], heavy_in: ['hi.wav'], heavy_out: ['ho.wav'] },
      playCounts: { calm_in: {}, calm_out: {}, heavy_in: {}, heavy_out: {} },
      lastPlayedFiles: { calm_in: null, calm_out: null, heavy_in: null, heavy_out: null },
      durations: { calm_in: [0.5], calm_out: [0.5], heavy_in: [0.5], heavy_out: [0.5] },
    }
    // Scripted intensity: 0 for 0-10 s, 1.2 for 10-20 s, 2 after.
    const level = (t) => (t < 10 ? 0 : t < 20 ? 1.2 : 2)
    const director = { intensityAt: (_, t) => level(t), activationsInRange: () => [] }
    const mc = {
      config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'tiers', constantEpoch: 300 },
      director: {},
      layers: { breath: tiers },
    }
    const ss = createSoundscape(mc, { breath: files }, { director })
    const sets = (a, b) => ss.eventsInWindow(a, b, { includeEarlier: false }).map((e) => e.set)

    const calm = sets(0, 9)
    expect(new Set(calm)).toEqual(new Set(['calm_in', 'calm_out']))
    calm.forEach((s, i) => expect(s).toBe(i % 2 ? 'calm_out' : 'calm_in'))

    expect(new Set(sets(11, 19))).toEqual(new Set(['calm_in', 'calm_out', 'heavy_in', 'heavy_out']))

    const heavy = sets(21, 29)
    expect(new Set(heavy)).toEqual(new Set(['heavy_in', 'heavy_out']))
    for (let i = 1; i < heavy.length; i++) expect(heavy[i]).not.toBe(heavy[i - 1]) // still alternating
  })
})
