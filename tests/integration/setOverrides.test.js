/**
 * Per-set and per-point pitch and position, and per-set jitter, spacingFrom
 * and crossfade (design-gap audit #5): a set's value wins over its layer's;
 * pitch ranges blend between points, position switches at a point.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { valueAt } from '../../src/utils/intensity.js'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600 }
const files = () => ({
  validFiles: { bed: ['bed1.ogg', 'bed2.ogg'], hit: ['hit1.ogg', 'hit2.ogg', 'hit3.ogg'] },
  playCounts: { bed: {}, hit: {} },
  lastPlayedFiles: { bed: null, hit: null },
  durations: { bed: [20, 25], hit: [2, 3, 1.5] },
})

/** Every event of a layer in 5 minutes, at a fixed intensity. */
function played(json, { intensity = 1, seed = 'set-overrides' } = {}) {
  const layer = { ...compileLayer({ always: true, sets: { bed: { files: ['x'] }, hit: { files: ['y'] } }, ...json }), category: '' }
  const mc = { config: { ...config, seed }, director: {}, layers: { l: layer } }
  const director = { intensityAt: () => intensity, activationsInRange: () => [] }
  const ss = createSoundscape(mc, { l: files() }, { director })
  return ss.eventsInWindow(T, T + 300, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}
const of = (events, set) => events.filter((e) => e.set === set)

describe('compile', () => {
  const json = {
    sets: {
      bed: { files: ['a/b.ogg'], crossfade: 3, spacingFrom: 'end', position: 'centre' },
      hit: { files: ['a/c.ogg'], spacing: 30, jitter: 5, pitch: [0.9, 1.1], position: 'per-sound', spacingFrom: 'start', crossfade: 0 },
    },
    intensity: [
      { at: 0, pitch: [1, 1], position: 'centre', sets: { hit: { jitter: 2, pitch: [0.8, 0.9], position: 'per-appearance' } } },
      { at: 2, pitch: [1.2, 1.3] },
    ],
  }

  test('maps set and point values to the engine keys', () => {
    const c = compileLayer(json)
    expect(c.hit_pitchSpeedRange).toEqual([0.9, 1.1])
    expect(c.hit_directionality).toBe('unique')
    expect(c.hit_variance).toBe(5)
    expect(c.hit_bufferBetweenSounds).toBe(false)
    expect(c.bed_bufferBetweenSounds).toBe(true)
    expect(c.hit_crossfade).toBe(0)
    expect(c.intensity[0]).toMatchObject({ pitchSpeedRange: [1, 1], directionality: 'none', hit_variance: 2, hit_directionality: 'shared' })
  })

  test('round-trips through decompile', () => {
    const c = compileLayer(json)
    expect(compileLayer(decompileLayer(c))).toEqual(c)
  })

  test('pitch ranges blend between points; position switches at a point', () => {
    const c = compileLayer(json)
    const [lo, hi] = valueAt(c, 'bed', 'pitchSpeedRange', 1)
    expect(lo).toBeCloseTo(1.1, 9)
    expect(hi).toBeCloseTo(1.15, 9)
    // At each point the set's own value wins; between, it blends to the next point's.
    expect(valueAt(c, 'hit', 'pitchSpeedRange', 0)).toEqual([0.8, 0.9])
    expect(valueAt(c, 'hit', 'pitchSpeedRange', 1)).toEqual([1, 1.1])
    expect(valueAt(c, 'hit', 'directionality', 1.5)).toBe('shared')
    expect(valueAt(c, 'bed', 'directionality', 1.5)).toBe('none')
  })
})

describe('in the engine', () => {
  test("a set's position overrides the layer's both ways", () => {
    const events = played({
      position: 'per-appearance',
      sets: { bed: { files: ['x'], position: 'centre', spacingFrom: 'end' }, hit: { files: ['y'], spacing: 10, position: 'per-sound' } },
    })
    expect(of(events, 'bed').length).toBeGreaterThan(0)
    for (const e of of(events, 'bed')) expect(e.pan).toBeUndefined()
    const pans = new Set(of(events, 'hit').map((e) => e.pan))
    expect(pans.size).toBeGreaterThan(3)
  })

  test('a per-appearance set in a centred layer gets one spot', () => {
    const events = played({ sets: { bed: { files: ['x'], spacingFrom: 'end' }, hit: { files: ['y'], spacing: 10, position: 'per-appearance' } } })
    for (const e of of(events, 'bed')) expect(e.pan).toBeUndefined()
    const pans = new Set(of(events, 'hit').map((e) => e.pan))
    expect(pans.size).toBe(1)
    expect([...pans][0]).toBeTypeOf('number')
  })

  test("a set's pitch overrides the layer's; pitch follows the points", () => {
    const events = played({
      pitch: [1, 1],
      sets: { bed: { files: ['x'] }, hit: { files: ['y'], spacing: 10, pitch: [0.5, 0.6] } },
    })
    for (const e of of(events, 'bed')) expect(e.pitchSpeedFactor).toBe(1)
    for (const e of of(events, 'hit')) expect(e.pitchSpeedFactor).toBeGreaterThanOrEqual(0.5)
    for (const e of of(events, 'hit')) expect(e.pitchSpeedFactor).toBeLessThanOrEqual(0.6)

    const high = played({ sets: { bed: { files: ['x'] }, hit: { files: ['y'], spacing: 10 } }, intensity: [{ at: 0, pitch: [1, 1] }, { at: 2, pitch: [2, 2] }] }, { intensity: 1.5 })
    for (const e of high) expect(e.pitchSpeedFactor).toBeCloseTo(1.75, 9)
  })

  test('a bed and one-shots in one layer: each set keeps its own clock settings', () => {
    const events = played({
      spacingFrom: 'end', crossfade: 4, spacing: 0, jitter: 0,
      sets: { bed: { files: ['x'] }, hit: { files: ['y'], spacingFrom: 'start', spacing: 30, crossfade: 0 } },
    })
    const bed = of(events, 'bed')
    for (let i = 1; i < bed.length; i++) {
      expect(bed[i].start).toBeCloseTo(bed[i - 1].start + bed[i - 1].duration - 4, 3) // overlapped by the crossfade
    }
    const hit = of(events, 'hit')
    expect(hit.length).toBeGreaterThan(5)
    for (let i = 1; i < hit.length; i++) expect(hit[i].start - hit[i - 1].start).toBeCloseTo(30, 3) // a steady clock
    for (const e of hit) expect(e.fadeIn).toBeUndefined() // no crossfade fades
    for (const e of bed.slice(1)) expect(e.fadeIn).toBe(4)
  })
})
