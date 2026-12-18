import { describe, expect, it } from 'vitest'
import { declickChannels, denoiseChannels, noiseProfile } from '../../src/utils/cleanup.js'
import { loopWindow, parseWav } from '../../src/utils/fixes.js'

const RATE = 44100
// a steady seeded hiss with a tone over part of it
function signal(seconds, { hiss = 0.01, tone = 0.3, toneFrom = 1, toneTo = 2 } = {}) {
  let s = 12345
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    const t = i / RATE
    return hiss * rnd() + (t >= toneFrom && t < toneTo ? tone * Math.sin(2 * Math.PI * 440 * t) : 0)
  })
}
const rms = (x, a, b) => {
  let v = 0
  for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) v += x[i] * x[i]
  return 10 * Math.log10(v / ((b - a) * RATE) + 1e-20)
}

describe('reduce noise', () => {
  it('lowers the steady hiss and keeps what stands above it', () => {
    const x = signal(4, { toneFrom: 1, toneTo: 3 })
    const y = Float32Array.from(x)
    const z = Float32Array.from(x)
    denoiseChannels([y, z], [noiseProfile(y), noiseProfile(z)], 18)
    expect(rms(x, 0.2, 0.8) - rms(y, 0.2, 0.8)).toBeGreaterThan(10) // hiss alone: down by > 10 dB
    expect(Math.abs(rms(x, 1.5, 2.5) - rms(y, 1.5, 2.5))).toBeLessThan(0.5) // the tone: as it was
    expect(Array.from(y.subarray(RATE, RATE + 100))).toEqual(Array.from(z.subarray(RATE, RATE + 100))) // both channels alike
  })
  it('with nothing to take out gives the sound back', () => {
    const x = signal(2)
    const y = Float32Array.from(x)
    denoiseChannels([y], [new Float64Array(1025)], 18)
    let e = 0
    for (let i = 0; i < x.length; i++) e = Math.max(e, Math.abs(x[i] - y[i]))
    expect(e).toBeLessThan(1e-5)
  })
  it('only in a range: outside it is untouched', () => {
    const x = signal(4)
    const y = Float32Array.from(x)
    denoiseChannels([y], [noiseProfile(y)], 18, 2 * RATE, 3 * RATE)
    expect(rms(x, 0.5, 1.5)).toBeCloseTo(rms(y, 0.5, 1.5), 3)
    expect(rms(x, 2.2, 2.8) - rms(y, 2.2, 2.8)).toBeGreaterThan(10)
  })
})

describe('remove clicks', () => {
  it('redraws clicks and leaves a smooth sound alone', () => {
    const x = signal(3, { hiss: 0.002, tone: 0.2, toneFrom: 0, toneTo: 3 })
    const clean = Float32Array.from(x)
    expect(declickChannels([clean], RATE)).toBe(0)
    const at = [0.5, 1.5, 2.5].map((s) => Math.round(s * RATE))
    for (const a of at) for (let i = 0; i < 40; i++) x[a + i] += (i % 2 ? -0.4 : 0.4) * (1 - i / 40)
    expect(declickChannels([x], RATE)).toBe(3)
    for (const a of at) {
      let m = 0
      for (let i = a; i < a + 40; i++) m = Math.max(m, Math.abs(x[i]))
      expect(m).toBeLessThan(0.25) // the tone's own peak is 0.2
    }
  })
})

describe('loop windows', () => {
  it('a window from anywhere in the repeats lines up with them', async () => {
    const { wavOf } = await import('../../src/utils/fixes.js')
    const { mkdtempSync, writeFileSync } = await import('fs')
    const { tmpdir } = await import('os')
    const path = await import('path')
    // the part: a 1 s rising ramp; repeats every 0.75 s (0.25 s overlap)
    const one = Float32Array.from({ length: RATE }, (_, i) => (i / RATE) * 0.5)
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'loopwin-')), 'ramp.wav')
    writeFileSync(f, wavOf([one], RATE))
    const { wav, period } = await loopWindow(f, [], { start: 0, end: 1 }, 0.25, { at: 2, len: 1 })
    expect(period).toBeCloseTo(0.75, 3)
    const w = parseWav(wav).channels[0]
    expect(w.length).toBe(RATE)
    // 2.1 s into the repeats: repeat 2 (started 1.5 s) is 0.6 s in, repeat 1 ended at 1.75 s → 0.6 × 0.5
    expect(w[Math.round(0.1 * RATE)]).toBeCloseTo(0.3, 2)
    // 2.3 s: repeat 2 at 0.8 s (0.4) and repeat 3 (from 2.25 s) at 0.05 s (0.025)
    expect(w[Math.round(0.3 * RATE)]).toBeCloseTo(0.425, 2)
  })
})
