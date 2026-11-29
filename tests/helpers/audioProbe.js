/**
 * Measurement helpers for render tests. They run the real FFmpeg binary on
 * rendered files and report loudness, so tests can assert what is audible,
 * where and when.
 *
 * The fixture tones each use a distinct frequency (440/880/1320/1760 Hz), so a
 * narrow band-pass at a layer's frequency isolates that layer inside a mix.
 */
import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync } from 'fs'
import os from 'os'
import path from 'path'
import { ffmpegPath, ffprobePath } from '../../src/utils/ffmpeg.js'

export const hasFfmpeg = existsSync(ffmpegPath) && existsSync(ffprobePath)

export function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'autoamb-'))
}

function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: 'utf8' })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`${bin} failed: ${r.stderr}`)
  return r
}

/**
 * Mean level in dB of `file`, optionally limited to a time window, a single
 * channel ('L' | 'R') and/or a frequency band centred on `freq` Hz.
 * Returns -Infinity for digital silence.
 */
export function levelDb(
  file,
  { start, duration, channel, freq, highpass, peak = false } = {},
) {
  const filters = []
  if (channel) filters.push(`pan=mono|c0=${channel === 'L' ? 'c0' : 'c1'}`)
  if (freq) filters.push(`bandpass=f=${freq}:width_type=q:w=20`)
  if (highpass) filters.push(`highpass=f=${highpass},highpass=f=${highpass}`)
  // Cut the window AFTER filtering (an abrupt cut before a filter is itself a
  // click), and with atrim, not -ss: input seeking is inexact on compressed
  // files and can return no samples at all for short windows.
  if (start !== undefined || duration !== undefined) {
    const parts = []
    if (start !== undefined) parts.push(`start=${start}`)
    if (duration !== undefined) parts.push(`duration=${duration}`)
    filters.push(`atrim=${parts.join(':')}`)
  }
  filters.push('volumedetect')
  const args = ['-hide_banner', '-nostats']
  args.push('-i', file, '-af', filters.join(','), '-f', 'null', '-')
  const { stderr } = run(ffmpegPath, args)
  const m = stderr.match(
    peak ? /max_volume: (-?[\d.]+|-inf) dB/ : /mean_volume: (-?[\d.]+|-inf) dB/,
  )
  if (!m) throw new Error(`No volumedetect output for ${file}:\n${stderr}`)
  return m[1] === '-inf' ? -Infinity : parseFloat(m[1])
}

/** Peak sample level in dBFS (0 = full scale). */
export function peakDb(file) {
  const { stderr } = run(ffmpegPath, [
    '-hide_banner', '-nostats', '-i', file,
    '-af', 'volumedetect', '-f', 'null', '-',
  ])
  const m = stderr.match(/max_volume: (-?[\d.]+|-inf) dB/)
  return m[1] === '-inf' ? -Infinity : parseFloat(m[1])
}

export function durationOf(file) {
  const { stdout } = run(ffprobePath, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'csv=p=0',
    file,
  ])
  return parseFloat(stdout.trim())
}

/**
 * Generate a sine tone fixture into `dir`. `invert` flips its polarity, so a
 * tone mixed with its inverted copy cancels to silence only when the two are
 * sample-aligned. `ext` picks the container/codec (wav, mp3, ogg).
 */
export function makeTone(
  dir,
  { freq, seconds, rate = 44100, channels = 2, invert = false, ext = 'wav' },
) {
  const file = path.join(
    dir,
    `tone_${freq}Hz_${seconds}s_${rate}${invert ? '_inv' : ''}.${ext}`,
  )
  const filters = invert ? ['-af', 'volume=-1'] : []
  run(ffmpegPath, [
    '-hide_banner', '-y',
    '-f', 'lavfi',
    '-i', `sine=frequency=${freq}:sample_rate=${rate}:duration=${seconds}`,
    ...filters,
    '-ac', String(channels),
    file,
  ])
  return file
}

/** Level in dB of (a − b): -Infinity / very low when the two are identical. */
export function differenceDb(a, b) {
  const { stderr } = run(ffmpegPath, [
    '-hide_banner', '-nostats',
    '-i', a,
    '-i', b,
    '-filter_complex',
    '[1:a]volume=-1[n];[0:a][n]amix=inputs=2:normalize=0,volumedetect',
    '-f', 'null', '-',
  ])
  const m = stderr.match(/mean_volume: (-?[\d.]+|-inf) dB/)
  return m[1] === '-inf' ? -Infinity : parseFloat(m[1])
}
