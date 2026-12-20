/** Layer arc (a layer's own climb from 0 to 2 over each stay) and lifetime presets (short / normal / long stays). */
import { describe, test, expect } from 'vitest'
import { ARC_SHAPES, arcValue, createDirector, lifetimeStay } from '../../src/director/stateless.js'
import { compileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'

const T = 1_764_000_000
const H = 3600
const base = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const mk = (extra) => ({ ...Object.fromEntries('bcdefgh'.split('').map((n) => [n, {}])), ...extra })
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

  test('over each stay it climbs from 0 to 2, never falling back, whatever the global level does', () => {
    expect(acts.length).toBeGreaterThan(3)
    for (const a of acts) {
      let last = -1
      for (let t = a.activationTime; t < a.retirement; t += 5) {
        const i = d.intensityAt('m', t)
        expect(i).toBeGreaterThanOrEqual(last - 1e-9)
        last = i
      }
      expect(d.intensityAt('m', a.activationTime + 1e-3)).toBeLessThan(0.05)
      // At its peak as it starts to leave (its fade-out), and held there.
      expect(d.intensityAt('m', a.retirement - d.fadesOf(a).fadeOut)).toBeCloseTo(2, 6)
      expect(d.intensityAt('m', a.retirement - 1e-3)).toBeCloseTo(2, 6)
    }
  })

  test('stays arc differently (variety), and a fresh director agrees (stateless)', () => {
    const mid = acts.map((a) => d.intensityAt('m', a.activationTime + a.duration / 2))
    expect(new Set(mid.map((x) => x.toFixed(3))).size).toBeGreaterThan(1)
    const a = acts[1]
    const t = a.activationTime + a.duration / 3
    expect(createDirector(mk({ m: { arc: 'steady', arcRandom: 0.4 } }), base, 'arc').intensityAt('m', t)).toBe(d.intensityAt('m', t))
  })

  test('without an arc a layer follows the global level as before', () => {
    const plain = createDirector(mk({ m: {} }), base, 'arc')
    const a = plain.activationsInRange(T, T + 6 * H).find((x) => x.layer === 'm')
    const t = a.activationTime + a.duration / 2
    expect(plain.intensityAt('m', t)).toBeCloseTo(Math.max(0, Math.min(2, plain.globalAt(t))), 9)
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
