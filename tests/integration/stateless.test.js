/**
 * Stateless engine tests: what plays at time T is a pure function of
 * (seed, config, T). A fresh instance asked about any window — as after a
 * server restart — must plan exactly what a long continuous run planned.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { createDirector } from '../../src/director/stateless.js'

// A realistic absolute time (UTC seconds), aligned to 15 s chunks.
const T = 1_764_000_000

function files(sets, durations) {
  const per = (fn) => Object.fromEntries(Object.keys(sets).map((s) => [s, fn(s)]))
  return {
    validFiles: per((s) => [`${s}.wav`]),
    playCounts: per(() => ({})),
    lastPlayedFiles: per(() => null),
    durations: per((s) => [durations[s] ?? durations.default]),
  }
}

const mixed = (seed = 'test-seed') => ({
  config: {
    audioDir: '/a', duration: 600, chunkDuration: 15, scheduleGranularity: 0.01,
    frequencyUnit: 1, volume: 1, seed, constantEpoch: 60,
  },
  director: { maxLayers: 2, minDuration: 20, maxDuration: 40, slotCrossfade: 1 },
  layers: {
    bg: { isConstant: true, category: '', volume: 1, sets: { main: 'bg' }, bufferBetweenSounds: true,
      crossfade: 0.05, intensity: { 0: { volume: 0.5, frequency: 0 } }, variance: 0 },
    heart: { isConstant: true, category: '', volume: 1, sets: { s: 's', d: 'd' }, cycleMode: 'sets',
      intensity: { 1: { volume: 0.3, s_frequency: 1 / 0.5, d_frequency: 1 / 0.4 } }, variance: 0.1 },
    drip: { category: '', volume: 1, sets: { main: 'drip' }, bufferBetweenSounds: true,
      intensity: { 0: { volume: 0.2, frequency: 1 }, 2: { volume: 1, frequency: 2 } }, variance: 0.5,
      directionality: 'unique', pitchSpeedRange: [0.9, 1.1] },
    tick: { category: '', volume: 1, sets: { main: 'tick' },
      intensity: { 0: { volume: 0.5, frequency: 2 } }, variance: 0.2 },
    mus: { category: '', volume: 1, sets: { 0: 'm0', 1: 'm1' }, cycleMode: 'stems', bufferBetweenSounds: true,
      crossfade: 0.05, intensity: { 0: { '0_volume': 1, '1_volume': 0 }, 2: { '0_volume': 0.5, '1_volume': 1 } } },
  },
})
const mixedFiles = () => ({
  bg: files({ main: 1 }, { default: 7.3 }),
  heart: files({ s: 1, d: 1 }, { default: 0.29 }),
  drip: files({ main: 1 }, { default: 1.4 }),
  tick: files({ main: 1 }, { default: 0.2 }),
  mus: files({ 0: 1, 1: 1 }, { default: 25 }),
})

// Everything a renderer uses, rounded to avoid float noise in comparisons.
const r = (x) => (x === undefined ? undefined : Math.round(x * 1e6) / 1e6)
const key = (e) =>
  JSON.stringify({
    layer: e.layer, set: e.set, file: e.filename, start: r(e.start), duration: r(e.duration),
    fadeIn: r(e.fadeIn), fadeOut: r(e.fadeOut), pan: r(e.pan), dist: r(e.dist),
    pitch: r(e.pitchSpeedFactor), env: e.volumeEnvelope.map((p) => [r(p.time), r(p.volume)]),
  })

describe('stateless soundscape — restart equivalence', () => {
  test('a fresh instance at any window plans exactly what a continuous run planned', { timeout: 60_000 }, () => {
    const continuous = createSoundscape(mixed(), mixedFiles()).eventsInWindow(T, T + 600)
    for (const [a, b] of [[37.25, 52.25], [119, 134], [298.5, 330], [575, 600]]) {
      const restarted = createSoundscape(mixed(), mixedFiles()) // nothing shared
      const window = restarted.eventsInWindow(T + a, T + b)
      const expected = continuous.filter((e) => e.start < T + b && e.start + e.duration > T + a)
      expect(window.map(key)).toEqual(expected.map(key))
      expect(window.length).toBeGreaterThan(0)
    }
  })

  test('asking for windows in any order gives the same plan', () => {
    const s = createSoundscape(mixed(), mixedFiles())
    const late = s.eventsInWindow(T + 400, T + 450).map(key)
    const early = s.eventsInWindow(T + 10, T + 60).map(key)
    const fresh = createSoundscape(mixed(), mixedFiles())
    expect(fresh.eventsInWindow(T + 10, T + 60).map(key)).toEqual(early)
    expect(fresh.eventsInWindow(T + 400, T + 450).map(key)).toEqual(late)
  })

  test('the seed selects the soundscape: same seed same plan, different seed differs', () => {
    const plan = (seed) => createSoundscape(mixed(seed), mixedFiles()).eventsInWindow(T, T + 120).map(key)
    expect(plan('a')).toEqual(plan('a'))
    expect(plan('a')).not.toEqual(plan('b'))
  })

  test('sounds playing across a window start are included, with their real start', () => {
    const s = createSoundscape(mixed(), mixedFiles())
    const w = s.eventsInWindow(T + 100, T + 101)
    const earlier = w.filter((e) => e.start < T + 100)
    expect(earlier.length).toBeGreaterThan(0) // e.g. the bg loop
    for (const e of earlier) expect(e.start + e.duration).toBeGreaterThan(T + 100)
  })
})

describe('stateless soundscape — constant layer epochs', () => {
  test('a constant loop crossfades into the next epoch instead of gapping or doubling', () => {
    const s = createSoundscape(mixed(), mixedFiles())
    // Epochs are 60 s, so T + 60 (T is a multiple of 60) is a handover.
    const bg = s.eventsInWindow(T + 50, T + 70).filter((e) => e.layer === 'bg')
    const boundary = T + 60
    const outgoing = bg.filter((e) => e.start < boundary && e.start + e.duration > boundary)
    const incoming = bg.filter((e) => e.start === boundary)
    expect(incoming).toHaveLength(1)
    expect(incoming[0].fadeIn).toBe(1)
    // The sound crossing the boundary is cut 1 s in, fading out as the next fades in.
    for (const e of outgoing) {
      expect(e.start + e.duration).toBeCloseTo(boundary + 1, 6)
      expect(e.fadeOut).toBeCloseTo(1, 6)
    }
  })
})

describe('stateless director', () => {
  const layers = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((n) => [n, {}]))
  const cfg = { maxLayers: 3, minDuration: 30, maxDuration: 90 }

  test('at most maxLayers layers (one more during an "over" handover), never the same layer twice', () => {
    const d = createDirector(layers, cfg, 'dir')
    for (let t = T; t < T + 3600; t += 1.7) {
      const active = d.activationsInRange(t, t + 1e-6)
      expect(active.length).toBeLessThanOrEqual(3 + 1)
      expect(new Set(active.map((a) => a.layer)).size).toBe(active.length)
    }
  })

  test('activations last about minDuration..maxExtended and lanes are mostly busy', () => {
    const d = createDirector(layers, cfg, 'dir')
    const all = d.activationsInRange(T, T + 7200)
    for (const a of all) {
      // Handovers move each edge by at most a quarter of a piece; repeats
      // extend up to maxExtended (default 2 x maxDuration).
      expect(a.duration).toBeGreaterThanOrEqual(30 / 2 - 1e-9)
      expect(a.duration).toBeLessThanOrEqual(2 * 90 + 2 * (90 / 4) + 1e-9)
    }
    // A lane rests only when every other layer is busy in another lane (or
    // near one of its handovers); with a pool of layers that is rare.
    const pool = Object.fromEntries('abcdefghijkl'.split('').map((n) => [n, {}]))
    // Realistic lengths: "under" handover gaps (20-40 s) are a small share
    // of a 3-6 min layer (with 30-90 s pieces they dominate).
    const real = createDirector(pool, { maxLayers: 3, minDuration: 180, maxDuration: 360, maxExtended: 720 }, 'dir')
    let samples = 0
    let full = 0
    for (let t = T + 100; t < T + 20000; t += 13) {
      samples++
      const n = real.activationsInRange(t, t + 1e-6).length
      expect(n).toBeGreaterThanOrEqual(2) // one under at most
      if (n >= 3) full++
    }
    expect(full / samples).toBeGreaterThan(0.75)
  })

  test('lanes change at different times, not all at once', () => {
    const d = createDirector(layers, cfg, 'dir')
    const starts = d.activationsInRange(T, T + 3600).map((a) => a.activationTime)
    const counts = new Map()
    for (const s of starts) counts.set(s, (counts.get(s) ?? 0) + 1)
    expect(Math.max(...counts.values())).toBe(1)
  })

  test('intensity is continuous: every activation starts and ends at 0', () => {
    const d = createDirector(layers, { ...cfg, fadeOutDuration: 10 }, 'dir')
    for (const a of d.activationsInRange(T, T + 3600)) {
      expect(d.intensityAt(a.layer, a.activationTime)).toBeCloseTo(0, 6)
      expect(d.intensityAt(a.layer, a.retirement - 1e-6)).toBeLessThan(0.01)
    }
  })
})
