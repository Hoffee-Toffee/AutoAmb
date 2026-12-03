/**
 * Config contract tests — each test pins down what a config key MEANS, using
 * variance 0 (or many samples) and a fixed seed so the expected timeline can
 * be computed by hand (to one-sample precision: starts snap to the 44.1 kHz
 * grid). If one of these fails, a config value is not doing
 * what the config says it does.
 */
import { describe, test, expect, beforeEach } from 'vitest'
import { seedRng } from '../../src/utils/rng.js'
import { buildTimeline } from '../../src/pipeline/buildTimeline.js'

/** filesData with one file per set, all of the given duration. */
function files(setNames, duration) {
  const per = (fn) => Object.fromEntries(setNames.map((s) => [s, fn(s)]))
  return {
    validFiles: per((s) => [`${s}.wav`]),
    playCounts: per(() => ({})),
    lastPlayedFiles: per(() => null),
    durations: per(() => [duration]),
  }
}

function run(layers, filesData, { duration = 60, granularity = 0.01, director = {} } = {}) {
  return buildTimeline(
    {
      config: {
        audioDir: '/audio',
        duration,
        chunkDuration: 15,
        scheduleGranularity: granularity,
        frequencyUnit: 1,
        volume: 1,
      },
      // Layers stay active for the whole run unless a test says otherwise.
      director: { maxLayers: 4, minDuration: 1e6, maxDuration: 1e6, ...director },
      layers,
    },
    filesData,
  )
}

const layer = (overrides) => ({
  category: 'c',
  volume: 1,
  sets: { main: 'main.wav' },
  intensity: { 0: { volume: 1, frequency: 1 } },
  variance: 0,
  ...overrides,
})

const startGaps = (evs) => evs.slice(1).map((e, i) => e.start - evs[i].start)
const silentGaps = (evs) =>
  evs.slice(1).map((e, i) => e.start - (evs[i].start + evs[i].duration))
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length

beforeEach(() => seedRng('contract'))

describe('frequency — non-buffered (start-to-start interval)', () => {
  test('frequency 1 with variance 0 starts an event every 1 s', () => {
    const { timeline } = run({ d: layer() }, { d: files(['main'], 0.5) })
    const gaps = startGaps(timeline)
    expect(timeline.length).toBe(59) // starts at 1..59; 60 + 0.5 would overrun
    for (const g of gaps) expect(g).toBeCloseTo(1, 4)
  })

  test('frequency above 1/granularity still schedules every event', () => {
    const { timeline } = run(
      { d: layer({ intensity: { 0: { volume: 1, frequency: 20 } } }) },
      { d: files(['main'], 0.01) },
      { duration: 10, granularity: 0.1 },
    )
    for (const g of startGaps(timeline)) expect(g).toBeCloseTo(0.05, 4)
    expect(timeline.length).toBeGreaterThanOrEqual(198)
  })

  test('variance adds 0..variance seconds to each interval', () => {
    const { timeline } = run(
      { d: layer({ variance: 1 }) },
      { d: files(['main'], 0.1) },
      { duration: 600, granularity: 0.1 },
    )
    const gaps = startGaps(timeline)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1 - 1e-6)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2 + 1e-6)
    expect(mean(gaps)).toBeCloseTo(1.5, 1)
  })
})

describe('frequency — buffered (gap after the previous sound ends)', () => {
  const buffered = (o) => layer({ bufferBetweenSounds: true, ...o })

  test('frequency 0.5 leaves a 2 s silence between sounds', () => {
    const { timeline } = run(
      { d: buffered({ intensity: { 0: { volume: 1, frequency: 0.5 } } }) },
      { d: files(['main'], 1) },
    )
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(2, 4)
  })

  test('variance spreads the gap uniformly over [gap, gap + variance]', () => {
    const { timeline } = run(
      { d: buffered({ intensity: { 0: { volume: 1, frequency: 0.5 } }, variance: 2 }) },
      { d: files(['main'], 1) },
      { duration: 3000, granularity: 0.1 },
    )
    const gaps = silentGaps(timeline)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(2 - 1e-6)
    expect(Math.max(...gaps)).toBeGreaterThan(3.8)
    expect(mean(gaps)).toBeCloseTo(3, 1)
  })

  test('frequency 0 with variance 0 is gapless', () => {
    const { timeline } = run(
      { d: buffered({ intensity: { 0: { volume: 1, frequency: 0 } } }) },
      { d: files(['main'], 1.234) },
    )
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(0, 4)
  })
})

