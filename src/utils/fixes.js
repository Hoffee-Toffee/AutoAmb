/**
 * Fixes: repairs to a library file, kept as settings beside the project (`fixes.json`: library path → list of fixes)
 * and never written into the file. A file with fixes is rendered once into a fixed copy (the project's
 * `cache/fixed/`, named by the file's name, size and fixes, so a host finds it too); everything that plays the
 * file plays that copy.
 *
 * A fix is { type, start?, end?, ... }: start / end in seconds of the file (both left out: the whole file).
 *   declick   very short clicks (a few ms) in the range, rebuilt from the audio around them (FFmpeg adeclick)
 *   declip    clipped peaks in the range, rebuilt the same way (adeclip)
 *   denoise   steady background noise lowered (afftdn), `amount` 1–40 dB (default 12)
 *   gain      the range's level changed by `db` (e.g. -12 to tame a sharp sound), faded over 20 ms each side
 *   repair    "remove odd sound": the range made like the sound around it (`context` s either side, default 1):
 *             whatever is louder there than around it is lowered to it (a thump, knock, click), see repair.js
 * Fixes don't change a file's length, so trims, marks and measured fades stay where they are.
 */
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import path from 'path'
import { ffmpegPath } from './ffmpeg.js'
import { repairPcm } from './repair.js'

export const FIX_TYPES = ['declick', 'declip', 'denoise', 'gain', 'repair']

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
    if (f.type === 'repair' && !hasRange) out.push(`${at}: removing an odd sound needs a range`)
    if (f.type === 'repair' && f.context != null && !(num(f.context) && f.context >= 0.2 && f.context <= 5)) out.push(`${at}: context must be 0.2–5 s`)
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
export async function renderFixed(abs, list, out) {
  const chain = filterChain(list)
  if (!chain && !repairs(list).length) throw new Error('no fixes')
  mkdirSync(path.dirname(out), { recursive: true })
  const tmp = `${out}.${process.pid}.tmp.flac`
  if (repairs(list).length) {
    // "Remove odd sound" works on the decoded audio here; the other fixes follow in FFmpeg
    try {
      const { channels, rate } = await decode(abs)
      repairPcm(channels, rate, repairs(list), 0)
      await run(['-v', 'error', '-y', ...rawIn(rate, channels.length), ...(chain ? ['-af', chain] : []), '-c:a', 'flac', tmp], interleave(channels))
    } catch (e) {
      try { unlinkSync(tmp) } catch {}
      throw new Error(`fixing ${path.basename(abs)} failed: ${e.message}`)
    }
    renameSync(tmp, out)
    return out
  }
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
  return ['-v', 'error', '-i', abs, '-vn', '-af', windowFilters(from, to, list, shape), '-f', 'wav', '-']
}

function windowFilters(from, to, list, shape) {
  const parts = []
  const chain = filterChain(list)
  if (chain) parts.push(chain)
  if (shape) {
    const { start = 0, end, fadeIn = 0, fadeOut = 0 } = shape
    if (fadeIn > 0) parts.push(`afade=t=in:st=${t(start)}:d=${t(fadeIn)}`)
    if (fadeOut > 0 && end != null) parts.push(`afade=t=out:st=${t(Math.max(start, end - fadeOut))}:d=${t(fadeOut)}`)
  }
  // the filters see the file's own times: trim after them
  parts.push(`atrim=start=${t(from)}:end=${t(to)},asetpts=PTS-STARTPTS`)
  return parts.join(',')
}

const repairs = (list) => (list ?? []).filter((f) => f.type === 'repair')

/** Run FFmpeg with `args`, feeding it `input` (or nothing); resolves with its output. */
function run(args, input) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpegPath, args, { windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
    const out = []
    let err = ''
    ff.stdout.on('data', (c) => out.push(c))
    ff.stderr.on('data', (c) => (err += c))
    ff.on('error', reject)
    ff.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.trim().split('\n').pop() || `FFmpeg failed (${code})`))))
    if (input) {
      ff.stdin.on('error', () => {})
      ff.stdin.end(input)
    }
  })
}

/** Decode [from, from + dur] of a file (dur null: to the end) to float channels. */
export async function decode(abs, from = 0, dur = null) {
  const wav = await run(['-v', 'error', ...(from > 0 ? ['-ss', String(t(from))] : []), '-i', abs, ...(dur ? ['-t', String(t(dur))] : []), '-vn', '-c:a', 'pcm_f32le', '-f', 'wav', '-'])
  let p = 12
  let ch = 0
  let rate = 0
  let data = null
  while (p + 8 <= wav.length) {
    const id = wav.toString('ascii', p, p + 4)
    const size = wav.readUInt32LE(p + 4)
    if (id === 'fmt ') {
      ch = wav.readUInt16LE(p + 10)
      rate = wav.readUInt32LE(p + 12)
    } else if (id === 'data') {
      data = wav.subarray(p + 8, Math.min(wav.length, p + 8 + size))
      break
    }
    p += 8 + size + (size & 1)
  }
  if (!ch || !rate || !data) throw new Error(`could not decode ${path.basename(abs)}`)
  const n = Math.floor(data.length / 4 / ch)
  const channels = Array.from({ length: ch }, () => new Float32Array(n))
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) channels[c][i] = data.readFloatLE((i * ch + c) * 4)
  return { channels, rate }
}

function interleave(channels) {
  const ch = channels.length
  const n = channels[0].length
  const buf = Buffer.alloc(n * ch * 4)
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) buf.writeFloatLE(channels[c][i], (i * ch + c) * 4)
  return buf
}
const rawIn = (rate, ch) => ['-f', 'f32le', '-ar', String(rate), '-ac', String(ch), '-i', '-']

/**
 * A window of a file as WAV with its fixes (see windowArgs). With "Remove odd sound" fixes in or near the window,
 * the window and their surroundings are decoded, repaired here, then the other fixes, fades and trim applied.
 */
export async function listenWindow(abs, from, to, list, shape) {
  const near = repairs(list).filter((f) => f.end + (f.context ?? 1) > from && f.start - (f.context ?? 1) < to)
  if (!near.length) return run(windowArgs(abs, from, to, list, shape))
  const lo = Math.max(0, Math.min(from, ...near.map((f) => f.start - (f.context ?? 1))) - 0.1)
  const hi = Math.max(to, ...near.map((f) => f.end + (f.context ?? 1))) + 0.1
  const { channels, rate } = await decode(abs, lo, hi - lo)
  repairPcm(channels, rate, near, lo)
  // back in the file's own times, so the other fixes, fades and trim line up
  const af = `asetpts=PTS+${t(lo)}/TB,${windowFilters(from, to, list, shape)}`
  return run(['-v', 'error', ...rawIn(rate, channels.length), '-af', af, '-f', 'wav', '-'], interleave(channels))
}
