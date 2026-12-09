/**
 * "Listen to the seam" (FILES-SPEC.md section 5): the few seconds around a
 * looping file's join, its end running into its start, as the engine would
 * play it: the next play starts `crossfade` s before the last one ends, the
 * outgoing play fades out over `fadeOut` s and the incoming one fades in
 * over `fadeIn` s (both default to the crossfade, as a layer's crossfade does).
 */
import { spawn } from 'child_process'
import { ffmpegPath } from './ffmpeg.js'

const r3 = (x) => Math.round(x * 1000) / 1000

/** The seam's timing: how much of each end plays, and where the start comes in (s). */
export function seamPlan(duration, { seconds = 4, crossfade = 0, fadeIn, fadeOut } = {}) {
  const x = Math.max(0, Math.min(crossfade, duration / 2))
  const each = Math.min(duration, seconds / 2 + x)
  return {
    crossfade: r3(x),
    endPart: r3(each), // the file's last `endPart` s…
    startPart: r3(each), // …then its first `startPart` s,
    startsAt: r3(each - x), // coming in this far into the seam
    join: r3(each - x / 2), // the middle of the overlap
    length: r3(2 * each - x),
    fadeIn: r3(Math.min(each, fadeIn ?? x)),
    fadeOut: r3(Math.min(each, fadeOut ?? x)),
  }
}

/** Render the seam of `file` (its length `duration`) to `out` (WAV, 44.1 kHz stereo). */
export function renderSeam(file, duration, out, options = {}) {
  const p = seamPlan(duration, options)
  const fmt = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo'
  const a = [fmt, p.fadeOut > 0 ? `afade=t=out:st=${r3(p.endPart - p.fadeOut)}:d=${p.fadeOut}` : null].filter(Boolean).join(',')
  const b = [fmt, p.fadeIn > 0 ? `afade=t=in:st=0:d=${p.fadeIn}` : null, `adelay=${Math.round(p.startsAt * 1000)}:all=1`].filter(Boolean).join(',')
  const graph = `[0:a:0]${a}[a];[1:a:0]${b}[b];[a][b]amix=inputs=2:duration=longest:normalize=0[out]`
  const args = [
    '-v', 'error', '-y',
    '-ss', String(r3(Math.max(0, duration - p.endPart))), '-i', file,
    '-t', String(p.startPart), '-i', file,
    '-filter_complex', graph, '-map', '[out]',
    '-t', String(p.length), '-c:a', 'pcm_s16le', out,
  ]
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true })
    let err = ''
    proc.stderr.on('data', (d) => (err += d))
    proc.on('error', reject)
    proc.on('close', (code) => (code === 0 ? resolve(p) : reject(new Error(`ffmpeg (seam) exited ${code}: ${err.slice(0, 500)}`))))
  })
}