describe('isConstant layers', () => {
  test('buffered with frequency 0 loops back-to-back, at any granularity', () => {
    const { timeline } = run(
      {
        b: layer({
          isConstant: true,
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 1, frequency: 0 } },
        }),
      },
      { b: files(['main'], 1.234) },
      { duration: 20, granularity: 0.1 },
    )
    expect(timeline.length).toBeGreaterThan(10)
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(0, 4)
  })

  test('frequency and buffering apply like any other layer', () => {
    const { timeline } = run(
      {
        b: layer({
          isConstant: true,
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 1, frequency: 0.5 } },
        }),
      },
      { b: files(['main'], 1) },
      { duration: 20 },
    )
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(2, 4)
  })

  test('heartbeat: alternating sets with per-set intervals (boom-ba)', () => {
    // Constant layers sit at intensity 1: systolic → diastolic after
    // 1 / diastolic_frequency, diastolic → systolic after 1 / systolic_frequency.
    const { timeline } = run(
      {
        heartbeat: layer({
          isConstant: true,
          sets: { systolic: 's.ogg', diastolic: 'd.ogg' },
          cycleMode: 'sets',
          intensity: { 1: { volume: 2, systolic_frequency: 1 / 0.425, diastolic_frequency: 1 / 0.325 } },
        }),
      },
      { heartbeat: files(['systolic', 'diastolic'], 0.29) },
      { duration: 10 },
    )
    timeline.forEach((e, i) => expect(e.set).toBe(i % 2 === 0 ? 'systolic' : 'diastolic'))
    const gaps = startGaps(timeline)
    gaps.forEach((g, i) => expect(g).toBeCloseTo(i % 2 === 0 ? 0.325 : 0.425, 4))
  })
})

describe('intensity → volume', () => {
  test('events ramp to the volume of the intensity at their end time', () => {
    // One layer active for exactly 60 s: intensity rises linearly 0 → 2,
    // so volume (0 at intensity 0, 1 at intensity 2) equals time / 60.
    const { timeline } = run(
      {
        d: layer({
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 0, frequency: 0.2 }, 2: { volume: 1, frequency: 0.2 } },
        }),
      },
      { d: files(['main'], 5) },
      { director: { maxLayers: 1, minDuration: 60, maxDuration: 60, fadeOutDuration: 0 } },
    )
    expect(timeline.length).toBeGreaterThan(3)
    // Sounds ending after retirement are covered by the envelope tests.
    for (const e of timeline.filter((e) => e.start + e.duration < 60)) {
      expect(e.startVolume).toBeCloseTo(e.start / 60, 2)
      expect(e.endVolume).toBeCloseTo((e.start + e.duration) / 60, 2)
    }
  })
})

describe('director — active windows', () => {
  test('no event starts while its layer is inactive', () => {
    const buffered = layer({
      bufferBetweenSounds: true,
      intensity: { 0: { volume: 1, frequency: 0.5 } },
    })
    const nonBuffered = layer({ intensity: { 0: { volume: 1, frequency: 1 } } })
    const { timeline, intensityLog } = run(
      { a: buffered, b: nonBuffered, c: buffered },
      { a: files(['main'], 1), b: files(['main'], 0.5), c: files(['main'], 1) },
      { duration: 120, granularity: 0.1, director: { maxLayers: 1, minDuration: 10, maxDuration: 15 } },
    )
    const active = new Set(intensityLog.map((e) => `${e.layer}@${e.subBlock}`))
    for (const e of timeline) {
      const subBlock = Math.floor(e.start / 0.1 + 1e-9)
      expect(active.has(`${e.layer}@${subBlock}`), `${e.layer} at ${e.start}`).toBe(true)
    }
  })
})

