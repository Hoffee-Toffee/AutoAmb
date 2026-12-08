/** Set tags (TAGS-SPEC §3): with hold: set, the director picks the set to fit tag limits and pair rules. */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'

const T = 1_764_000_000
const H = 3600
const base = { mode: 'v2', maxLayers: 3, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const overlapOf = (p, q) => Math.max(0, Math.min(p.retirement, q.retirement) - Math.max(p.activationTime, q.activationTime))

describe('set tags', () => {
  test('compile keeps every set\'s tags for the director, and decompile gives them back', () => {
    const json = { sets: { calm: { files: ['a.ogg'] }, hunt: { files: ['b.ogg'], tags: ['hunter'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }], hold: 'set' }
    const c = compileLayer(json)
    expect(c.setTags).toEqual({ calm: [], hunt: ['hunter'] })
    expect(decompileLayer(c).sets.hunt.tags).toEqual(['hunter'])
    expect(compileLayer({ ...json, sets: { calm: { files: ['a.ogg'] } } }).setTags).toBeUndefined()
  })

  const music = { holdSet: true, setTags: { calm: [], hunt: ['hunter'] } }
  const others = Object.fromEntries('cdefgh'.split('').map((n) => [n, {}]))

  test('a held set counts towards limits: the hunter set never plays over another hunter', () => {
    const layers = { m: music, beast: { tags: ['hunter'] }, ...others }
    const acts = createDirector(layers, { ...base, tagLimits: { hunter: 1 } }, 'st').activationsInRange(T, T + 48 * H)
    const ms = acts.filter((a) => a.layer === 'm')
    expect(new Set(ms.map((a) => a.set))).toEqual(new Set(['calm', 'hunt']))
    for (const a of ms.filter((x) => x.set === 'hunt')) {
      for (const b of acts.filter((x) => x.layer === 'beast')) expect(overlapOf(a, b)).toBeLessThan(45) // a handover's reach at most
    }
  })

  test('pair rules steer the set: with the creature on, the hunt set is chosen', () => {
    const layers = { m: music, beast: { tags: ['creature'] }, ...others }
    const huntShare = (cfg) => {
      const acts = createDirector(layers, cfg, 'st').activationsInRange(T, T + 96 * H)
      const beasts = acts.filter((a) => a.layer === 'beast')
      const over = acts.filter((a) => a.layer === 'm' && !a.companion && beasts.some((b) => overlapOf(a, b) > 60))
      expect(over.length).toBeGreaterThan(5)
      return over.filter((a) => a.set === 'hunt').length / over.length
    }
    // Steering only sees what plays in lower lanes (the music is picked first otherwise).
    expect(huntShare({ ...base, tagPairs: [{ a: 'hunter', b: 'creature', together: 1, overlap: 1 }] })).toBeGreaterThan(huntShare(base) + 0.1)
  })

  test('the soundscape plays the set the director picked', () => {
    const layers = { m: { ...music, category: '', sets: { calm: 'x', hunt: 'y' }, intensity: { 0: { volume: 1, frequency: 1 / 20 } } }, ...Object.fromEntries('cdefgh'.split('').map((n) => [n, { category: '', sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 0.05 } } }])) }
    const f = (sets) => ({ validFiles: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, [v]])), playCounts: Object.fromEntries(Object.keys(sets).map((k) => [k, {}])), lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((k) => [k, null])), durations: Object.fromEntries(Object.keys(sets).map((k) => [k, [3]])) })
    const fd = { m: f({ calm: 'c.ogg', hunt: 'h.ogg' }), ...Object.fromEntries('cdefgh'.split('').map((n) => [n, f({ main: `${n}.ogg` })])) }
    const ss = createSoundscape({ config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'st' }, director: base, layers }, fd)
    const acts = ss.director.activationsInRange(T, T + 4 * H).filter((a) => a.layer === 'm')
    expect(acts.length).toBeGreaterThan(2)
    for (const a of acts) {
      const ev = ss.eventsInWindow(a.activationTime, a.activationTime + 60).filter((e) => e.layer === 'm' && e.start >= a.activationTime && e.start < a.retirement)
      expect(ev.length).toBeGreaterThan(0)
      for (const e of ev) expect(e.set).toBe(a.set)
    }
  })
})

describe('set tags: audit regressions', () => {
  test('a held set stays the same through a stay across slots (limits hold without other features)', () => {
    const layers = { m: { holdSet: true, setTags: { calm: [], hunt: ['hunter'] } }, beast: { tags: ['hunter'] }, ...Object.fromEntries('cdefgh'.split('').map((n) => [n, {}])) }
    let bad = 0
    for (let i = 0; i < 8; i++) {
      const acts = createDirector(layers, { ...base, tagLimits: { hunter: 1 } }, `s${i}`).activationsInRange(T, T + 48 * H)
      for (const a of acts.filter((x) => x.layer === 'm' && x.set === 'hunt')) for (const b of acts.filter((x) => x.layer === 'beast')) if (overlapOf(a, b) > 45) bad++
    }
    expect(bad).toBe(0)
  })
})
