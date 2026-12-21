/** Layer arc (a layer's own climb from 0 to 2 over each stay) and lifetime presets (short / normal / long stays). */
import { describe, test, expect } from 'vitest'
import { ARC_SHAPES, arcValue, createDirector, lifetimeStay } from '../../src/director/stateless.js'
import { compileLayer, decompileLayer, expandPreset } from '../../src/project/compile.js'
import { stageGain } from '../../src/utils/intensity.js'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const H = 3600
const base = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const mk = (extra) => ({ ...Object.fromEntries('bcdefgh'.split('').map((n) => [n, {}])), ...extra })
const d0 = (a, f) => a.duration * f
const rnd = (seed) => (k) => ((Math.sin(seed * 97 + k * 13.7) * 10000) % 1 + 1) % 1

describe('arcValue', () => {
  test('every shape runs 0 → 2 and never falls back, whatever the variety', () => {
    for (const shape of ARC_SHAPES) {
      for (const random of [0, 0.3, 1]) {
        for (let seed = 1; seed <= 5; seed++) {
          let last = -1
          for (let i = 0; i <= 400; i++) {
            const y = arcValue(i / 400, shape, random, rnd(seed))
            expect(y).toBeGreaterThanOrEqual(last - 1e-12)
            last = y
          }
          expect(arcValue(0, shape, random, rnd(seed))).toBeCloseTo(0, 9)
          expect(arcValue(1, shape, random, rnd(seed))).toBeCloseTo(2, 9)
        }
      }
    }
  })

  test('the shapes differ where they should: early ahead of steady ahead of late; steps hold', () => {
    expect(arcValue(0.3, 'early')).toBeGreaterThan(arcValue(0.3, 'steady'))
    expect(arcValue(0.3, 'steady')).toBeGreaterThan(arcValue(0.3, 'late'))
    expect(arcValue(0.3, 'steps')).toBe(arcValue(0.4, 'steps')) // a plateau
    expect(arcValue(0.3, 'steps')).toBeCloseTo(0.5, 9) // the first step: a quarter of the way
  })

  test('variety moves the rises: two stays differ, 0 is the same every time', () => {
    expect(arcValue(0.5, 'steady', 0.6, rnd(1))).not.toBeCloseTo(arcValue(0.5, 'steady', 0.6, rnd(2)), 3)
    expect(arcValue(0.5, 'steady', 0, rnd(1))).toBe(arcValue(0.5, 'steady', 0, rnd(2)))
  })
})

describe('layer arc in the director', () => {
  const d = createDirector(mk({ m: { arc: 'steady', arcRandom: 0.4 } }), base, 'arc')
  const acts = d.activationsInRange(T, T + 24 * H).filter((a) => a.layer === 'm' && a.duration > 120)

  test('over each stay it climbs from 0 to 2, never falling back, peaking as it starts to leave', () => {
    expect(acts.length).toBeGreaterThan(3)
    for (const a of acts) {
      let last = -1
      for (let t = a.activationTime; t < a.retirement; t += 5) {
        const v = d.arcAt('m', t)
        expect(v).toBeGreaterThanOrEqual(last - 1e-9)
        last = v
      }
      expect(d.arcAt('m', a.activationTime + 1e-3)).toBeLessThan(0.05)
      expect(d.arcAt('m', a.retirement - d.fadesOf(a).fadeOut)).toBeCloseTo(2, 6)
      expect(d.arcAt('m', a.retirement - 1e-3)).toBeCloseTo(2, 6)
    }
  })

  test('separate from intensity: the layer still follows the global level', () => {
    const a = acts[0]
    const t = a.activationTime + a.duration / 2
    expect(d.intensityAt('m', t)).toBeCloseTo(Math.max(0, Math.min(2, d.globalAt(t))), 9)
    expect(createDirector(mk({ m: {} }), base, 'arc').arcAt('m', t)).toBeNull()
  })

  test('stays arc differently (variety), and a fresh director agrees (stateless)', () => {
    const mid = acts.map((a) => d.arcAt('m', a.activationTime + a.duration / 2))
    expect(new Set(mid.map((x) => x.toFixed(3))).size).toBeGreaterThan(1)
    const a = acts[1]
    const t = a.activationTime + a.duration / 3
    expect(createDirector(mk({ m: { arc: 'steady', arcRandom: 0.4 } }), base, 'arc').arcAt('m', t)).toBe(d.arcAt('m', t))
  })
})

