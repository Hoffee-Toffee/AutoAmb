/**
 * Density curve (design-gap intent 32): more dynamic layers during highs.
 * Director `density: [{ at, layers }]` (V2): a point at 0 sets the base lanes;
 * each higher point opens extra lanes during every high that reaches it.
 */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'
import { createGlobalIntensity } from '../../src/director/globalIntensity.js'

const T = 1_764_000_000
const H = 3600
const layers = Object.fromEntries('abcdefghij'.split('').map((n) => [n, {}]))
const base = { mode: 'v2', maxLayers: 2, minDuration: 180, maxDuration: 360, maxExtended: 720 }
const SEED = 'density'
const ids = (acts) => acts.map((a) => `${a.id}|${a.layer}|${a.activationTime.toFixed(3)}|${a.retirement.toFixed(3)}`).sort()

describe('density curve', () => {
  test('without one, or with only a calm point equal to maxLayers, nothing changes', () => {
    const plain = createDirector(layers, base, SEED).activationsInRange(T, T + 6 * H)
    const same = createDirector(layers, { ...base, density: [{ at: 0, layers: 2 }] }, SEED).activationsInRange(T, T + 6 * H)
    expect(ids(same)).toEqual(ids(plain))
  })

  const d = createDirector(layers, { ...base, density: [{ at: 0, layers: 2 }, { at: 1.5, layers: 3 }, { at: 1.8, layers: 4 }] }, SEED)
  const g = createGlobalIntensity(undefined, SEED)
  const acts = d.activationsInRange(T, T + 24 * H)
  const high = acts.filter((a) => a.lane >= 2)

  test('base lanes are unchanged, and high lanes open during highs that reach them', () => {
    const plain = createDirector(layers, base, SEED).activationsInRange(T, T + 24 * H)
    expect(ids(acts.filter((a) => a.lane < 2))).toEqual(ids(plain))
    expect(d.highLanes).toEqual([1.5, 1.8])
    expect(high.filter((a) => a.lane === 2).length).toBeGreaterThan(20)
    expect(high.filter((a) => a.lane === 3).length).toBeGreaterThan(5)
    expect(high.filter((a) => a.lane === 3).length).toBeLessThan(high.filter((a) => a.lane === 2).length)
    // Every high lane stay covers a moment at or above its level, and opens only around one.
    for (const a of high) {
      const level = a.lane === 2 ? 1.5 : 1.8
      let peak = 0
      for (let t = a.activationTime; t <= a.retirement; t += 2) peak = Math.max(peak, g.at(t))
      expect(peak).toBeGreaterThanOrEqual(level - 0.01)
      expect(g.at(a.activationTime + 20 - 1)).toBeLessThan(level + 0.01)
    }
    // Every high that reaches 1.5 gets the third lane at its peak.
    for (const h of g.highsInRange(T + H, T + 23 * H).filter((x) => x.level >= 1.5)) {
      const mid = (h.top + h.holdEnd) / 2
      expect(high.some((a) => a.lane === 2 && a.activationTime <= mid && mid < a.retirement)).toBe(true)
    }
  })

  test('a layer is never on twice at once', () => {
    const byLayer = {}
    for (const a of acts) (byLayer[a.layer] ??= []).push(a)
    for (const list of Object.values(byLayer)) {
      list.sort((x, y) => x.activationTime - y.activationTime)
      for (let i = 1; i < list.length; i++) expect(list[i].activationTime).toBeGreaterThanOrEqual(list[i - 1].retirement - 1e-6)
    }
  })

  test('stateless: any window and a fresh director agree', () => {
    const fresh = createDirector(layers, { ...base, density: [{ at: 0, layers: 2 }, { at: 1.5, layers: 3 }, { at: 1.8, layers: 4 }] }, SEED)
    const mid = [T + 5 * H, T + 6 * H]
    const inMid = (list) => ids(list.filter((a) => a.activationTime < mid[1] && a.retirement > mid[0]))
    expect(inMid(fresh.activationsInRange(...mid))).toEqual(inMid(acts))
    const a = high[10]
    const t = (a.activationTime + a.retirement) / 2
    expect(fresh.activationAt(a.layer, t)?.id).toBe(a.id)
    expect(fresh.intensityAt(a.layer, t)).toBeGreaterThan(0)
  })

  test('stateless with dense highs too: a short window agrees with a long one', () => {
    const cfg = { ...base, global: { highs: { every: 120, chance: 0.95 } }, density: [{ at: 0, layers: 2 }, { at: 1.5, layers: 3 }, { at: 1.8, layers: 4 }] }
    for (const seed of ['s1', 's2', 's3']) {
      const long = createDirector(layers, cfg, seed).activationsInRange(T, T + 30 * H).filter((a) => a.lane >= 2)
      for (const a of long.filter((x) => x.activationTime > T + H && x.retirement < T + 29 * H)) {
        const t = (a.activationTime + a.retirement) / 2
        const short = createDirector(layers, cfg, seed).activationsInRange(t, t + 1).find((x) => x.id === a.id)
        expect(short && [short.layer, short.activationTime, short.retirement]).toEqual([a.layer, a.activationTime, a.retirement])
      }
    }
  })

  test('the why panel lists high lane choices', () => {
    const a = high[3]
    const choices = d.choicesInRange(a.activationTime, a.activationTime + 1)
    expect(choices.some((c) => c.lane === a.lane && c.chosen === a.layer)).toBe(true)
  })
})

