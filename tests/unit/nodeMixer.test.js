import { describe, it, expect } from 'vitest'
import { gainFunction, mix, wavFile } from '../../src/processor/nodeMixer.js'
import { wavPcm } from '../../src/stream/streamer.js'

describe('nodeMixer', () => {
  it('evaluates volume expressions as FFmpeg reads them', () => {
    expect(gainFunction('0.1459')(3)).toBe(0.1459)
    expect(gainFunction('0.5000+(0.2000)*clip((t-1.0000)/2.0000,0,1)')(2)).toBeCloseTo(0.6, 12)
    expect(gainFunction('0.5000+(0.2000)*clip((t--1.2000)/2.0000,0,1)')(0.4)).toBeCloseTo(0.66, 12) // t - (-1.2)
    expect(() => gainFunction('process.exit()')).toThrow()
  })

  it('delays, pans, steps the gain every 10 ms and sums in float32', () => {
    const pcm = new Float32Array(2000 * 2).fill(0.5)
    const ramp = gainFunction('0.0000+(1.0000)*clip((t-0.0000)/0.0500,0,1)') // 0 → 1 over 50 ms
    const out = mix([
      { pcm, delay: 100, pan: [1, 0.25], gain: () => 1 },
      { pcm, delay: 0, pan: null, gain: ramp },
    ], 1000)
    expect(out.length).toBe(2000)
    expect(out[0]).toBe(0) // frame 0: gain at t = 0
    expect(out[2 * 441]).toBeCloseTo(Math.fround(0.5 * Math.fround(0.2)) + 0.5, 6) // frame 1 (t = 10 ms) + the first sound
    expect(out[2 * 99 + 1]).toBe(0) // before the delay: only the ramp, still 0 in frame 0
    expect(out[2 * 100 + 1]).toBe(Math.fround(0.5 * 0.25)) // right channel at 0.25, ramp still 0 in frame 0
  })

  it('cuts a sound at the chunk end and applies the master volume', () => {
    const pcm = new Float32Array(10 * 2).fill(1)
    const out = mix([{ pcm, delay: 5, pan: null, gain: () => 1 }], 8, 0.5)
    expect(Array.from(out.slice(0, 10))).toEqual(new Array(10).fill(0))
    expect(Array.from(out.slice(10))).toEqual(new Array(6).fill(0.5))
  })

  it('writes a WAV the streamer reads back', () => {
    const s = Float32Array.from([0.25, -0.5, 1, 0])
    const back = wavPcm(wavFile(s))
    expect(Array.from(new Float32Array(back.buffer, back.byteOffset, back.length / 4))).toEqual([0.25, -0.5, 1, 0])
  })
})
