import { describe, expect, it } from 'vitest'
import { fft, repairPcm } from '../../src/utils/repair.js'
import { checkFixes, filterChain } from '../../src/utils/fixes.js'

const RATE = 44100
const rms = (x, a, b) => {
  let s = 0
  for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s += x[i] * x[i]
  return 10 * Math.log10(s / ((b - a) * RATE) + 1e-20)
}

describe('remove odd sound (repair)', () => {
  it('fft and its inverse give the input back', () => {
    const re = Float64Array.from({ length: 64 }, (_, i) => Math.sin(i) + (i % 5))
    const im = new Float64Array(64)
    const orig = Float64Array.from(re)
    fft(re, im)
    fft(re, im, true)
    for (let i = 0; i < 64; i++) expect(re[i] / 64).toBeCloseTo(orig[i], 9)
  })

  it('lowers a thump to the level around it and leaves the surroundings alone', () => {
    // a steady 3 kHz tone with a little noise, and a 60 Hz thump at 2.0–2.15 s
    let seed = 1
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5)
    const x = Float32Array.from({ length: 4 * RATE }, (_, i) => 0.05 * Math.sin((2 * Math.PI * 3000 * i) / RATE) + 0.002 * rnd())
    for (let i = 2 * RATE; i < 2.15 * RATE; i++) x[i] += 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE)
    const before = Float32Array.from(x)
    const [off] = repairPcm([x], RATE, [{ type: 'repair', start: 1.95, end: 2.2 }])
    expect(off).toBeGreaterThan(15)
    // the selection is now about as loud as the tone around it
    expect(Math.abs(rms(x, 1.95, 2.2) - rms(before, 1, 1.9))).toBeLessThan(2)
    // the tone survives inside the selection (not muted)
    expect(rms(x, 2.0, 2.15)).toBeGreaterThan(rms(before, 1, 1.9) - 3)
    // outside the selection (past the 10 ms blend) nothing changes
    for (const i of [RATE, 1.9 * RATE, 2.3 * RATE, 3.5 * RATE]) expect(x[i]).toBe(before[i])
  })

  it('needs a range and a sensible context; not an FFmpeg filter', () => {
    expect(checkFixes([{ type: 'repair' }])).toHaveLength(1)
    expect(checkFixes([{ type: 'repair', start: 1, end: 2, context: 9 }])).toHaveLength(1)
    expect(checkFixes([{ type: 'repair', start: 1, end: 2, context: 0.5 }])).toEqual([])
    expect(filterChain([{ type: 'repair', start: 1, end: 2 }])).toBeFalsy()
  })
})