describe('fewer layers at calm', () => {
  const g = createGlobalIntensity(undefined, SEED)
  const mean = (a) => {
    const n = Math.max(1, Math.round((a.retirement - a.activationTime) / 10))
    let s = 0
    for (let i = 0; i < n; i++) s += g.at(a.activationTime + ((i + 0.5) * (a.retirement - a.activationTime)) / n)
    return s / n
  }
  test('a lane opened at 0.6 only plays calm-free pieces; the calm lanes play as before', () => {
    const d = createDirector(layers, { ...base, density: [{ at: 0, layers: 2 }, { at: 0.6, layers: 3 }] }, SEED)
    const acts = d.activationsInRange(T, T + 24 * H)
    expect(d.lanes).toBe(3)
    const third = acts.filter((a) => a.lane === 2)
    const plain = createDirector(layers, base, SEED).activationsInRange(T, T + 24 * H)
    // The same picks; a handover edge can move (over / under alternate across all lanes).
    const same = new Set(ids(plain).map((x) => x.split('|').slice(0, 2).join('|')))
    const low = ids(acts.filter((a) => a.lane < 2)).map((x) => x.split('|').slice(0, 2).join('|'))
    expect(low.filter((x) => same.has(x)).length).toBeGreaterThan(low.length * 0.98)
    expect(third.length).toBeGreaterThan(10)
    // Each stay is made of pieces whose own mean reached 0.6; handovers move edges a little.
    for (const a of third) expect(mean(a)).toBeGreaterThan(0.5)
    // It rests at times: fewer stays than a lane that is always open.
    const open = createDirector(layers, { ...base, maxLayers: 3 }, SEED).activationsInRange(T, T + 24 * H).filter((a) => a.lane === 2)
    const time = (list) => list.reduce((s, a) => s + a.duration, 0)
    expect(time(third)).toBeLessThan(time(open) * 0.9)
  })
})

describe('density: audit regressions', () => {
  test('without a point at 0, maxLayers is the calm count', () => {
    const d = createDirector(layers, { ...base, density: [{ at: 0.6, layers: 3 }] }, SEED)
    const same = createDirector(layers, { ...base, density: [{ at: 0, layers: 2 }, { at: 0.6, layers: 3 }] }, SEED)
    expect(ids(d.activationsInRange(T, T + 12 * H))).toEqual(ids(same.activationsInRange(T, T + 12 * H)))
  })
})
