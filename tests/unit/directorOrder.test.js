/**
 * Director picks: each lane walks a shuffled order (every layer gets turns),
 * and a repeat pick extends the layer (one longer activation) rather than
 * retiring it and starting it again. Both stay stateless: any window gives
 * the same activations.
 */
import { describe, test, expect } from 'vitest'
import { createDirector } from '../../src/director/stateless.js'

const names = ['a', 'b', 'c', 'd', 'e', 'f']
const layers = Object.fromEntries(names.map((n) => [n, { sets: {}, intensity: { 0: { volume: 1 } } }]))
const cfg = { maxLayers: 3, minDuration: 180, maxDuration: 360, maxExtended: 720, transitionGap: [20, 40], transitionSpacing: 20 }
const T = 1_764_000_000
const H = 12 * 3600

describe('director order and extensions', () => {
  const plan = createDirector(layers, cfg, 'order').activationsInRange(T, T + H)

  test('handovers never swap outright: the new layer comes in before (over) or after (under) the old one leaves', () => {
    const byLane = {}
    for (const a of plan) (byLane[a.lane] ??= []).push(a)
    let over = 0
    let under = 0
    for (const list of Object.values(byLane)) {
      list.sort((x, y) => x.activationTime - y.activationTime)
      for (let i = 1; i < list.length; i++) {
        const d = list[i].activationTime - list[i - 1].retirement
        if (Math.abs(d) > 200) continue // the lane rested in between
        if (list[i].layer === list[i - 1].layer) continue // a long run carrying straight on
        expect(Math.abs(d)).toBeGreaterThanOrEqual(cfg.transitionGap[0] - 1e-6)
        if (d < 0) over++
        else under++
      }
    }
    expect(over).toBeGreaterThan(10)
    expect(under).toBeGreaterThan(10)
    expect(Math.abs(over - under) / (over + under)).toBeLessThan(0.35) // they balance out
  })

  test('no two starts or ends anywhere within transitionSpacing', () => {
    // A long run of one layer cut into blocks carries straight on: that
    // end/start pair is one continuing layer, not a transition.
    const continuing = (a, t) =>
      plan.some((b) => b !== a && b.lane === a.lane && b.layer === a.layer && Math.abs(b.activationTime - t) < 1e-6 || (b !== a && b.lane === a.lane && b.layer === a.layer && Math.abs(b.retirement - t) < 1e-6))
    const edges = plan
      .flatMap((a) => [a.activationTime, a.retirement].filter((t) => !continuing(a, t)))
      .filter((t) => t > T + 600 && t < T + H - 600)
      .sort((x, y) => x - y)
    for (let i = 1; i < edges.length; i++) {
      expect(edges[i] - edges[i - 1]).toBeGreaterThanOrEqual(cfg.transitionSpacing - 1e-6)
    }
  })

  test('no lane retires a layer and starts it again straight away', () => {
    const byLane = {}
    for (const a of plan) (byLane[a.lane] ??= []).push(a)
    for (const list of Object.values(byLane)) {
      list.sort((x, y) => x.activationTime - y.activationTime)
      for (let i = 1; i < list.length; i++) {
        // Back-to-back picks of one layer are merged; a run is only cut at
        // maxExtended, and then carries straight on (no gap, no fade-and-restart).
        const near = Math.abs(list[i].activationTime - list[i - 1].retirement) < 200
        if (near && list[i].layer === list[i - 1].layer) {
          expect(list[i].activationTime).toBeCloseTo(list[i - 1].retirement, 6)
        }
      }
    }
  })

  test('repeats extend a layer, up to maxExtended', () => {
    const longest = Math.max(...plan.map((a) => a.duration))
    expect(longest).toBeGreaterThan(cfg.maxDuration) // some were extended
    expect(longest).toBeLessThanOrEqual(cfg.maxExtended + 2 * 40 + 1e-6) // plus handover edges
    // Handover gaps and shifts trim at most ~40 s off each end.
    expect(plan.every((a) => a.duration >= cfg.minDuration - 80)).toBe(true)
  })

  test('every layer gets airtime', () => {
    const air = {}
    for (const a of plan) air[a.layer] = (air[a.layer] ?? 0) + a.duration
    expect(Object.keys(air).sort()).toEqual(names)
    const v = Object.values(air)
    expect(Math.min(...v) / Math.max(...v)).toBeGreaterThan(0.3)
  })

  test('a fresh director asked about any small window agrees', () => {
    const fresh = createDirector(layers, cfg, 'order')
    for (let t = T + 41; t < T + H; t += 397) {
      for (const a of fresh.activationsInRange(t, t + 1)) {
        const b = plan.find((x) => x.id === a.id)
        expect(b, `activation ${a.id}`).toBeDefined()
        expect([a.activationTime, a.retirement, a.layer]).toEqual([b.activationTime, b.retirement, b.layer])
      }
    }
  })
})

describe('pickWeight', () => {
  // A wider pool than lanes, so one layer isn't already on most of the time.
  const many = 'abcdefghijkl'.split('')
  const share = (weights) => {
    const ls = Object.fromEntries(many.map((n) => [n, { sets: {}, intensity: { 0: { volume: 1 } }, pickWeight: weights[n] }]))
    const time = {}
    for (const a of createDirector(ls, { ...cfg, maxLayers: 2 }, 'weights').activationsInRange(T, T + 4 * H)) {
      time[a.layer] = (time[a.layer] ?? 0) + a.duration
    }
    const total = Object.values(time).reduce((s, x) => s + x, 0)
    return (name) => (time[name] ?? 0) / total
  }

  test('a layer with a higher pickWeight plays a larger share of the time', () => {
    const even = share({})
    const weighted = share({ a: 3 })
    expect(weighted('a')).toBeGreaterThan(even('a') * 1.5)
  })

  test('weight 1 (or none) leaves the plan unchanged', () => {
    const plain = createDirector(layers, cfg, 'weights').activationsInRange(T, T + H)
    const ones = Object.fromEntries(names.map((n) => [n, { ...layers[n], pickWeight: 1 }]))
    expect(createDirector(ones, cfg, 'weights').activationsInRange(T, T + H)).toEqual(plain)
  })
})
