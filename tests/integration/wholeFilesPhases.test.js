/**
 * wholeFiles (a layer whose files are never faded or cut off, e.g.
 * announcements) and phases (sets that always follow each other in order,
 * e.g. every inhale gets its exhale, even when intensity changes tier).
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { createDirector } from '../../src/director/stateless.js'
import { compileLayer } from '../../src/project/compile.js'

const T = 1_764_000_000
const H = 3600
const files = (sets) => ({
  validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
  playCounts: Object.fromEntries(Object.keys(sets).map((s) => [s, {}])),
  lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((s) => [s, null])),
  durations: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, d]) => d)])),
})
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1 }

describe('wholeFiles', () => {
  const speech = {
    category: '',
    sets: { main: 'x' },
    bufferBetweenSounds: true,
    variance: 0,
    intensity: { 0: { volume: 0.5, frequency: 1 / 5 } },
  }
  const other = { category: '', sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 1 } } }
  const director = { mode: 'v2', maxLayers: 1, minDuration: 180, maxDuration: 360, transitions: { fast: [4, 15], slow: [25, 60] } }
  const announcements = { main: Array.from({ length: 6 }, (_, i) => [`pa${i}.ogg`, 17 + 3 * i]) }

  function run(whole) {
    const layers = { pa: { ...speech, wholeFiles: whole }, fx: other }
    const mc = { config: { ...config, seed: 'whole' }, director, layers }
    const ss = createSoundscape(mc, { pa: files(announcements), fx: files({ main: [['f.ogg', 1]] }) })
    const acts = ss.director.activationsInRange(T, T + 6 * H).filter((a) => a.layer === 'pa')
    return { ss, acts }
  }

  test('files play whole, at full level, and never run past the activation', () => {
    const { ss, acts } = run(true)
    expect(acts.length).toBeGreaterThan(3)
    let n = 0
    for (const a of acts) {
      expect(ss.director.presenceAt('pa', a.activationTime + 1e-3)).toBe(1)
      expect(ss.director.presenceAt('pa', a.retirement - 1e-3)).toBe(1)
      for (const e of ss.eventsInWindow(a.activationTime, a.retirement, { includeEarlier: false }).filter((e) => e.layer === 'pa')) {
        n++
        expect(e.start + e.duration).toBeLessThanOrEqual(a.retirement + 1e-6)
        for (const p of e.volumeEnvelope) expect(p.volume).toBeCloseTo(0.5, 9)
      }
    }
    expect(n).toBeGreaterThan(acts.length * 3)
  }, 180_000) // plans six hours at 10 ms steps: ~40 s alone, longer beside the server tests

  test('without it, the last file is faded out as the layer leaves', () => {
    const { ss, acts } = run(false)
    const faded = acts.some((a) =>
      ss.eventsInWindow(a.activationTime, a.retirement, { includeEarlier: false })
        .filter((e) => e.layer === 'pa')
        .some((e) => e.volumeEnvelope.at(-1).volume < 0.4),
    )
    expect(faded).toBe(true)
  })

  test('compiles from the friendly config', () => {
    const layer = compileLayer({ folder: 'sfx', tags: ['speech'], wholeFiles: true, sets: { main: { files: ['x'] } } })
    expect(layer.wholeFiles).toBe(true)
  })
})

describe('phases', () => {
  // Intensity sweeps 0 → 2 → 0 every 40 s, so tiers switch on and off often.
  const sweep = (t) => 2 * Math.abs((((t - T) / 40) % 2) - 1)
  const director = { intensityAt: (l, t) => sweep(t), activationsInRange: () => [] }
  const breath = {
    isConstant: true,
    rhythm: true,
    category: '',
    bufferBetweenSounds: true,
    cycleMode: 'sets',
    variance: 0.1,
    phases: ['in', 'out'],
    sets: { calm_in: 'x', calm_out: 'x', mid_in: 'x', mid_out: 'x', top_in: 'x', top_out: 'x' },
    intensity: {
      0: { volume: 1, frequency: 1, calm_in_weight: 1, calm_out_weight: 1, mid_in_weight: 0, mid_out_weight: 0, top_in_weight: 0, top_out_weight: 0 },
      0.7: { volume: 1, frequency: 1, calm_in_weight: 0, calm_out_weight: 0, mid_in_weight: 1, mid_out_weight: 1, top_in_weight: 0, top_out_weight: 0 },
      1.4: { volume: 1, frequency: 1, calm_in_weight: 0, calm_out_weight: 0, mid_in_weight: 0, mid_out_weight: 0, top_in_weight: 1, top_out_weight: 1 },
    },
  }
  const sets = Object.fromEntries(Object.keys(breath.sets).map((s) => [s, [[`${s}.ogg`, 0.8]]]))

  function played(layer) {
    const mc = { config: { ...config, seed: 'breath', constantEpoch: 300 }, director: {}, layers: { b: layer } }
    return createSoundscape(mc, { b: files(sets) }, { director })
      .eventsInWindow(T, T + 1800, { includeEarlier: false })
      .sort((a, b) => a.start - b.start)
  }

  test('every inhale is followed by an exhale of the same tier, across tier changes and epoch joins', () => {
    const events = played(breath)
    expect(events.length).toBeGreaterThan(500)
    expect(new Set(events.map((e) => e.set)).size).toBe(6)
    for (let i = 1; i < events.length; i++) {
      const [pt, pp] = events[i - 1].set.split('_')
      const [t, p] = events[i].set.split('_')
      expect(p).not.toBe(pp)
      if (pp === 'in') expect(t).toBe(pt)
    }
  })

  test('without phases, a tier change can put two inhales in a row (the old behaviour)', () => {
    const events = played({ ...breath, phases: undefined })
    const repeats = events.filter((e, i) => i > 0 && e.set.split('_')[1] === events[i - 1].set.split('_')[1])
    expect(repeats.length).toBeGreaterThan(0)
  })
})
