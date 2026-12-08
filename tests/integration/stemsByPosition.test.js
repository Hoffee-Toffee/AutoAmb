/** Stems layers whose sets hold one file each play together whatever the files are named. */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer } from '../../src/project/compile.js'

const T = 1_764_000_000
const names = ['DS_14_Sequence_01_Ambient_Core_1_(CH1).mp3', 'DS_15_Sequence_01_Ambient_Layer_2_(CH1).mp3', 'DS_17_Sequence_01_Chase_Buildup_(CH1).mp3', 'DS_18_Sequence_01_Chase_Layer_(CH1).mp3']
const sets = ['core1', 'core2', 'buildup', 'layer']

describe('stems by position', () => {
  test('one file per set: every stem plays, from the same instant', () => {
    const json = { preset: 'stems', sets: Object.fromEntries(sets.map((s, i) => [s, { files: [names[i]] }])), stemLevels: [{ at: 0, levels: [1, 1, 1, 1] }] }
    const layer = { ...compileLayer(json), isConstant: true }
    const files = { validFiles: Object.fromEntries(sets.map((s, i) => [s, [names[i]]])), playCounts: Object.fromEntries(sets.map((s) => [s, {}])), lastPlayedFiles: Object.fromEntries(sets.map((s) => [s, null])), durations: Object.fromEntries(sets.map((s) => [s, [240]])) }
    const ss = createSoundscape({ config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'sp' }, director: {}, layers: { m: layer } }, { m: files }, { director: { intensityAt: () => 1, activationsInRange: () => [] } })
    const ev = ss.eventsInWindow(T, T + 30, { includeEarlier: true })
    // Each cycle (one start time) has all four stems.
    const byStart = {}
    for (const e of ev) (byStart[e.start] ??= new Set()).add(e.set)
    expect(Object.keys(byStart).length).toBeGreaterThan(0)
    for (const got of Object.values(byStart)) expect(got).toEqual(new Set(sets))
  })
})
