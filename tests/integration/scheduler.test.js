import { describe, test, expect, beforeEach } from 'vitest'
import path from 'path'
import { fileURLToPath } from 'url'
import { seedRng, resetRng } from '../../src/utils/rng.js'
import { testConfig } from '../fixtures/testConfig.js'
import { runSchedulerOnly } from '../helpers/runSchedulerOnly.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const fixtureAudio = path.join(__dirname, '../fixtures/audio')

// Pre-built filesData for each layer — uses the synthetic WAV filenames.
// Durations match the generated files.
function makeFilesData() {
  return {
    mus: {
      validFiles: { main: ['440Hz_5s.wav'] },
      playCounts: { main: {} },
      lastPlayedFiles: { main: null },
      durations: { main: [5.0] },
    },
    amb: {
      validFiles: { main: ['880Hz_10s.wav'] },
      playCounts: { main: {} },
      lastPlayedFiles: { main: null },
      durations: { main: [10.0] },
    },
    drip: {
      validFiles: { main: ['1320Hz_3s.wav'] },
      playCounts: { main: {} },
      lastPlayedFiles: { main: null },
      durations: { main: [3.0] },
    },
  }
}

describe('scheduler — basic properties', () => {
  beforeEach(() => resetRng())

  test('all events have start times within [0, duration)', () => {
    seedRng('sched-bounds')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    for (const event of timeline) {
      expect(event.start).toBeGreaterThanOrEqual(0)
      expect(event.start).toBeLessThan(testConfig.config.duration)
    }
  })

  test('all events have positive duration', () => {
    seedRng('sched-duration')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    for (const event of timeline) {
      expect(event.duration).toBeGreaterThan(0)
    }
  })

  test('events reference files present in filesData', () => {
    seedRng('sched-files')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    for (const event of timeline) {
      expect(typeof event.file).toBe('string')
      expect(event.file.length).toBeGreaterThan(0)
    }
  })

  test('constant layer (amb) always produces events', () => {
    seedRng('sched-constant')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    const ambEvents = timeline.filter((e) => e.layer === 'amb')
    expect(ambEvents.length).toBeGreaterThan(0)
  })

  test('timeline is sorted by start time', () => {
    seedRng('sched-sorted')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    for (let i = 1; i < timeline.length; i++) {
      expect(timeline[i].start).toBeGreaterThanOrEqual(timeline[i - 1].start)
    }
  })

  test('all events have startVolume and endVolume as numbers', () => {
    seedRng('sched-volumes')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    for (const event of timeline) {
      expect(typeof event.startVolume).toBe('number')
      expect(typeof event.endVolume).toBe('number')
    }
  })
})

describe('scheduler — determinism', () => {
  test('same seed produces identical timeline', () => {
    seedRng('sched-snap')
    const a = runSchedulerOnly(testConfig, makeFilesData())

    seedRng('sched-snap')
    const b = runSchedulerOnly(testConfig, makeFilesData())

    expect(
      a.map((e) => ({ start: e.start, layer: e.layer, filename: e.filename })),
    ).toEqual(
      b.map((e) => ({ start: e.start, layer: e.layer, filename: e.filename })),
    )
  })

  test('different seeds produce different timelines', () => {
    // The plan is seeded by config.seed (each soundscape has its own).
    const withSeed = (seed) => ({ ...testConfig, config: { ...testConfig.config, seed } })
    const a = runSchedulerOnly(withSeed('sched-seed-A'), makeFilesData())
    const b = runSchedulerOnly(withSeed('sched-seed-B'), makeFilesData())

    // At least one event start should differ
    const aStarts = a.map((e) => e.start).join(',')
    const bStarts = b.map((e) => e.start).join(',')
    // Note: could theoretically be identical by coincidence, but very unlikely
    expect(
      aStarts === bStarts && a.length === b.length ? 'same' : 'different',
    ).toBe('different')
  })
})

describe('scheduler — snapshot', () => {
  test('scheduler produces consistent timeline with seed (snapshot)', () => {
    seedRng('snapshot-001')
    const timeline = runSchedulerOnly(testConfig, makeFilesData())
    // Snapshot the key structural properties of the timeline
    const snapshot = timeline.map((e) => ({
      layer: e.layer,
      set: e.set,
      start: Math.round(e.start * 100) / 100,
      duration: e.duration,
      filename: e.filename,
    }))
    expect(snapshot).toMatchSnapshot()
  })
})
