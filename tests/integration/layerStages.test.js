/**
 * Stages (which sets of a stems layer play at each intensity, switched loop by loop or at a file's split
 * points) and lifetime presets (short / normal / long stays).
 */
import { describe, test, expect } from 'vitest'
import { createDirector, lifetimeStay } from '../../src/director/stateless.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { inStage, stageIndex } from '../../src/utils/intensity.js'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const H = 3600
const base = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const mk = (extra) => ({ ...Object.fromEntries('bcdefgh'.split('').map((n) => [n, {}])), ...extra })

// A fight: stage 1 is a pad, stage 2 swaps it for a chase track; the drums play in every stage.
const fight = (extra = {}) => ({
  preset: 'stems',
  sets: { drums: { files: ['d.ogg'] }, pad: { files: ['p.ogg'] }, chase: { files: ['c.ogg'] } },
  intensity: [{ at: 0, sets: { drums: { volume: 1 }, pad: { volume: 0.8 }, chase: { volume: 0.8 } } }],
  stages: [{ at: 0, sets: { pad: { volume: 1 }, chase: { volume: 0 } } }, { at: 1, sets: { pad: { volume: 0 }, chase: { volume: 1 } } }],
  ...extra,
})

describe('stages: compiled and read', () => {
  test('validate with the switch settings; compile to a table by intensity; written out the same', () => {
    const json = fight({ switchAt: 'point', switchTo: 'same' })
    expect(checkLayer(json, {})).toEqual([])
    const c = compileLayer(json)
    expect(c.stageLevels).toEqual({ 0: { pad_volume: 1, chase_volume: 0 }, 1: { pad_volume: 0, chase_volume: 1 } })
    expect([c.switchAt, c.switchTo]).toEqual(['point', 'same'])
    // written out as a plain layer (make custom): the same stages
    const plain = { sets: json.sets, intensity: [{ at: 0, volume: 1, spacing: 5 }], stages: json.stages, switchAt: 'point' }
    const back = decompileLayer(compileLayer(plain))
    expect(back.stages).toEqual(json.stages)
    expect(compileLayer(back)).toEqual(compileLayer(plain))
  })

  test('the arc is gone: its settings no longer validate', () => {
    expect(checkLayer(fight({ arc: 'steady' }), {}).length).toBeGreaterThan(0)
    expect(checkLayer({ preset: 'bed', sets: { a: { files: ['a.ogg'] } }, tiers: [{ at: 0, set: 'a', volume: 1 }], tiersFollow: 'arc' }, {}).length).toBeGreaterThan(0)
  })

  test('the stage is the last point at or below the intensity; sets in no stage always play', () => {
    const c = compileLayer(fight())
    expect([0, 0.5, 0.99, 1, 2].map((v) => stageIndex(c, v))).toEqual([0, 0, 0, 1, 1])
    expect(inStage(c, 'pad', 0.5)).toBe(true)
    expect(inStage(c, 'chase', 0.5)).toBe(false)
    expect(inStage(c, 'chase', 1.5)).toBe(true)
    expect(inStage(c, 'drums', 0.5) && inStage(c, 'drums', 1.5)).toBe(true)
    expect(stageIndex(compileLayer({ ...fight(), stages: undefined }), 1)).toBe(-1)
  })
})

/**
 * The layer alone (always on, as the Studio plays one layer): intensity 0.5 until 100 s, then 1.5. The pad
 * and drums are 40 s files; the pad's split points are at 10, 20 and 30 s; the chase (40 s) has one at 5 s.
 */
function play(extra, { crossfade = 0.05 } = {}) {
  const json = fight({ crossfade, ...extra })
  const m = { ...compileLayer(json), category: '', fileList: false, isConstant: true, sets: { drums: 'x', pad: 'x', chase: 'x' } }
  const files = {
    validFiles: { drums: ['d.ogg'], pad: ['p.ogg'], chase: ['c.ogg'] },
    playCounts: { drums: {}, pad: {}, chase: {} },
    lastPlayedFiles: { drums: null, pad: null, chase: null },
    durations: { drums: [40], pad: [40], chase: [40] },
    options: { pad: { 'p.ogg': { points: [10, 20, 30] } }, chase: { 'c.ogg': { points: [5] } } },
  }
  const cfg = { config: { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, seed: 'stages', startTime: T, constantEpoch: 3600 }, director: {}, layers: { m } }
  const director = { intensityAt: (_, t) => (t - T < 100 ? 0.5 : 1.5), activationsInRange: () => [] }
  const ss = createSoundscape(cfg, { m: files }, { director })
  const events = ss.eventsInWindow(T, T + 240).filter((e) => e.layer === 'm')
  const starts = [...new Set(events.map((e) => e.start))].sort((a, b) => a - b)
  const rounds = starts.map((t) => ({ t: t - T, sets: events.filter((e) => e.start === t).map((e) => e.set).sort(), ev: events.filter((e) => e.start === t) }))
  return rounds
}
const chaseRound = (rounds) => rounds.find((r) => r.sets.includes('chase'))
const offsetOf = (r, set) => r.ev.find((e) => e.set === set).fileOffset ?? 0

describe('stages in the engine', () => {
  test('at the end of a loop (default): the pad plays its loops out, then the chase from its start', () => {
    const rounds = play({})
    expect(rounds[0].sets).toEqual(['drums', 'pad'])
    const c = chaseRound(rounds)
    // on a loop boundary: the third loop ends at 120 s less the crossfades
    expect(c.t).toBeGreaterThan(119.5)
    expect(c.t).toBeLessThan(120.01)
    expect(offsetOf(c, 'chase')).toBeCloseTo(0, 6)
    expect(c.sets).toEqual(['chase', 'drums'])
  })

  test('at a split point: the loop is cut at the first point once the intensity calls for the chase', () => {
    const rounds = play({ switchAt: 'point' })
    const c = chaseRound(rounds)
    // the loop from 79.9 s reaches the pad's point at 30 s (109.9 s) first with the intensity up (from 100 s)
    expect(c.t).toBeCloseTo(109.85, 2)
    const before = rounds.filter((r) => r.t < c.t).at(-1)
    for (const e of before.ev) expect(e.start + e.duration - T).toBeCloseTo(109.9, 2)
    expect(offsetOf(c, 'chase')).toBeCloseTo(0, 6)
  })

  test('next part from its first split point, or at the same place', () => {
    const atPoint = chaseRound(play({ switchAt: 'point', switchTo: 'point' }))
    expect(offsetOf(atPoint, 'chase')).toBeCloseTo(5, 6)
    // crossfade 2 s: the chase comes in 2 s before the cut, 28 s in, so it is at 30 s (as the pad was) at the cut
    const same = chaseRound(play({ switchAt: 'point', switchTo: 'same' }, { crossfade: 2 }))
    expect(offsetOf(same, 'chase')).toBeCloseTo(28, 3)
    const before = play({ switchAt: 'point', switchTo: 'same' }, { crossfade: 2 }).filter((r) => r.t < same.t).at(-1)
    expect(before.t + 30 - same.t).toBeCloseTo(2, 3)
  })

  test('the stems of a round start together, at the same place (aligned)', () => {
    for (const r of play({ switchAt: 'point', switchTo: 'same' })) expect(new Set(r.ev.map((e) => e.fileOffset ?? 0)).size).toBe(1)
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
    const json = { sets: { a: { files: ['a.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }], lifetime: 'long' }
    expect(checkLayer(json, {})).toEqual([])
    expect(compileLayer(json).lifetime).toBe('long')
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
