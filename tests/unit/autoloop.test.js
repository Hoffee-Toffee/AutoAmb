/**
 * Auto-loop (src/utils/autoloop.js): on made-up music (a pattern of notes that repeats), the loop found is a
 * whole number of repeats, starts after an intro that never comes back, joins on the waveform, and fits the
 * file with the crossfade.
 */
import { describe, test, expect } from 'vitest'
import { findLoop } from '../../src/utils/autoloop.js'

const RATE = 22050

/** Seeded random (mulberry32). */
function rng(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A pattern of `notes` notes (0.5 s each, two partials, a soft attack) repeating every notes × 0.5 s. */
function pattern(seconds, { notes = 14, seed = 1, offset = 0 } = {}) {
  const r = rng(seed)
  const freqs = Array.from({ length: notes }, () => 110 * 2 ** (Math.floor(r() * 24) / 12))
  const step = 0.5
  const period = notes * step
  const x = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE + offset
    const inPeriod = ((t % period) + period) % period
    const k = Math.floor(inPeriod / step)
    const into = inPeriod - k * step
    const env = Math.min(1, into / 0.02) * Math.exp(-into * 3)
    const f = freqs[k]
    // Each note starts its waveform afresh (phase from the note's start), so every repeat is the same samples.
    x[i] = 0.3 * env * (Math.sin(2 * Math.PI * f * into) + 0.5 * Math.sin(2 * Math.PI * 2 * f * into))
  }
  return { x, period }
}

describe('auto-loop', () => {
  test('music that repeats: a whole number of repeats, after an intro that never comes back', () => {
    const { x: body, period } = pattern(26, { seed: 7 })
    // A 2 s intro of noise, then the pattern.
    const r = rng(3)
    const x = new Float32Array(Math.round(2 * RATE) + body.length)
    for (let i = 0; i < 2 * RATE; i++) x[i] = (r() - 0.5) * 0.2
    x.set(body, Math.round(2 * RATE))
    const loop = findLoop([x, x], RATE, { overlap: 0.05 })
    expect(loop).not.toBeNull()
    const repeats = loop.period / period
    expect(Math.abs(repeats - Math.round(repeats))).toBeLessThan(0.002 / period * 1000) // within ~2 ms per repeat
    expect(Math.round(repeats)).toBeGreaterThanOrEqual(1)
    expect(loop.start).toBeGreaterThanOrEqual(1.9) // after the intro
    expect(loop.end).toBeLessThanOrEqual(x.length / RATE + 1e-9)
    expect(loop.end - loop.start).toBeCloseTo(loop.period + 0.05, 3) // the loop is a period plus the crossfade
    expect(loop.score).toBeGreaterThan(0.95)
    expect(loop.corr).toBeGreaterThan(0.95)
  })

  test('the join lands on the sample: period exact to a millisecond', () => {
    const { x, period } = pattern(20, { notes: 11, seed: 11 })
    const loop = findLoop([x], RATE, { overlap: 0.1, minLoop: 4 })
    const repeats = Math.round(loop.period / period)
    expect(Math.abs(loop.period - repeats * period)).toBeLessThan(0.001)
    expect(loop.end - loop.start).toBeCloseTo(loop.period + 0.1, 3)
  })

  test('count: the best loop first, then others that differ', () => {
    const { x } = pattern(26, { seed: 7 })
    const one = findLoop([x], RATE, { overlap: 0.05 })
    const many = findLoop([x], RATE, { overlap: 0.05, count: 4 })
    expect(many.start).toBeCloseTo(one.start, 6)
    expect(many.end).toBeCloseTo(one.end, 6)
    expect(many.others.length).toBeGreaterThan(0)
    expect(many.others.length).toBeLessThanOrEqual(3)
    const all = [many, ...many.others]
    for (let i = 0; i < all.length; i++)
      for (let j = 0; j < i; j++) expect(Math.abs(all[i].period - all[j].period) >= 1.4 || Math.abs(all[i].start - all[j].start) >= 1.4).toBe(true)
    for (const l of many.others) expect(l.end - l.start).toBeCloseTo(l.period + 0.05, 3)
    expect(one.others).toBeUndefined()
  })

  test('too short a file for the window: no loop', () => {
    const { x } = pattern(3)
    expect(findLoop([x], RATE)).toBeNull()
  })

  test('a bed: noise that turns dark and quiet at the end loops before it, without a step in level', () => {
    // 60 s of noise: bright for 40 s, then dark (low-passed) and 6 dB down. Untrimmed, the dark end joins the
    // bright start: a change in texture and a step in level.
    let seed = 5
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1
    const n = 60 * RATE
    const x = new Float32Array(n)
    let lp = 0
    for (let i = 0; i < n; i++) {
      const w = rnd()
      lp += 0.03 * (w - lp)
      x[i] = i < 40 * RATE ? 0.2 * w : 0.1 * lp * 8
    }
    const bed = { overlap: 3, smooth: 1.5, tolerance: 0.03, maxJump: 1.5 }
    const loop = findLoop([x], RATE, { ...bed, current: { start: 0, end: 60 } })
    expect(loop.current.score).toBeLessThan(0.5) // the untrimmed join is poor
    expect(loop.end).toBeLessThan(41.5) // the found loop ends before the dark tail (bar the window's reach)
    expect(Math.abs(loop.jump)).toBeLessThan(1.5)
    expect(loop.score).toBeGreaterThan(loop.current.score)
    expect(loop.period).toBeGreaterThan(20) // long, not a short piece
  })
})
