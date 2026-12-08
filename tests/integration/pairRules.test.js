/**
 * Tag pair rules (TAGS-SPEC draft 3): `together` is the exact share of an
 * appearance's that have the other tag alongside (a failed roll keeps it
 * away; a successful one brings a companion into the lane above), and
 * `overlap` places the companion. Companions take a lane, so the number of
 * layers never grows.
 */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'
import { compileProject } from '../../src/project/compile.js'

const T = 1_764_000_000
const H = 3600
const layers = {
  a: { tags: ['x'] },
  b1: { tags: ['y'] },
  b2: { tags: ['y'] },
  ...Object.fromEntries('cdefgh'.split('').map((n) => [n, {}])),
}
const base = { mode: 'v2', maxLayers: 3, minDuration: 180, maxDuration: 360, maxExtended: 720 }
/** A companion that carries on from a same-layer companion just before it (its start moved to that one's end). */
const chained = (c, acts) => acts.some((p) => p !== c && p.companion && p.lane === c.lane && p.layer === c.layer && Math.abs(p.retirement - c.activationTime) < 1e-6)
const overlapOf = (p, q) => Math.max(0, Math.min(p.retirement, q.retirement) - Math.max(p.activationTime, q.activationTime))

function stats(together, overlap = 1, seed = 'pairs', hours = 96) {
  const d = createDirector(layers, { ...base, tagPairs: [{ a: 'x', b: 'y', together, overlap }] }, seed)
  const acts = d.activationsInRange(T, T + hours * H)
  const as = acts.filter((a) => a.layer === 'a' && a.activationTime > T + H && a.retirement < T + (hours - 1) * H)
  const ys = acts.filter((a) => a.layer === 'b1' || a.layer === 'b2')
  const withY = as.filter((a) => ys.some((y) => overlapOf(a, y) > 0))
  return { d, acts, as, ys, withY }
}

describe('pair rules', () => {
  test('compiled from tags.json `with`, one rule per pair', () => {
    const c = compileProject({ project: { render: {}, director: {} }, tags: { x: { with: { y: { together: 0.5 } } }, y: { with: { x: { together: 0.9 } } } }, layers: {} })
    expect(c.director.tagPairs).toEqual([{ a: 'x', b: 'y', together: 0.5, overlap: 1 }])
  })

  test('together 0.5: about half of its appearances have one, the rest none at all', () => {
    const { as, withY } = stats(0.5)
    expect(as.length).toBeGreaterThan(30)
    const share = withY.length / as.length
    expect(share).toBeGreaterThan(0.35)
    expect(share).toBeLessThan(0.65)
  })

  test('together 0: never at once; together 1: far more often than by chance', () => {
    expect(stats(0).withY.length).toBe(0)
    const none = createDirector(layers, base, 'pairs').activationsInRange(T, T + 96 * H)
    const chance = none.filter((a) => a.layer === 'a').filter((a) => none.some((y) => (y.layer === 'b1' || y.layer === 'b2') && overlapOf(a, y) > 0)).length / none.filter((a) => a.layer === 'a').length
    const always = stats(1)
    expect(always.withY.length / always.as.length).toBeGreaterThan(Math.max(0.85, chance))
  })

  test('a companion at overlap 1 shares its partner\'s span and fades; it takes the lane above', () => {
    const { acts, d } = stats(1)
    const comps = acts.filter((a) => a.companion)
    expect(comps.length).toBeGreaterThan(5)
    for (const c of comps) {
      if (chained(c, acts)) expect(c.retirement).toBe(c.partner.retirement)
      else expect([c.activationTime, c.retirement]).toEqual([c.partner.activationTime, c.partner.retirement])
      expect(c.lane).toBe(c.partner.lane + 1)
      expect(d.fadesOf(c)).toEqual(d.fadesOf(c.partner))
      // Nothing else plays in its lane while it does, beyond a handover between companions.
      const same = acts.filter((x) => x !== c && x.lane === c.lane && overlapOf(x, c) > 0)
      for (const x of same) {
        expect(x.companion).toBe(true)
        expect(overlapOf(x, c)).toBeLessThanOrEqual(60) // a handover between companions (edges move with their partners)
      }
    }
  })

  test('overlap 0.5: the companion is shifted by a third of the length, before or after', () => {
    const { acts } = stats(1, 0.5)
    const comps = acts.filter((a) => a.companion && !chained(a, acts))
    expect(comps.length).toBeGreaterThan(5)
    const sides = new Set()
    for (const c of comps) {
      const shift = c.activationTime - c.partner.activationTime
      expect(Math.abs(Math.abs(shift) - c.partner.duration / 3)).toBeLessThan(1e-6)
      sides.add(Math.sign(shift))
    }
    expect(sides).toEqual(new Set([-1, 1]))
  })

  test('stateless: a short window agrees with a long one; a layer is never on twice', () => {
    const { acts } = stats(0.7, 0.5, 'st', 30)
    const cfg = { ...base, tagPairs: [{ a: 'x', b: 'y', together: 0.7, overlap: 0.5 }] }
    for (const a of acts.filter((x) => x.activationTime > T + 2 * H && x.retirement < T + 28 * H).filter((_, i) => i % 3 === 0)) {
      const t = (a.activationTime + a.retirement) / 2
      const fresh = createDirector(layers, cfg, 'st').activationsInRange(t, t + 1).find((x) => x.id === a.id)
      expect(fresh && [fresh.layer, fresh.activationTime, fresh.retirement]).toEqual([a.layer, a.activationTime, a.retirement])
    }
    const byLayer = {}
    for (const a of acts) (byLayer[a.layer] ??= []).push(a)
    for (const list of Object.values(byLayer)) {
      list.sort((p, q) => p.activationTime - q.activationTime)
      for (let i = 1; i < list.length; i++) expect(list[i].activationTime).toBeGreaterThanOrEqual(list[i - 1].retirement - 1e-6)
    }
  })
})

describe('pair rules: audit regressions', () => {
  test('two rules: never two companions in one lane at once (beyond a handover)', () => {
    const ls = { a: { tags: ['x'] }, b1: { tags: ['y'] }, z1: { tags: ['z'] }, ...Object.fromEntries('cdefgh'.split('').map((n) => [n, {}])) }
    for (const seed of ['p6', 'p7', 'p8']) {
      const acts = createDirector(ls, { ...base, maxLayers: 4, tagPairs: [{ a: 'x', b: 'y', together: 1, overlap: 1 }, { a: 'x', b: 'z', together: 1, overlap: 0.2 }] }, seed).activationsInRange(T, T + 48 * H)
      const comps = acts.filter((a) => a.companion)
      for (const c of comps) {
        for (const x of acts.filter((y) => y !== c && y.lane === c.lane && overlapOf(y, c) > 0)) expect(overlapOf(x, c)).toBeLessThanOrEqual(60)
      }
    }
  })
})