describe('sets and per-set config', () => {
  test('per-set frequency keys apply to their own set', () => {
    const { timeline } = run(
      {
        d: layer({
          sets: { fast: 'f.wav', slow: 's.wav' },
          intensity: { 0: { volume: 1, fast_frequency: 2, slow_frequency: 0.5 } },
        }),
      },
      { d: files(['fast', 'slow'], 0.1) },
    )
    const bySet = (s) => timeline.filter((e) => e.set === s)
    for (const g of startGaps(bySet('fast'))) expect(g).toBeCloseTo(0.5, 4)
    for (const g of startGaps(bySet('slow'))) expect(g).toBeCloseTo(2, 4)
  })

  test('cycleMode "sets" alternates sets in order', () => {
    const { timeline } = run(
      {
        d: layer({
          sets: { a: 'a.wav', b: 'b.wav' },
          cycleMode: 'sets',
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 1, frequency: 1 } },
        }),
      },
      { d: files(['a', 'b'], 1) },
      { duration: 20 },
    )
    expect(timeline.length).toBeGreaterThan(4)
    timeline.forEach((e, i) => expect(e.set).toBe(i % 2 === 0 ? 'a' : 'b'))
  })

  test('buffered sets in turn (cycleMode sets) take turns in order, one at a time', () => {
    const sets = { 0: 'a.wav', 1: 'b.wav', 2: 'c.wav', 3: 'd.wav' }
    const { timeline } = run(
      {
        mus: layer({
          sets,
          bufferBetweenSounds: true,
          cycleMode: 'sets',
          intensity: { 0: { volume: 1, frequency: 0 } },
        }),
      },
      { mus: files(Object.keys(sets), 10) },
      { duration: 120 },
    )
    expect(timeline.map((e) => e.set)).toEqual(
      Array.from({ length: 12 }, (_, i) => String(i % 4)),
    )
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(0, 4)
  })

  test('spacing from the end never implies taking turns (E4): with no cycleMode each set keeps its own clock', () => {
    const sets = { 0: 'a.wav', 1: 'b.wav' }
    const { timeline } = run(
      {
        bed: layer({
          sets,
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 1, frequency: 0 } },
        }),
      },
      { bed: files(Object.keys(sets), 10) },
      { duration: 60 },
    )
    for (const s of ['0', '1']) {
      const starts = timeline.filter((e) => e.set === s).map((e) => e.start)
      expect(starts.length).toBe(6) // back to back on its own: 0, 10, 20, ... 50
      starts.forEach((t, i) => expect(t).toBeCloseTo(i * 10, 4))
    }
  })
})

describe('volume — layer baseline × intensity volume', () => {
  const vol = (overrides, set = 'main') => {
    const { timeline } = run(
      {
        d: layer({
          bufferBetweenSounds: true,
          sets: { main: 'main.wav', solo: 'solo.wav' },
          cycleMode: 'sets',
          ...overrides,
        }),
      },
      { d: files(['main', 'solo'], 1) },
      { duration: 10 },
    )
    return timeline.find((e) => e.set === set).startVolume
  }

  test('layer volume multiplies the intensity volume', () => {
    expect(vol({ volume: 0.1, intensity: { 0: { volume: 0.5, frequency: 1 } } })).toBeCloseTo(0.05, 4)
  })

  test('per-set intensity volume is multiplied by the layer volume', () => {
    expect(
      vol({ volume: 0.5, intensity: { 0: { volume: 1, solo_volume: 4, frequency: 1 } } }, 'solo'),
    ).toBeCloseTo(2, 4)
  })

  test('layer volume alone applies when intensity keys set no volume', () => {
    expect(vol({ volume: 0.3, intensity: { 0: { frequency: 1 } } })).toBeCloseTo(0.3, 4)
  })

  test('layer-level per-set volume is part of the baseline', () => {
    expect(
      vol({ volume: 0.5, solo_volume: 0.5, intensity: { 0: { volume: 2, frequency: 1 } } }, 'solo'),
    ).toBeCloseTo(0.5, 4)
  })
})

