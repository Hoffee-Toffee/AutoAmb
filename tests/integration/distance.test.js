/**
 * Distance (design-gap intent 15): 0 close to 1 far, a number or a range, on
 * the layer, a set, a response key or a key's set, combined like spacing.
 * Ranges are drawn per sound or per appearance.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 120 }
const files = () => ({
  validFiles: { a: ['a1.ogg', 'a2.ogg'], b: ['b1.ogg'] },
  playCounts: { a: {}, b: {} },
  lastPlayedFiles: { a: null, b: null },
  durations: { a: [1, 1.5], b: [1.2] },
})
const base = (extra = {}) => ({ sets: { a: { files: ['a1.ogg', 'a2.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 4 }], ...extra })

function played(json, { seed = 'd', intensity = 1, span = 600 } = {}) {
  const layer = { ...compileLayer(json), isConstant: true }
  const ss = createSoundscape({ config: { ...config, seed }, director: {}, layers: { l: layer } }, { l: files() }, { director: { intensityAt: () => intensity, activationsInRange: () => [] } })
  return ss.eventsInWindow(T, T + span, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}
const epochOf = (e) => Math.floor(e.start / config.constantEpoch)

describe('distance', () => {
  test('valid everywhere, and round-trips', () => {
    const json = base({
      distance: 0.4,
      distanceVaries: 'per-appearance',
      sets: { a: { files: ['a1.ogg'], distance: [0.2, 0.9], distanceVaries: 'per-sound' } },
      intensity: [{ at: 0, volume: 1, spacing: 4, distance: 1, sets: { a: { distance: [0, 0.5] } } }],
    })
    expect(checkLayer(json, {})).toEqual([])
    expect(decompileLayer(compileLayer(json))).toMatchObject({
      distance: 0.4, distanceVaries: 'per-appearance',
      sets: { a: { distance: [0.2, 0.9], distanceVaries: 'per-sound' } },
      intensity: [{ distance: 1, sets: { a: { distance: [0, 0.5] } } }],
    })
    expect(checkLayer(base({ distance: 1.2 }), {}).length).toBeGreaterThan(0)
  })

  test('none set: no distance, and the same sounds as before', () => {
    const ev = played(base())
    expect(ev.every((e) => e.distance === undefined)).toBe(true)
    const near = played(base({ distance: 0 }))
    expect(near.map((e) => [e.start, e.filename])).toEqual(ev.map((e) => [e.start, e.filename]))
    expect(near.every((e) => e.distance === 0)).toBe(true) // worked out, renders as recorded
  })

  test('a number: every sound there; a set wins over its layer', () => {
    played(base({ distance: 0.6 })).forEach((e) => expect(e.distance).toBe(0.6))
    const two = base({ distance: 0.6, sets: { a: { files: ['a1.ogg', 'a2.ogg'], distance: 0.2 }, b: { files: ['b1.ogg'] } } })
    const ev = played(two)
    ev.filter((e) => e.set === 'a').forEach((e) => expect(e.distance).toBe(0.2))
    ev.filter((e) => e.set === 'b').forEach((e) => expect(e.distance).toBe(0.6))
  })

  test('a range per sound draws from the sound itself: the same sounds play as without it', () => {
    const plain = played(base())
    const ranged = played(base({ distance: [0.3, 0.8] }))
    expect(ranged.map((e) => [e.start, e.filename])).toEqual(plain.map((e) => [e.start, e.filename]))
  })

  test('a range per sound: spread within it', () => {
    const d = played(base({ distance: [0.3, 0.8] })).map((e) => e.distance)
    d.forEach((x) => { expect(x).toBeGreaterThanOrEqual(0.3); expect(x).toBeLessThanOrEqual(0.8) })
    expect(new Set(d).size).toBeGreaterThan(20)
  })

  test('a range per appearance: one distance each time it comes in', () => {
    const ev = played(base({ distance: [0.3, 0.8], distanceVaries: 'per-appearance' }))
    const byEpoch = new Map()
    for (const e of ev) (byEpoch.get(epochOf(e)) ?? byEpoch.set(epochOf(e), new Set()).get(epochOf(e))).add(e.distance)
    for (const s of byEpoch.values()) expect(s.size).toBe(1)
    expect(new Set([...byEpoch.values()].map((s) => [...s][0])).size).toBeGreaterThan(2)
  })

  test('keys blend with intensity: far at calm, close at a high', () => {
    const json = base({ intensity: [{ at: 0, volume: 1, spacing: 4, distance: 1 }, { at: 2, distance: 0 }] })
    played(json, { intensity: 0 }).forEach((e) => expect(e.distance).toBe(1))
    played(json, { intensity: 1 }).forEach((e) => expect(e.distance).toBe(0.5))
    played(json, { intensity: 2 }).forEach((e) => expect(e.distance).toBe(0))
  })
})