describe('stages: tiers that follow the arc', () => {
  // As the Leviathan Remnant: a fight in parts, part 1 → 3 over each stay.
  const json = {
    preset: 'bed', tiersFollow: 'arc', arc: 'steps',
    sets: { part1: { files: ['p1.ogg'] }, part2: { files: ['p2.ogg'] }, part3: { files: ['p3.ogg'] } },
    tiers: [{ at: 0, set: 'part1', volume: 0.25 }, { at: 0.9, set: 'part2', volume: 0.3 }, { at: 1.6, set: 'part3', volume: 0.35 }],
  }

  test('validates; the tiers go in the arc table, intensity keeps the rest', () => {
    expect(checkLayer(json, {})).toEqual([])
    const c = compileLayer(json)
    expect(c.arcLevels[0]).toEqual({ part1_volume: 0.25, part2_volume: 0, part3_volume: 0 })
    expect(Object.values(c.intensity).every((l) => !('part1_volume' in l))).toBe(true)
  })

  test('each part plays at its point of the arc and fades into the next', () => {
    const c = compileLayer(json)
    expect([stageGain(c, 'part1', 0), stageGain(c, 'part2', 0)]).toEqual([0.25, 0])
    expect(stageGain(c, 'part2', 0.9)).toBeCloseTo(0.3, 9)
    expect(stageGain(c, 'part3', 2)).toBeCloseTo(0.35, 9)
    expect(stageGain(c, 'part1', 0.45)).toBeCloseTo(0.125, 9) // halfway to part 2
    expect(stageGain(c, 'part1', null)).toBe(1) // no arc (a preview director): as the intensity has it
    expect(stageGain(compileLayer({ ...json, tiersFollow: undefined }), 'part1', 1)).toBe(1) // tiers on intensity
  })

  test('written out as a plain layer (make custom), it compiles the same', () => {
    const plain = expandPreset(json)
    expect(plain.stages).toHaveLength(3)
    expect(checkLayer(plain, {})).toEqual([])
    expect(compileLayer(plain).arcLevels).toEqual(compileLayer(json).arcLevels)
    expect(decompileLayer(compileLayer(plain)).stages).toEqual(plain.stages)
  })

  test('in the engine: part 1 is heard early in a stay, part 3 at its end', () => {
    const files = (sets) => ({
      validFiles: Object.fromEntries(Object.entries(sets).map(([k, f]) => [k, f.map(([n]) => n)])),
      playCounts: Object.fromEntries(Object.keys(sets).map((k) => [k, {}])),
      lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((k) => [k, null])),
      durations: Object.fromEntries(Object.entries(sets).map(([k, f]) => [k, f.map(([, d]) => d)])),
    })
    const m = { ...compileLayer(json), category: '', fileList: false, sets: { part1: 'x', part2: 'x', part3: 'x' } }
    const other = { category: '', sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 0.05 } } }
    const mc = { config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'stages' }, director: base, layers: { m, b: other, c: other } }
    const ss = createSoundscape(mc, {
      m: files({ part1: [['p1.ogg', 160]], part2: [['p2.ogg', 160]], part3: [['p3.ogg', 60]] }),
      b: files({ main: [['fx.ogg', 2]] }),
      c: files({ main: [['fx.ogg', 2]] }),
    })
    const a = ss.director.activationsInRange(T, T + 12 * H).find((x) => x.layer === 'm' && x.duration > 200)
    const events = ss.eventsInWindow(a.activationTime, a.retirement).filter((e) => e.layer === 'm')
    const loudAt = (set, t) => {
      const e = events.find((x) => x.set === set && x.start <= t && t < x.start + x.duration)
      if (!e) return 0
      const env = e.volumeEnvelope
      return env.reduce((best, p) => (Math.abs(p.time - t) < Math.abs(best.time - t) ? p : best), env[0]).volume
    }
    const early = a.activationTime + d0(a, 0.15)
    const late = a.retirement - ss.director.fadesOf(a).fadeOut - 1
    expect(loudAt('part1', early)).toBeGreaterThan(loudAt('part3', early))
    expect(loudAt('part3', late)).toBeGreaterThan(loudAt('part1', late))
  })

  test('a layer whose tiers follow the arc climbs even without a shape', () => {
    const { arc, ...noShape } = json
    const d = createDirector({ ...mk({}), m: compileLayer(noShape) }, base, 'st')
    const a = d.activationsInRange(T, T + 12 * H).find((x) => x.layer === 'm')
    expect(d.arcAt('m', a.activationTime + a.duration / 2)).toBeGreaterThan(0)
  })
})