describe('director — intensity envelope', () => {
  const single = (director) =>
    run(
      { d: layer({ intensity: { 0: { volume: 1, frequency: 1 } } }) },
      { d: files(['main'], 0.5) },
      { duration: 100, granularity: 0.1, director: { maxLayers: 1, ...director } },
    ).intensityLog

  test('rises to the peak, then fades to 0 by retirement', () => {
    const log = single({ minDuration: 50, maxDuration: 50, fadeOutDuration: 10 })
    const at = (t) => log.find((e) => Math.abs(e.time - t) < 1e-6).intensity
    expect(at(0)).toBeCloseTo(0, 4)
    expect(at(20)).toBeCloseTo(1, 4) // halfway through the 40 s rise
    expect(at(40)).toBeCloseTo(2, 1) // peak
    expect(at(45)).toBeCloseTo(1, 4) // halfway through the fade
    expect(at(49.9)).toBeLessThan(0.05)
  })

  test('intensity never jumps, including across retirement and reactivation', () => {
    const log = single({ minDuration: 20, maxDuration: 40 })
    for (let i = 1; i < log.length; i++) {
      expect(Math.abs(log[i].intensity - log[i - 1].intensity)).toBeLessThan(0.1)
    }
  })

  test('peakIntensity sets the top of the envelope', () => {
    const log = single({ minDuration: 50, maxDuration: 50, fadeOutDuration: 10, peakIntensity: 1.5 })
    expect(Math.max(...log.map((e) => e.intensity))).toBeCloseTo(1.5, 1)
  })

  test('a sound still playing at retirement fades to the intensity-0 volume, then follows the layer', () => {
    const { timeline, soundscape } = run(
      {
        d: layer({
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 0, frequency: 0 }, 2: { volume: 1, frequency: 0 } },
        }),
      },
      { d: files(['main'], 8) },
      { duration: 30, director: { maxLayers: 1, minDuration: 30, maxDuration: 30, fadeOutDuration: 10 } },
    )
    const last = timeline.at(-1)
    expect(last.start + last.duration).toBeGreaterThan(30 - 1e-6)
    // At retirement (30 s) its volume has faded to the intensity-0 volume...
    const at30 = last.volumeEnvelope.find((p) => Math.abs(p.time - 30) < 1e-6)
    expect(at30.volume).toBeCloseTo(0, 4)
    // ...and after it, it follows the layer's next activation (the same
    // layer, as it is the only one): no stale state, just the plan at that time.
    const end = last.start + last.duration
    expect(last.endVolume).toBeCloseTo(soundscape.intensityAt('d', end) / 2, 4)
  })
})

describe('cycleMode "stems" — layered parts of one piece', () => {
  const stemSets = { 0: 's0', 1: 's1', 2: 's2', 3: 's3' }
  const stems = (o = {}) =>
    layer({
      sets: stemSets,
      cycleMode: 'stems',
      bufferBetweenSounds: true,
      frequency: 0,
      intensity: {
        0: { '0_volume': 2, '1_volume': 0, '2_volume': 0, '3_volume': 0 },
        2: { '0_volume': 2, '1_volume': 2, '2_volume': 1, '3_volume': 0 },
      },
      ...o,
    })

  test('all stems start together and loop together, gaplessly', () => {
    const { timeline } = run({ mus: stems() }, { mus: files(Object.keys(stemSets), 10) }, { duration: 35 })
    const starts = [...new Set(timeline.map((e) => +e.start.toFixed(9)))]
    expect(starts).toEqual([0, 10, 20, 30])
    for (const s of starts) {
      const atStart = timeline.filter((e) => Math.abs(e.start - s) < 1e-9)
      expect(atStart.map((e) => e.set).sort()).toEqual(['0', '1', '2', '3'])
    }
  })

  test('the next cycle waits for the longest stem', () => {
    const fd = files(Object.keys(stemSets), 10)
    fd.durations['2'] = [12]
    const { timeline } = run({ mus: stems() }, { mus: fd }, { duration: 30 })
    expect([...new Set(timeline.map((e) => e.start))]).toEqual([0, 12, 24])
  })

  test('with several pieces, every set uses the same piece', () => {
    const fd = {
      validFiles: Object.fromEntries(Object.keys(stemSets).map((s) => [s, [`A_${s}.wav`, `B_${s}.wav`]])),
      playCounts: Object.fromEntries(Object.keys(stemSets).map((s) => [s, {}])),
      lastPlayedFiles: Object.fromEntries(Object.keys(stemSets).map((s) => [s, null])),
      durations: Object.fromEntries(Object.keys(stemSets).map((s) => [s, [5, 5]])),
    }
    const { timeline } = run({ mus: stems() }, { mus: fd }, { duration: 60 })
    const byStart = Map.groupBy(timeline, (e) => e.start)
    for (const group of byStart.values()) {
      expect(new Set(group.map((e) => e.filename[0])).size).toBe(1)
    }
  })

  test('each stem follows its own volume curve as intensity rises', () => {
    // Active for 100 s with no fade: intensity = t / 50.
    const { timeline } = run(
      { mus: stems() },
      { mus: files(Object.keys(stemSets), 100) },
      { duration: 100, director: { maxLayers: 1, minDuration: 100, maxDuration: 100, fadeOutDuration: 0 } },
    )
    const env = (set) => timeline.find((e) => e.set === set).volumeEnvelope
    const at = (set, t) => env(set).find((p) => Math.abs(p.time - t) < 1e-6).volume
    expect(at('0', 0)).toBeCloseTo(2, 4)
    expect(at('0', 50)).toBeCloseTo(2, 4) // constant stem
    expect(at('1', 0)).toBeCloseTo(0, 4)
    expect(at('1', 50)).toBeCloseTo(1, 4) // intensity 1 → halfway 0 → 2
    expect(at('2', 50)).toBeCloseTo(0.5, 4)
    expect(at('3', 50)).toBeCloseTo(0, 4)
  })
})

