/**
 * Fixes: repairs to a library file, kept as settings beside the project (`fixes.json`: library path → list of fixes)
 * and never written into the file. A file with fixes is rendered once into a fixed copy (the project's
 * `cache/fixed/`, named by the file's name, size and fixes, so a host finds it too); everything that plays the
 * file plays that copy.
 *
 * A fix is { type, start?, end?, ... }: start / end in seconds of the file (both left out: the whole file).
 *   declick   clicks and crackles in the range, rebuilt from the audio around them (FFmpeg adeclick)
 *   declip    clipped peaks in the range, rebuilt the same way (adeclip)
 *   denoise   steady background noise lowered (afftdn), `amount` 1–40 dB (default 12)
 *   gain      the range's level changed by `db` (e.g. -12 to tame a sharp sound), faded over 20 ms each side
 * Fixes don't change a file's length, so trims, marks and measured fades stay where they are.
 */
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import path from 'path'
import { ffmpegPath } from './ffmpeg.js'

export const FIX_TYPES = ['declick', 'declip', 'denoise', 'gain']

const num = (x) => Number.isFinite(x)
const t = (x) => Math.round(x * 1000) / 1000

/** Problems with a list of fixes (messages), [] if it's fine. */
export function checkFixes(list) {
  const out = []
  if (!Array.isArray(list)) return ['fixes must be a list']
  list.forEach((f, i) => {
    const at = `fix ${i + 1}`
    if (!f || !FIX_TYPES.includes(f.type)) return out.push(`${at}: type must be one of ${FIX_TYPES.join(', ')}`)
    const hasRange = f.start != null || f.end != null
    if (hasRange && !(num(f.start) && num(f.end) && f.start >= 0 && f.end > f.start)) out.push(`${at}: start and end must be seconds, end after start`)
    if (f.type === 'gain' && !(num(f.db) && f.db >= -60 && f.db <= 24)) out.push(`${at}: db must be between -60 and 24`)
    if (f.type === 'gain' && !hasRange) out.push(`${at}: a level change needs a range`)
    if (f.type === 'denoise' && f.amount != null && !(num(f.amount) && f.amount >= 1 && f.amount <= 40)) out.push(`${at}: amount must be 1–40 dB`)
  })
  return out
}

/** The fixes as an FFmpeg audio filter chain (for -af), or null if there are none. */
export function filterChain(list) {
  if (!list?.length) return null
  const parts = []
  for (const f of list) {
    const ranged = f.start != null && f.end != null
    const enable = ranged ? `:enable='between(t,${t(f.start)},${t(f.end)})'` : ''
    if (f.type === 'declick') parts.push(`adeclick=w=55:o=75${enable}`)
    else if (f.type === 'declip') parts.push(`adeclip=w=55:o=75${enable}`)
    else if (f.type === 'denoise') parts.push(`afftdn=nr=${t(f.amount ?? 12)}:nf=-50${enable}`)
    else if (f.type === 'gain') {
      // a level change with 20 ms ramps, so it doesn't click itself
      const g = 10 ** (f.db / 20)
      const r = 0.02
      const a = t(f.start)
      const b = t(f.end)
      const expr = `if(between(t,${a},${b}),${g},if(between(t,${t(a - r)},${a}),1+(${g}-1)*(t-${t(a - r)})/${r},if(between(t,${b},${t(b + r)}),${g}+(1-${g})*(t-${b})/${r},1)))`
      parts.push(`volume=volume='${expr}':eval=frame`)
    }
  }
  return parts.join(',')
}

/** The fixed copy's path for a file (its abs path) and its fixes, in the project's cache. */
export function fixedPath(cacheDir, abs, list) {
  let stat = ''
  try {
    const s = statSync(abs)
    stat = String(s.size) // not the time: a host's copy of the file has its own
  } catch {}
  const key = createHash('sha1').update(`${path.basename(abs)}\n${stat}\n${JSON.stringify(list)}`).digest('hex').slice(0, 20)
  return path.join(cacheDir, 'fixed', `${key}.flac`)
}

/** The file to play for `rel`: its fixed copy if it has fixes and the copy is there, else the original. */
export function sourceFor(abs, rel, config) {
  const list = config?.fixes?.[rel]
  if (!list?.length || !config.cacheDir) return abs
  const p = fixedPath(config.cacheDir, abs, list)
  return existsSync(p) ? p : abs
}

/** Render `abs` with `list` applied into `out` (FLAC, same rate and channels). Resolves with `out`. */
export function renderFixed(abs, list, out) {
  const chain = filterChain(list)
  if (!chain) return Promise.reject(new Error('no fixes'))
  mkdirSync(path.dirname(out), { recursive: true })
  const tmp = `${out}.${process.pid}.tmp.flac`
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpegPath, ['-v', 'error', '-y', '-i', abs, '-vn', '-af', chain, '-c:a', 'flac', tmp], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    ff.stderr.on('data', (c) => (err += c))
    ff.on('close', (code) => {
      if (code !== 0) {
        try { unlinkSync(tmp) } catch {}
        return reject(new Error(`fixing ${path.basename(abs)} failed: ${err.trim().split('\n').pop() ?? code}`))
      }
      renameSync(tmp, out)
      resolve(out)
    })
  })
}

/**
 * A window of a file as WAV (for listening): [from, to] seconds, with the fixes or without.
 * `shape` (as heard in a set): the part that plays [start, end] with its fade in and out, in the file's times.
 */
export function windowArgs(abs, from, to, list, shape) {
  const parts = []
  if (list?.length) parts.push(filterChain(list))
  if (shape) {
    const { start = 0, end, fadeIn = 0, fadeOut = 0 } = shape
    if (fadeIn > 0) parts.push(`afade=t=in:st=${t(start)}:d=${t(fadeIn)}`)
    if (fadeOut > 0 && end != null) parts.push(`afade=t=out:st=${t(Math.max(start, end - fadeOut))}:d=${t(fadeOut)}`)
  }
  // the filters see the file's own times: trim after them
  parts.push(`atrim=start=${t(from)}:end=${t(to)},asetpts=PTS-STARTPTS`)
  return ['-v', 'error', '-i', abs, '-vn', '-af', parts.join(','), '-f', 'wav', '-']
}
