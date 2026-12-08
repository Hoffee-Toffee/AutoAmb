/**
 * "Listen to the seam" (FILES-SPEC.md section 5), rendered through FFmpeg:
 * a file with built-in fades dips at its loop join; with the auto crossfade
 * (its own head + tail) the fade-out and fade-in overlap and the dip fills in.
 *
 * Skipped automatically when FFmpeg is not installed (see FFMPEG_PATH).
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'child_process'
import { rmSync } from 'fs'
import path from 'path'
import { ffmpegPath } from '../../src/utils/ffmpeg.js'
import { renderSeam } from '../../src/utils/seam.js'
import { envelopeOf } from '../../src/utils/envelopes.js'
import { builtInFades } from '../../src/utils/quiet.js'
import { hasFfmpeg, makeTempDir, levelDb, durationOf } from '../helpers/audioProbe.js'

let dir
let faded
beforeAll(() => {
  if (!hasFfmpeg) return
  dir = makeTempDir()
  faded = path.join(dir, 'faded.wav')
  // 10 s of 440 Hz (a whole number of cycles per second, so both ends are in phase) with 2 s fades.
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=10', '-af', 'afade=t=in:d=2,afade=t=out:st=8:d=2', '-ac', '2', faded])
  if (r.status !== 0) throw new Error(String(r.stderr))
})
afterAll(() => dir && rmSync(dir, { recursive: true, force: true }))

describe.skipIf(!hasFfmpeg)('render — the loop seam', () => {
  test('plain: 4 s, silent at the join; auto crossfade: the dip fills in', async () => {
    const env = await envelopeOf(faded, null)
    const { head, tail } = builtInFades(env)
    expect(head).toBeCloseTo(0.5, 1)
    expect(tail).toBeCloseTo(0.5, 1)

    const plainOut = path.join(dir, 'plain.wav')
    const plain = await renderSeam(faded, env.duration, plainOut)
    expect(durationOf(plainOut)).toBeCloseTo(4, 1)
    const autoOut = path.join(dir, 'auto.wav')
    const auto = await renderSeam(faded, env.duration, autoOut, { crossfade: head + tail, fadeIn: head, fadeOut: tail })
    expect(durationOf(autoOut)).toBeCloseTo(4 + head + tail, 1)

    const body = levelDb(plainOut, { start: 0, duration: 0.3 }) // 2 s before the end: the fade-out has started
    const atPlainJoin = levelDb(plainOut, { start: plain.join - 0.15, duration: 0.3 })
    const atAutoJoin = levelDb(autoOut, { start: auto.join - 0.15, duration: 0.3 })
    expect(body - atPlainJoin).toBeGreaterThan(15)
    expect(atAutoJoin - atPlainJoin).toBeGreaterThan(10)
  }, 30_000)
})