describe('volume automation (envelope)', () => {
  test('a long sound follows the rise, peak and fade within its length', () => {
    const { timeline } = run(
      {
        d: layer({
          bufferBetweenSounds: true,
          intensity: { 0: { volume: 0, frequency: 0 }, 2: { volume: 1, frequency: 0 } },
        }),
      },
      { d: files(['main'], 60) },
      { duration: 60, director: { maxLayers: 1, minDuration: 50, maxDuration: 50, fadeOutDuration: 10 } },
    )
    const env = timeline[0].volumeEnvelope
    const at = (t) => env.find((p) => Math.abs(p.time - t) < 1e-6).volume
    expect(at(0)).toBeCloseTo(0, 4)
    expect(at(20)).toBeCloseTo(0.5, 4)
    expect(at(40)).toBeCloseTo(1, 4) // peak inside the sound
    expect(at(45)).toBeCloseTo(0.5, 4)
    expect(at(50)).toBeCloseTo(0, 4) // retired: intensity-0 volume
    expect(env.at(-1).time).toBeCloseTo(60, 4)
  })

  test('volumeAutomationStep sets the spacing of envelope points', () => {
    const { timeline } = buildTimeline(
      {
        config: { audioDir: '/a', duration: 20, chunkDuration: 15, scheduleGranularity: 0.1, frequencyUnit: 1, volume: 1, volumeAutomationStep: 0.5 },
        director: { maxLayers: 1, minDuration: 1e6, maxDuration: 1e6 },
        layers: { d: layer({ bufferBetweenSounds: true, intensity: { 0: { volume: 1, frequency: 0 } } }) },
      },
      { d: files(['main'], 10) },
    )
    expect(timeline[0].volumeEnvelope).toHaveLength(21)
  })
})

describe('crossfade', () => {
  test('buffered loops overlap by the crossfade and get matching fades', () => {
    const { timeline } = run(
      {
        d: layer({
          bufferBetweenSounds: true,
          crossfade: 0.5,
          intensity: { 0: { volume: 1, frequency: 0 } },
        }),
      },
      { d: files(['main'], 4) },
      { duration: 20 },
    )
    expect(timeline[0].start).toBe(0) // the first sound has nothing to overlap
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(-0.5, 4)
    for (const e of timeline) {
      expect(e.fadeIn).toBe(0.5)
      expect(e.fadeOut).toBe(0.5)
    }
  })

  test('stems crossfade together and stay aligned', () => {
    const sets = { 0: 'a', 1: 'b' }
    const { timeline } = run(
      {
        mus: layer({
          sets,
          cycleMode: 'stems',
          bufferBetweenSounds: true,
          crossfade: 0.05,
          intensity: { 0: { volume: 1, frequency: 0 } },
        }),
      },
      { mus: files(Object.keys(sets), 10) },
      { duration: 35 },
    )
    const starts = [...new Set(timeline.map((e) => +e.start.toFixed(9)))]
    expect(starts).toEqual([0, 9.95, 19.9, 29.85])
  })

  test('explicit fadeIn / fadeOut win over crossfade', () => {
    const { timeline } = run(
      {
        d: layer({
          bufferBetweenSounds: true,
          crossfade: 0.5,
          fadeIn: 0.1,
          intensity: { 0: { volume: 1, frequency: 0 } },
        }),
      },
      { d: files(['main'], 4) },
      { duration: 10 },
    )
    expect(timeline[1].fadeIn).toBe(0.1)
    expect(timeline[1].fadeOut).toBe(0.5)
  })
})
