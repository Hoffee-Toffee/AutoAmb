import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { gainFunction, mix, renderSources, wavFile } from '../../src/processor/nodeMixer.js'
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

  it('renders a source two chunks need at once only once, and both get it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sources-'))
    try {
      const wav = path.join(dir, 'in.wav')
      writeFileSync(wav, wavFile(new Float32Array(4410 * 2).fill(0.25)))
      const job = (name, trim = null) => ({ file: wav, out: path.join(dir, `${name}.f32`), trim, chainAt: (k) => ({ parts: [`[${k}:a]anull[c${k}]`], label: `c${k}` }) })
      // Same first source in both (the live stream's two workers): they once shared a graph script and temp names.
      const a = [job('x'), job('y', [0, 441])]
      const b = [job('x'), job('z', [441, 882])]
      await Promise.all([renderSources(a), renderSources(b), renderSources([job('x')])])
      expect(statSync(path.join(dir, 'x.f32')).size).toBe(4410 * 8)
      expect(statSync(path.join(dir, 'y.f32')).size).toBe(441 * 8)
      expect(statSync(path.join(dir, 'z.f32')).size).toBe(441 * 8)
      expect(readdirSync(dir).sort()).toEqual(['in.wav', 'x.f32', 'y.f32', 'z.f32'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('renders again when its folder goes while it runs (/dev/shm emptied by logind)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sources-'))
    const src = mkdtempSync(path.join(os.tmpdir(), 'sources-in-'))
    try {
      const wav = path.join(src, 'in.wav')
      writeFileSync(wav, wavFile(new Float32Array(44100 * 2 * 20).fill(0.25)))
      const cache = path.join(dir, 'cache')
      mkdirSync(cache)
      const out = path.join(cache, 'x.f32')
      const job = { file: wav, out, trim: null, chainAt: (k) => ({ parts: [`[${k}:a]anull[c${k}]`], label: `c${k}` }) }
      // The folder is taken away once the render has started (its graph script is written).
      let removed = false
      const gone = setInterval(() => {
        if (existsSync(cache) && readdirSync(cache).some((f) => f.endsWith('.graph.txt'))) {
          rmSync(cache, { recursive: true, force: true })
          removed = true
          clearInterval(gone)
        }
      }, 1)
      await renderSources([job])
      clearInterval(gone)
      expect(removed).toBe(true)
      expect(statSync(out).size).toBe(44100 * 20 * 8)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(src, { recursive: true, force: true })
    }
  })

  it('writes a WAV the streamer reads back', () => {
    const s = Float32Array.from([0.25, -0.5, 1, 0])
    const back = wavPcm(wavFile(s))
    expect(Array.from(new Float32Array(back.buffer, back.byteOffset, back.length / 4))).toEqual([0.25, -0.5, 1, 0])
  })
})
