/**
 * The animated logo: matches the CSS it reproduces, and loops seamlessly.
 */
import { describe, test, expect } from 'vitest'
import { cubicBezier, gearAngle, barHeights, renderLogo, LOOP_SECONDS } from '../../src/stream/visuals.js'

describe('logo animation', () => {
  test('cubic-bezier matches CSS ease-in-out at known points', () => {
    const ease = cubicBezier(0.42, 0, 0.58, 1)
    expect(ease(0)).toBe(0)
    expect(ease(1)).toBe(1)
    expect(ease(0.5)).toBeCloseTo(0.5, 6)
    expect(ease(0.25)).toBeCloseTo(0.129, 2) // CSS ease-in-out at 25%
  })

  test('gear turns 45° per loop, overshooting past both ends', () => {
    expect(gearAngle(0)).toBe(0)
    expect(gearAngle(LOOP_SECONDS - 1e-6)).toBeCloseTo(45, 3)
    const angles = Array.from({ length: 1500 }, (_, i) => gearAngle((i / 1500) * LOOP_SECONDS))
    expect(Math.max(...angles)).toBeGreaterThan(45) // settles back from past 45°
    expect(Math.min(...angles)).toBeLessThan(0) // winds back before turning
  })

  test('bar heights follow the CSS keyframes and repeat every loop', () => {
    expect(barHeights(0)).toEqual([0.5, 0.9, 0.3, 0.6])
    for (const t of [0.3, 2.2, 4.9, 7.1]) {
      barHeights(t).forEach((h, i) => expect(barHeights(t + LOOP_SECONDS)[i]).toBeCloseTo(h, 9))
    }
  })

  test('the loop is seamless: the last frame is all but the first', () => {
    // A symmetric 8-tooth stand-in for the gear: an opaque disc with notches.
    const S = 96
    const gear = Buffer.alloc(S * S * 4)
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = x - (S - 1) / 2
        const dy = y - (S - 1) / 2
        const r = Math.hypot(dx, dy)
        const tooth = Math.cos(8 * Math.atan2(dy, dx)) > 0
        if (r < S * 0.4 || (tooth && r < S * 0.48)) gear.set([57, 74, 186, 255], (y * S + x) * 4)
      }
    }
    const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length
    const first = renderLogo(gear, S, 0)
    const last = renderLogo(gear, S, LOOP_SECONDS - 1 / 30)
    const middle = renderLogo(gear, S, LOOP_SECONDS / 2)
    // About one frame of motion (plus resampling of the 45°-turned teeth),
    // a small fraction of how far the logo moves within the loop.
    expect(diff(first, last)).toBeLessThan(diff(first, middle) / 5)
  })
})
