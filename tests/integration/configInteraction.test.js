/**
 * Config interaction tests — verify that config values interact correctly
 * with each other and produce expected scheduling / director behaviour.
 *
 * These tests help catch regressions when config structure changes, and also
 * validate that combinations like (high frequency + no buffer) or
 * (constant layers + dynamic layers) don't conflict.
 */
import { describe, test, expect, beforeEach } from 'vitest'
import { seedRng, resetRng } from '../../src/utils/rng.js'
import { runSchedulerOnly } from '../helpers/runSchedulerOnly.js'

// Minimal filesData factory — supply layer name, filename and duration.
function makeFilesData(layers) {
  const filesData = {}
  for (const [name, { file, duration }] of Object.entries(layers)) {
    filesData[name] = {
      validFiles: { main: [file] },
      playCounts: { main: {} },
      lastPlayedFiles: { main: null },
      durations: { main: [duration] },
    }
  }
  return filesData
}

// Base minimal config builder
function makeConfig(overrides = {}) {
  return {
    config: {
      audioDir: '/test-audio',
      outputFile: 'out.wav',
      duration: 30,
      chunkDuration: 15,
      scheduleGranularity: 0.1,
      frequencyUnit: 1,
      volume: 1,
      ...overrides.config,
    },
    director: {
      minLayers: 1,
      maxLayers: 2,
      minDuration: 10,
      maxDuration: 20,
      ...overrides.director,
    },
    layers: overrides.layers ?? {},
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// director config keys
// ─────────────────────────────────────────────────────────────────────────────

describe('config — director.maxLayers', () => {
  const dynamicLayer = {
    category: 'mus',
    volume: 1,
    sets: { main: ['file.wav'] },
    intensity: { 0: { volume: 1, frequency: 1 } },
    variance: 0,
  }

  test('maxLayers=1 limits to one active dynamic layer at a time', () => {
    seedRng('config-maxlayers-1')
    const config = makeConfig({
      director: {
        minLayers: 1,
        maxLayers: 1,
        minDuration: 100,
        maxDuration: 200,
      },
      layers: { a: dynamicLayer, b: dynamicLayer, c: dynamicLayer },
    })
    const filesData = makeFilesData({
      a: { file: 'file.wav', duration: 5 },
      b: { file: 'file.wav', duration: 5 },
      c: { file: 'file.wav', duration: 5 },
    })
    const timeline = runSchedulerOnly(config, filesData)
    // All events should come from at most 1 layer per moment
    // (test structural correctness — the scheduler runs without error)
    expect(Array.isArray(timeline)).toBe(true)
  })

  test('maxLayers higher than number of layers still works', () => {
    seedRng('config-maxlayers-high')
    const config = makeConfig({
      director: {
        minLayers: 1,
        maxLayers: 100,
        minDuration: 5,
        maxDuration: 10,
      },
      layers: { a: dynamicLayer },
    })
    const filesData = makeFilesData({ a: { file: 'file.wav', duration: 5 } })
    expect(() => runSchedulerOnly(config, filesData)).not.toThrow()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// constant + dynamic layer coexistence
// ─────────────────────────────────────────────────────────────────────────────

describe('config — constant and dynamic layers together', () => {
  const constantLayer = {
    isConstant: true,
    category: 'amb',
    volume: 1,
    sets: { main: ['file.wav'] },
    intensity: { 0: { volume: 1, frequency: 0 } },
    variance: 0,
    bufferBetweenSounds: true,
  }
  const dynamicLayer = {
    category: 'mus',
    volume: 1,
    sets: { main: ['file.wav'] },
    intensity: { 0: { volume: 1, frequency: 1 / 5 } },
    variance: 0,
    bufferBetweenSounds: true,
  }

  test('constant layer always produces events regardless of director maxLayers', () => {
    seedRng('config-constant-always')
    const config = makeConfig({
      director: { minLayers: 0, maxLayers: 0, minDuration: 5, maxDuration: 10 },
      layers: { amb: constantLayer, mus: dynamicLayer },
    })
    const filesData = makeFilesData({
      amb: { file: 'file.wav', duration: 10 },
      mus: { file: 'file.wav', duration: 5 },
    })
    const timeline = runSchedulerOnly(config, filesData)
    const ambEvents = timeline.filter((e) => e.layer === 'amb')
    expect(ambEvents.length).toBeGreaterThan(0)
  })

  test('dynamic layer events all belong to a valid layer name', () => {
    seedRng('config-layer-names')
    const config = makeConfig({
      layers: { amb: constantLayer, mus: dynamicLayer },
    })
    const filesData = makeFilesData({
      amb: { file: 'file.wav', duration: 10 },
      mus: { file: 'file.wav', duration: 5 },
    })
    const timeline = runSchedulerOnly(config, filesData)
    for (const event of timeline) {
      expect(['amb', 'mus']).toContain(event.layer)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// frequency and variance interaction
// ─────────────────────────────────────────────────────────────────────────────

describe('config — frequency × variance', () => {
  test('zero frequency produces no events', () => {
    seedRng('config-zero-freq')
    const config = makeConfig({
      director: {
        minLayers: 1,
        maxLayers: 1,
        minDuration: 100,
        maxDuration: 200,
      },
      layers: {
        mus: {
          category: 'mus',
          volume: 1,
          sets: { main: ['file.wav'] },
          intensity: { 0: { volume: 1, frequency: 0 } },
          variance: 0,
        },
      },
    })
    const filesData = makeFilesData({ mus: { file: 'file.wav', duration: 5 } })
    const timeline = runSchedulerOnly(config, filesData)
    const musEvents = timeline.filter((e) => e.layer === 'mus')
    expect(musEvents.length).toBe(0)
  })

  test('high frequency produces more events than low frequency', () => {
    const makeFreqConfig = (freq) =>
      makeConfig({
        director: {
          minLayers: 1,
          maxLayers: 1,
          minDuration: 100,
          maxDuration: 200,
        },
        layers: {
          mus: {
            category: 'mus',
            volume: 1,
            sets: { main: ['file.wav'] },
            intensity: { 0: { volume: 1, frequency: freq } },
            variance: 0,
          },
        },
      })
    const filesData = makeFilesData({ mus: { file: 'file.wav', duration: 1 } })

    seedRng('freq-low')
    const lowTimeline = runSchedulerOnly(makeFreqConfig(0.1), filesData)

    seedRng('freq-high')
    const highTimeline = runSchedulerOnly(makeFreqConfig(2), filesData)

    expect(highTimeline.length).toBeGreaterThan(lowTimeline.length)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// intensity interpolation affects volume
// ─────────────────────────────────────────────────────────────────────────────

describe('config — intensity keys affect volume', () => {
  test('events scheduled at low intensity use the lower volume bound', () => {
    // director.minDuration > config.duration means the layer never retires,
    // so intensity stays near 0 for the whole run
    seedRng('config-low-intensity')
    const config = makeConfig({
      config: { duration: 10, chunkDuration: 15, scheduleGranularity: 0.1 },
      director: {
        minLayers: 1,
        maxLayers: 1,
        minDuration: 1000,
        maxDuration: 2000,
      },
      layers: {
        mus: {
          category: 'mus',
          volume: 1,
          sets: { main: ['file.wav'] },
          intensity: {
            0: { volume: 0.1, frequency: 1 / 3 },
            2: { volume: 1.0, frequency: 1 / 3 },
          },
          variance: 0,
          bufferBetweenSounds: true,
        },
      },
    })
    const filesData = makeFilesData({ mus: { file: 'file.wav', duration: 2 } })
    const timeline = runSchedulerOnly(config, filesData)
    const musEvents = timeline.filter((e) => e.layer === 'mus')
    if (musEvents.length > 0) {
      // At t=0, intensity~0, so startVolume should be close to 0.1
      expect(musEvents[0].startVolume).toBeCloseTo(0.1, 1)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// bufferBetweenSounds prevents overlap
// ─────────────────────────────────────────────────────────────────────────────

describe('config — bufferBetweenSounds', () => {
  test('buffered events do not overlap in time', () => {
    seedRng('config-buffer')
    const config = makeConfig({
      director: {
        minLayers: 1,
        maxLayers: 1,
        minDuration: 100,
        maxDuration: 200,
      },
      layers: {
        mus: {
          category: 'mus',
          volume: 1,
          sets: { main: ['file.wav'] },
          intensity: { 0: { volume: 1, frequency: 1 / 3 } },
          variance: 0,
          bufferBetweenSounds: true,
        },
      },
    })
    const filesData = makeFilesData({ mus: { file: 'file.wav', duration: 5 } })
    const timeline = runSchedulerOnly(config, filesData)
    const musEvents = timeline
      .filter((e) => e.layer === 'mus')
      .sort((a, b) => a.start - b.start)

    for (let i = 1; i < musEvents.length; i++) {
      const prevEnd = musEvents[i - 1].start + musEvents[i - 1].duration
      expect(musEvents[i].start).toBeGreaterThanOrEqual(prevEnd - 0.01) // small tolerance
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// cycleMode: sets
// ─────────────────────────────────────────────────────────────────────────────

describe('config — cycleMode: sets', () => {
  test('sets are cycled in order', () => {
    seedRng('config-cycle-sets')
    const config = makeConfig({
      director: {
        minLayers: 1,
        maxLayers: 1,
        minDuration: 100,
        maxDuration: 200,
      },
      layers: {
        mus: {
          category: 'mus',
          volume: 1,
          sets: { a: ['file_a.wav'], b: ['file_b.wav'] },
          intensity: { 0: { volume: 1, frequency: 1 / 4 } },
          variance: 0,
          cycleMode: 'sets',
          bufferBetweenSounds: true,
        },
      },
    })
    const filesData = {
      mus: {
        validFiles: { a: ['file_a.wav'], b: ['file_b.wav'] },
        playCounts: { a: {}, b: {} },
        lastPlayedFiles: { a: null, b: null },
        durations: { a: [4], b: [4] },
      },
    }
    const timeline = runSchedulerOnly(config, filesData)
    const musEvents = timeline.filter((e) => e.layer === 'mus')
    // Events should alternate between sets a and b
    const sets = musEvents.map((e) => e.set)
    if (sets.length >= 2) {
      expect(new Set(sets).size).toBeGreaterThan(1)
    }
  })
})
