/**
 * Position modes (design-gap intent 12): a fixed spot (a number, -1 left to 1
 * right), alternating sides, and near the centre, on a layer, a set or a key.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 120 }
const files = () => ({
  validFiles: { a: ['a1.ogg', 'a2.ogg'], b: ['b1.ogg', 'b2.ogg'] },
  playCounts: { a: {}, b: {} },
  lastPlayedFiles: { a: null, b: null },
  durations: { a: [1, 1.5], b: [1.2, 0.8] },
})
const base = (extra = {}) => ({ sets: { a: { files: ['a1.ogg', 'a2.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 4 }], ...extra })

function played(json, seed = 'pos', fs = files()) {
  const layer = { ...compileLayer(json), isConstant: true }
  const ss = createSoundscape({ config: { ...config, seed }, director: {}, layers: { l: layer } }, { l: fs }, { director: { intensityAt: () => 1, activationsInRange: () => [] } })
  return ss.eventsInWindow(T, T + 600, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}

describe('position modes', () => {
  test('the new values are valid and round-trip', () => {
    for (const position of [-1, 0.4, 'near-centre', 'alternate']) {
      const json = base({ position })
      expect(checkLayer(json, {})).toEqual([])
      expect(decompileLayer(compileLayer(json)).position).toEqual(position)
    }
    expect(checkLayer(base({ position: 1.5 }), {}).length).toBeGreaterThan(0)
    const json = base({ sets: { a: { files: ['a1.ogg'], position: -0.5 } }, intensity: [{ at: 0, volume: 1, spacing: 4, position: 'alternate', sets: { a: { position: 1 } } }] })
    expect(checkLayer(json, {})).toEqual([])
    expect(decompileLayer(compileLayer(json))).toMatchObject({ sets: { a: { position: -0.5 } }, intensity: [{ position: 'alternate', sets: { a: { position: 1 } } }] })
  })

  test('a fixed spot: every sound there', () => {
    const ev = played(base({ position: -0.8 }))
    expect(ev.length).toBeGreaterThan(20)
    ev.forEach((e) => expect(e.pan).toBe(-0.8))
  })

  test('alternate: sounds swap sides, first side varies by appearance', () => {
    const firstSides = new Set()
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const ev = played(base({ position: 'alternate' }), seed)
      const epochs = new Map()
      for (const e of ev) {
        const k = Math.floor(e.start / config.constantEpoch)
        if (!epochs.has(k)) epochs.set(k, [])
        epochs.get(k).push(e)
      }
      for (const run of epochs.values()) {
        firstSides.add(Math.sign(run[0].pan))
        run.forEach((e) => expect(Math.abs(e.pan)).toBeGreaterThanOrEqual(0.3))
        for (let i = 1; i < run.length; i++) expect(Math.sign(run[i].pan)).toBe(-Math.sign(run[i - 1].pan))
      }
    }
    expect(firstSides).toEqual(new Set([-1, 1]))
  })

  test('alternate in an in-turn layer: each sound on the other side', () => {
    const json = base({ play: 'in-turn', position: 'alternate', sets: { a: { files: ['a1.ogg', 'a2.ogg'] }, b: { files: ['b1.ogg', 'b2.ogg'] } } })
    const ev = played(json).filter((e) => e.start < T + config.constantEpoch)
    expect(ev.length).toBeGreaterThan(5)
    for (let i = 1; i < ev.length; i++) expect(Math.sign(ev[i].pan)).toBe(-Math.sign(ev[i - 1].pan))
  })

  test('near centre: a new spot each sound, close to the middle', () => {
    const pans = played(base({ position: 'near-centre' })).map((e) => e.pan)
    pans.forEach((p) => expect(Math.abs(p)).toBeLessThanOrEqual(0.25))
    expect(new Set(pans).size).toBeGreaterThan(10)
  })

  test("a set's fixed spot wins over the layer's mode; fixed spots blend between keys", () => {
    const two = base({
      position: 'alternate',
      sets: { a: { files: ['a1.ogg', 'a2.ogg'], position: 1 }, b: { files: ['b1.ogg', 'b2.ogg'] } },
    })
    const ev = played(two)
    ev.filter((e) => e.set === 'a').forEach((e) => expect(e.pan).toBe(1))
    expect(ev.filter((e) => e.set === 'b').length).toBeGreaterThan(5)
    const layer = compileLayer(base({ intensity: [{ at: 0, volume: 1, spacing: 4, position: -1 }, { at: 2, position: 1 }] }))
    const mid = { ...layer, isConstant: true }
    const ss = createSoundscape({ config: { ...config, seed: 'k' }, director: {}, layers: { l: mid } }, { l: files() }, { director: { intensityAt: () => 1, activationsInRange: () => [] } })
    ss.eventsInWindow(T, T + 200, { includeEarlier: false }).forEach((e) => expect(e.pan).toBeCloseTo(0, 6))
  })

  test('existing modes are unchanged', () => {
    expect(played(base({ position: 'centre' })).every((e) => e.pan === undefined)).toBe(true)
  })
})
