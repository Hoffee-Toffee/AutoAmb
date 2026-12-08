/** Per-layer stay length (E15): `stay: [min, max]` seconds, drawn per stay. */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'
import { compileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const H = 3600
const base = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, maxExtended: 1440 }
const mk = (extra) => ({ ...Object.fromEntries('bcdefgh'.split('').map((n) => [n, {}])), ...extra })

describe('stay length', () => {
  test('validates and compiles', () => {
    const json = { sets: { a: { files: ['a.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }], stay: [600, 900] }
    expect(checkLayer(json, {})).toEqual([])
    expect(compileLayer(json).stay).toEqual([600, 900])
  })

  test('long stays: a layer plays its stay, carrying on across pieces', () => {
    const acts = createDirector(mk({ m: { stay: [700, 900] } }), base, 'stay').activationsInRange(T, T + 48 * H)
    const ms = acts.filter((a) => a.layer === 'm' && a.activationTime > T + H)
    expect(ms.length).toBeGreaterThan(5)
    const lens = ms.map((a) => a.duration)
    // Most reach their drawn length (an anchor slot or a busy layer can stop one short); none is longer than 900 s.
    expect(lens.filter((l) => l >= 650).length).toBeGreaterThan(lens.length * 0.6)
    for (const l of lens) expect(l).toBeLessThanOrEqual(900 + 1e-6)
    const plain = createDirector(mk({ m: {} }), base, 'stay').activationsInRange(T, T + 48 * H).filter((a) => a.layer === 'm')
    const avg = (l) => l.reduce((s, a) => s + a.duration, 0) / l.length
    expect(avg(ms)).toBeGreaterThan(avg(plain) * 1.4)
  })

  test('short stays end early', () => {
    const acts = createDirector(mk({ m: { stay: [60, 90] } }), base, 'stay').activationsInRange(T, T + 48 * H)
    const ms = acts.filter((a) => a.layer === 'm')
    expect(ms.length).toBeGreaterThan(5)
    for (const a of ms) expect(a.duration).toBeLessThanOrEqual(90 + 1e-6)
  })

  test('stateless: a fresh director over a short window agrees', () => {
    const layers = mk({ m: { stay: [500, 800] } })
    const acts = createDirector(layers, base, 'st2').activationsInRange(T, T + 24 * H).filter((a) => a.layer === 'm' && a.activationTime > T + 2 * H && a.retirement < T + 22 * H)
    for (const a of acts) {
      const t = (a.activationTime + a.retirement) / 2
      const f = createDirector(layers, base, 'st2').activationAt('m', t)
      expect(f && [f.activationTime, f.retirement]).toEqual([a.activationTime, a.retirement])
    }
  })
})
