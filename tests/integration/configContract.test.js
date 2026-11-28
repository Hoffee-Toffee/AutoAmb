/**
 * Config contract tests — each test pins down what a config key MEANS, using
 * variance 0 (or many samples) and a fixed seed so the expected timeline can
 * be computed by hand. If one of these fails, a config value is not doing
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
    for (const g of gaps) expect(g).toBeCloseTo(1, 6)
  })

  test('frequency above 1/granularity still schedules every event', () => {
    const { timeline } = run(
      { d: layer({ intensity: { 0: { volume: 1, frequency: 20 } } }) },
      { d: files(['main'], 0.01) },
      { duration: 10, granularity: 0.1 },
    )
    for (const g of startGaps(timeline)) expect(g).toBeCloseTo(0.05, 6)
    expect(timeline.length).toBeGreaterThanOrEqual(198)
  })

  test('variance adds 0..variance seconds to each interval', () => {
    const { timeline } = run(
      { d: layer({ variance: 1 }) },
      { d: files(['main'], 0.1) },
      { duration: 600 },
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
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(2, 6)
  })

  test('variance spreads the gap uniformly over [gap, gap + variance]', () => {
    const { timeline } = run(
      { d: buffered({ intensity: { 0: { volume: 1, frequency: 0.5 } }, variance: 2 }) },
      { d: files(['main'], 1) },
      { duration: 600 },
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
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(0, 6)
  })
})

describe('isConstant layers', () => {
  test('loop back-to-back with no gap, at any granularity', () => {
    const { timeline } = run(
      { b: layer({ isConstant: true, bufferBetweenSounds: true }) },
      { b: files(['main'], 1.234) },
      { duration: 20, granularity: 0.1 },
    )
    expect(timeline.length).toBeGreaterThan(10)
    for (const g of silentGaps(timeline)) expect(g).toBeCloseTo(0, 6)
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
      { director: { maxLayers: 1, minDuration: 60, maxDuration: 60 } },
    )
    expect(timeline.length).toBeGreaterThan(3)
    for (const e of timeline) {
      expect(e.startVolume).toBeCloseTo(e.start / 60, 2)
      expect(e.endVolume).toBeCloseTo(Math.min(1, (e.start + e.duration) / 60), 2)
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
    for (const g of startGaps(bySet('fast'))) expect(g).toBeCloseTo(0.5, 6)
    for (const g of startGaps(bySet('slow'))) expect(g).toBeCloseTo(2, 6)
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

  // Needs a decision on intended behaviour — see the review notes.
  test.todo('multiple sets with bufferBetweenSounds and no cycleMode (mus stems)')
  test.todo('layer.volume is a baseline multiplied by the intensity volume')
})
