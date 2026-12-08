/**
 * Bursts follow "spacing measured from": from the end (bufferBetweenSounds),
 * the next run waits for the silence after the last sound of the run; from
 * the start, run starts are spacing apart. Jitter 0, so both are exact.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'

const T = 1_764_000_000
const director = { intensityAt: () => 1, activationsInRange: () => [] }
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600 }
// Mixed lengths, so the run's last-ending sound is not always its last start.
const files = () => ({
  validFiles: { a: ['a1.ogg', 'a2.ogg', 'a3.ogg'], b: ['b1.ogg', 'b2.ogg'] },
  playCounts: { a: {}, b: {} },
  lastPlayedFiles: { a: null, b: null },
  durations: { a: [1, 3, 0.4], b: [2, 0.7] },
})
const SPACING = 10
const GAP = 0.5

function played(layer, seed = 'burst-spacing') {
  const mc = {
    config: { ...config, seed },
    director: {},
    layers: {
      l: {
        isConstant: true,
        category: '',
        sets: { a: 'x', b: 'y' },
        burst: { count: [2, 4], gap: [GAP, GAP] },
        intensity: { 0: { volume: 1, frequency: 1 / SPACING, variance: 0 } },
        ...layer,
      },
    },
  }
  const ss = createSoundscape(mc, { l: files() }, { director })
  return ss.eventsInWindow(T, T + 300, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}

/** Events (of one set, or all) split into runs: sounds GAP apart belong together. */
function runsOf(events) {
  const runs = []
  for (const e of events) {
    const last = runs.at(-1)?.at(-1)
    if (last && Math.abs(e.start - last.start - GAP) < 1e-3) runs.at(-1).push(e)
    else runs.push([e])
  }
  return runs
}
const endOf = (run) => Math.max(...run.map((e) => e.start + e.duration))

describe('burst spacing', () => {
  for (const [play, cycleMode] of [['together', undefined], ['in-turn', 'sets']]) {
    describe(play, () => {
      // together: each set on its own clock; in turn: one shared clock.
      const groups = (events) =>
        cycleMode ? [events] : ['a', 'b'].map((s) => events.filter((e) => e.set === s))

      test('from the end: the silence after a run equals the spacing', () => {
        const events = played({ cycleMode, bufferBetweenSounds: true })
        for (const g of groups(events)) {
          const runs = runsOf(g)
          expect(runs.length).toBeGreaterThan(5)
          expect(runs.some((r) => r.length > 1)).toBe(true)
          for (let i = 1; i < runs.length; i++) {
            expect(runs[i][0].start - endOf(runs[i - 1])).toBeCloseTo(SPACING, 3)
          }
        }
      })

      test('from the start: run starts are spacing apart', () => {
        const events = played({ cycleMode, bufferBetweenSounds: false })
        for (const g of groups(events)) {
          const runs = runsOf(g)
          expect(runs.length).toBeGreaterThan(5)
          expect(runs.some((r) => r.length > 1)).toBe(true)
          for (let i = 1; i < runs.length; i++) {
            expect(runs[i][0].start - runs[i - 1][0].start).toBeCloseTo(SPACING, 3)
          }
        }
      })
    })
  }

  test('the plan is the same however it is asked for (stateless)', () => {
    const layer = { bufferBetweenSounds: true }
    const whole = played(layer).map((e) => [e.filename, e.start])
    const again = played(layer).map((e) => [e.filename, e.start])
    expect(again).toEqual(whole)
  })
})