describe('stages in a stems layer: the arc swaps tracks, round by round', () => {
  const files = (sets) => ({
    validFiles: Object.fromEntries(Object.entries(sets).map(([k, f]) => [k, f.map(([n]) => n)])),
    playCounts: Object.fromEntries(Object.keys(sets).map((k) => [k, {}])),
    lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((k) => [k, null])),
    durations: Object.fromEntries(Object.entries(sets).map(([k, f]) => [k, f.map(([, d]) => d)])),
  })
  // A fight: stage 1 is two stems, stage 2 swaps the second for a chase track; the drums play throughout.
  const json = {
    preset: 'stems', arc: 'steady', arcRandom: 0, lifetime: 'long',
    sets: { drums: { files: ['d.ogg'] }, pad: { files: ['p.ogg'] }, chase: { files: ['c.ogg'] } },
    intensity: [{ at: 0, sets: { drums: { volume: 1 }, pad: { volume: 0.8 }, chase: { volume: 0.8 } } }],
    stages: [{ at: 0, sets: { pad: { volume: 1 }, chase: { volume: 0 } } }, { at: 1, sets: { pad: { volume: 0 }, chase: { volume: 1 } } }],
  }
  const m = { ...compileLayer(json), category: '', fileList: false, sets: { drums: 'x', pad: 'x', chase: 'x' } }
  const other = { category: '', sets: { main: 'x' }, intensity: { 0: { volume: 1, frequency: 0.05 } } }
  const mc = { config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'stems-stages' }, director: base, layers: { m, b: other, c: other } }
  const ss = createSoundscape(mc, {
    m: files({ drums: [['d.ogg', 40]], pad: [['p.ogg', 40]], chase: [['c.ogg', 30]] }),
    b: files({ main: [['fx.ogg', 2]] }),
    c: files({ main: [['fx.ogg', 2]] }),
  })
  const a = ss.director.activationsInRange(T, T + 12 * H).find((x) => x.layer === 'm' && x.duration > 300)
  const events = ss.eventsInWindow(a.activationTime, a.retirement).filter((e) => e.layer === 'm')
  const rounds = [...new Set(events.map((e) => e.start))].sort((x, y) => x - y).map((t) => events.filter((e) => e.start === t).map((e) => e.set).sort())

  test('early rounds play stage 1 (pad), later ones stage 2 (chase); drums every round; never back', () => {
    expect(rounds.length).toBeGreaterThan(4)
    for (const r of rounds) expect(r).toContain('drums')
    expect(rounds[0]).toEqual(['drums', 'pad'])
    expect(rounds.at(-1)).toEqual(['chase', 'drums'])
    const firstChase = rounds.findIndex((r) => r.includes('chase'))
    for (let i = firstChase; i < rounds.length; i++) expect(rounds[i]).not.toContain('pad')
  })

  test('the stems of a round start together, from the start of their files (aligned)', () => {
    for (const t of new Set(events.map((e) => e.start))) {
      const r = events.filter((e) => e.start === t)
      expect(new Set(r.map((e) => e.fileOffset ?? 0)).size).toBe(1)
    }
  })
})

describe('lifetime', () => {
  test('presets from the director lengths; normal is the director own', () => {
    expect(lifetimeStay('short', base)).toEqual([60, 120])
    expect(lifetimeStay('long', base)).toEqual([360, 720])
    expect(lifetimeStay('normal', base)).toBeUndefined()
    expect(lifetimeStay(undefined, base)).toBeUndefined()
  })

  test('validates and compiles', () => {
    const json = { sets: { a: { files: ['a.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }], lifetime: 'long', arc: 'late', arcRandom: 0.2 }
    expect(checkLayer(json, {})).toEqual([])
    const c = compileLayer(json)
    expect([c.lifetime, c.arc, c.arcRandom]).toEqual(['long', 'late', 0.2])
  })

  test('short stays are short, long ones long; a stay set by hand wins', () => {
    const avg = (layers) => {
      const ms = createDirector(layers, base, 'life').activationsInRange(T, T + 48 * H).filter((a) => a.layer === 'm')
      return { n: ms.length, avg: ms.reduce((s, a) => s + a.duration, 0) / ms.length, max: Math.max(...ms.map((a) => a.duration)) }
    }
    const short = avg(mk({ m: { lifetime: 'short' } }))
    const normal = avg(mk({ m: { lifetime: 'normal' } }))
    const long = avg(mk({ m: { lifetime: 'long' } }))
    expect(short.max).toBeLessThanOrEqual(120 + 1e-6)
    expect(long.avg).toBeGreaterThan(normal.avg * 1.3)
    expect(normal.avg).toBeGreaterThan(short.avg * 1.5)
    expect(avg(mk({ m: { lifetime: 'short', stay: [200, 220] } })).max).toBeLessThanOrEqual(220 + 1e-6)
    expect(avg(mk({ m: { lifetime: 'short', stay: [200, 220] } })).avg).toBeGreaterThan(150)
  })
})
