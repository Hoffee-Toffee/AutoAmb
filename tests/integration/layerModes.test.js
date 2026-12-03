/**
 * Layer options added with the content split: bursts (runs of sounds, e.g.
 * keypresses), holdSet (one set per activation, e.g. announcements from one
 * area), stems paired by piece name, and pickWeight below 1.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { createDirector } from '../../src/director/stateless.js'
import { pieceKey } from '../../src/scheduler/scheduler.js'
import { compileLayer } from '../../src/project/compile.js'

const T = 1_764_000_000
const director = { intensityAt: () => 1, activationsInRange: () => [] }
const files = (sets) => ({
  validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
  playCounts: Object.fromEntries(Object.keys(sets).map((s) => [s, {}])),
  lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((s) => [s, null])),
  durations: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, d]) => d)])),
})
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600 }
function played(layer, fileSets, seed, span = 590) {
  const mc = { config: { ...config, seed }, director: {}, layers: { l: { isConstant: true, category: '', ...layer } } }
  const ss = createSoundscape(mc, { l: files(fileSets) }, { director })
  return ss.eventsInWindow(T, T + span, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}
const keys = { main: Array.from({ length: 8 }, (_, i) => [`k${i}.ogg`, 0.1]) }

describe('burst', () => {
  const layer = {
    sets: { main: 'x' },
    burst: { count: [4, 8], gap: [0.1, 0.2] },
    intensity: { 0: { volume: 1, frequency: 1 / 10 } },
  }

  test('each trigger plays a run of count sounds, gap apart', () => {
    const events = played(layer, keys, 'keys')
    const runs = [[events[0]]]
    for (let i = 1; i < events.length; i++) {
      const d = events[i].start - events[i - 1].start
      if (d < 1) {
        expect(d).toBeGreaterThanOrEqual(0.1 - 1e-4)
        expect(d).toBeLessThanOrEqual(0.2 + 1e-4)
        runs.at(-1).push(events[i])
      } else runs.push([events[i]])
    }
    expect(runs.length).toBeGreaterThan(40)
    const inner = runs.slice(0, -1) // the last run may be cut by the window
    for (const r of inner) expect(r.length).toBeGreaterThanOrEqual(4)
    for (const r of inner) expect(r.length).toBeLessThanOrEqual(8)
    expect(new Set(inner.map((r) => r.length)).size).toBeGreaterThan(2) // counts vary
  })

  test('spacing from the end waits for the whole run', () => {
    const events = played({ ...layer, bufferBetweenSounds: true }, keys, 'end')
    for (let i = 1; i < events.length; i++) {
      const d = events[i].start - events[i - 1].start
      if (d >= 1) expect(d).toBeGreaterThanOrEqual(10 + 0.1 - 1e-3) // gap after the run ends
    }
  })

  test('a set can have its own burst', () => {
    const l = compileLayer({ folder: 'x', sets: { a: { files: ['a'], burst: { count: [2, 3], gap: [0.5, 1] } } }, intensity: [{ at: 0, spacing: 5 }] })
    expect(l.a_burst).toEqual({ count: [2, 3], gap: [0.5, 1] })
  })
})

describe('holdSet', () => {
  const sets = { north: [['n1', 5], ['n2', 5]], south: [['s1', 5], ['s2', 5]], east: [['e1', 5]] }
  const layer = { sets: { north: 'n', south: 's', east: 'e' }, holdSet: true, bufferBetweenSounds: true, intensity: { 0: { volume: 1, frequency: 1 / 5 } } }

  test('an activation (here: an epoch) keeps to one set, and different ones pick different sets', () => {
    const picked = new Set()
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const events = played(layer, sets, seed)
      expect(events.length).toBeGreaterThan(20)
      const used = new Set(events.map((e) => e.set))
      expect(used.size).toBe(1)
      picked.add([...used][0])
    }
    expect(picked.size).toBeGreaterThan(1)
  })
})

describe('stems pair by piece name', () => {
  test('pieceKey drops the track number and the stem number', () => {
    expect(pieceKey('41. Ch03 Post Tentacle Attack 02.mp3')).toBe(pieceKey('44. Ch03 Post Tentacle Attack 04.mp3'))
    expect(pieceKey('50. Chase 01-01.mp3')).not.toBe(pieceKey('55. Chase 02-01.mp3'))
    expect(pieceKey('72. Creepy 01a 01.mp3')).not.toBe(pieceKey('76. Creepy 01b 01.mp3'))
  })

  test('stems of one piece play together even when the sets list pieces in different orders, or one lacks a stem', () => {
    const stems = {
      0: [['1. A 01.mp3', 30], ['5. B 01.mp3', 30], ['9. C 01.mp3', 30]],
      1: [['10. C 02.mp3', 30], ['2. A 02.mp3', 30], ['6. B 02.mp3', 30]], // another order
      2: [['3. A 03.mp3', 30], ['11. C 03.mp3', 30]], // B has no third stem
    }
    const layer = { sets: { 0: 'x', 1: 'y', 2: 'z' }, cycleMode: 'stems', bufferBetweenSounds: true, intensity: { 0: { '0_volume': 1, '1_volume': 1, '2_volume': 1 } } }
    const events = played(layer, stems, 'mix', 1200)
    const byStart = {}
    for (const e of events) (byStart[e.start] ??= []).push(e.filename)
    const groups = Object.values(byStart)
    expect(groups.length).toBeGreaterThan(10)
    for (const g of groups) {
      expect(new Set(g.map(pieceKey)).size).toBe(1)
      expect(g.length).toBe(g.some((f) => f.includes(' B ')) ? 2 : 3)
    }
  })
})

describe('pickWeight below 1', () => {
  test('a layer at 0.25 plays about a quarter as much as one at 1', () => {
    const names = Array.from({ length: 12 }, (_, i) => `l${i}`)
    const layers = Object.fromEntries(names.map((n) => [n, { sets: {}, intensity: { 0: { volume: 1 } } }]))
    for (const n of names.slice(0, 4)) layers[n].pickWeight = 0.25
    const plan = createDirector(layers, { maxLayers: 2, minDuration: 120, maxDuration: 240 }, 'frac').activationsInRange(T, T + 14 * 24 * 3600)
    const time = (n) => plan.filter((a) => a.layer === n).reduce((s, a) => s + a.retirement - a.activationTime, 0)
    const low = names.slice(0, 4).reduce((s, n) => s + time(n), 0) / 4
    const full = names.slice(4).reduce((s, n) => s + time(n), 0) / 8
    expect(low / full).toBeGreaterThan(0.15)
    expect(low / full).toBeLessThan(0.4)
  })
})
