/**
 * The Studio's loudness meter (studio/src/transport/loudness.ts) against
 * FFmpeg's ebur128 filter on the same audio, fed in uneven pieces as chunks
 * arrive in the browser.
 */
import { describe, test, expect } from 'vitest'
import { spawnSync } from 'child_process'
import { ffmpegPath } from '../../src/utils/ffmpeg.js'
import { hasFfmpeg } from '../helpers/audioProbe.js'
import { LoudnessMeter } from '../../studio/src/transport/loudness.ts'

// 6 s of quiet pink noise, 8 s of louder brown noise with a 200 Hz tone, then
// 4 s of near-silence: the gates must drop the silence and the quiet start.
const SOURCE =
  'anoisesrc=c=pink:a=0.03:d=6:r=44100:seed=1,aformat=channel_layouts=stereo[a];' +
  'anoisesrc=c=brown:a=0.3:d=8:r=44100:seed=2,aformat=channel_layouts=stereo[b0];' +
  'sine=f=200:d=8:r=44100,volume=0.1,aformat=channel_layouts=stereo[t];[b0][t]amix=inputs=2,volume=2[b];' +
  'anoisesrc=c=white:a=0.0001:d=4:r=44100:seed=3,aformat=channel_layouts=stereo[c];' +
  '[a][b][c]concat=n=3:v=0:a=1'

function pcm() {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-filter_complex', SOURCE, '-f', 'f32le', '-ac', '2', '-ar', '44100', '-'], { maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error(String(r.stderr))
  const all = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4)
  const L = new Float32Array(all.length / 2)
  const R = new Float32Array(all.length / 2)
  for (let i = 0; i < L.length; i++) {
    L[i] = all[2 * i]
    R[i] = all[2 * i + 1]
  }
  return [L, R]
}

function ffmpegIntegrated() {
  const r = spawnSync(ffmpegPath, ['-v', 'info', '-filter_complex', `${SOURCE},ebur128`, '-f', 'null', '-'], { encoding: 'utf8' })
  const m = /Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/.exec(r.stderr)
  if (!m) throw new Error(r.stderr.slice(-500))
  return Number(m[1])
}

describe.skipIf(!hasFfmpeg)('loudness meter', () => {
  test('integrated loudness matches FFmpeg ebur128 within 0.2 LU', () => {
    const [L, R] = pcm()
    const meter = new LoudnessMeter(44100, 2)
    // Uneven pieces, like 2 s then 3 s chunks with odd lengths.
    let i = 0
    for (const len of [88200, 132300, 1234, 131066, 99999]) {
      meter.push([L.subarray(i, i + len), R.subarray(i, i + len)])
      i += len
    }
    while (i < L.length) {
      meter.push([L.subarray(i, i + 132300), R.subarray(i, i + 132300)])
      i += 132300
    }
    expect(Math.abs(meter.integrated() - ffmpegIntegrated())).toBeLessThan(0.2)
  })

  test('short-term follows the loud section and a gain scales it in dB', () => {
    const [L, R] = pcm()
    const a = new LoudnessMeter()
    const b = new LoudnessMeter()
    a.push([L, R])
    b.push([L, R], 0.5)
    const loud = 13 * 10 // sub-block at 13 s, inside the loud section
    expect(a.shortTerm(loud)).toBeGreaterThan(a.shortTerm(50) + 10)
    expect(a.shortTerm(loud) - b.shortTerm(loud)).toBeCloseTo(6.02, 1)
  })
})
