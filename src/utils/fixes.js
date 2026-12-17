/**
 * Fixes: repairs to a library file, kept as settings beside the project (`fixes.json`: library path → list of fixes)
 * and never written into the file. A file with fixes is rendered once into a fixed copy (the project's
 * `cache/fixed/`, named by the file's name, size and fixes, so a host finds it too); everything that plays the
 * file plays that copy.
 *
 * A fix is { type, start?, end?, ... }: start / end in seconds of the file (both left out: the whole file).
 *   declick   clicks (sharp spikes up to 20 ms) in the range redrawn smoothly, `strength` 1–10 (default 5), see cleanup.js
 *   declip    clipped peaks in the range, rebuilt the same way (adeclip)
 *   denoise   the file's steady background lowered by up to `amount` dB, 1–40 (default 12), see cleanup.js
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
import { declickChannels, denoiseChannels, noiseProfile } from './cleanup.js'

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
    if (f.type === 'declick' && f.strength != null && !(num(f.strength) && f.strength >= 1 && f.strength <= 10)) out.push(`${at}: strength must be 1–10`)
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
    if (f.type === 'declip') parts.push(`adeclip=w=55:o=75${enable}`)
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
  return parts.length ? parts.join(',') : null
}

/** The fixed copy's path for a file (its abs path) and its fixes, in the project's cache. */
export function fixedPath(cacheDir, abs, list) {
  let stat = ''
  try {
    const s = statSync(abs)
    stat = String(s.size) // not the time: a host's copy of the file has its own
  } catch {}
  // the cleanup fixes changed how they work (17-12): their copies are made again
  const salt = list.some((f) => f.type === 'declick' || f.type === 'denoise') ? '\nclean2' : ''
  const key = createHash('sha1').update(`${path.basename(abs)}\n${stat}\n${JSON.stringify(list)}${salt}`).digest('hex').slice(0, 20)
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
  if (!chain && !pcmFixes(list).length) throw new Error('no fixes')
  mkdirSync(path.dirname(out), { recursive: true })
  const tmp = `${out}.${process.pid}.tmp.flac`
  if (pcmFixes(list).length) {
    // odd sounds, clicks and noise are fixed on the decoded audio here; the other fixes follow in FFmpeg
    try {
      const { channels, rate } = await decode(abs)
      const pr = list.some((f) => f.type === 'denoise') ? channels.map((x) => noiseProfile(x)) : []
      applyPcm(channels, rate, pcmFixes(list), 0, pr)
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
 * `shape` (as it plays): the part that plays [start, end] with its fade in and out (the file's times) and volume.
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
    if (shape.volume != null && shape.volume !== 1) parts.push(`volume=${Number(shape.volume.toPrecision(4))}`)
  }
  // the filters see the file's own times: trim after them
  parts.push(`atrim=start=${t(from)}:end=${t(to)},asetpts=PTS-STARTPTS`)
  return parts.join(',')
}

const repairs = (list) => (list ?? []).filter((f) => f.type === 'repair')
/** Fixes made here on decoded audio (the rest run in FFmpeg after them). */
const ON_PCM = new Set(['repair', 'declick', 'denoise'])
const pcmFixes = (list) => (list ?? []).filter((f) => ON_PCM.has(f.type))
/** How far around a fix's range it needs the audio (s). */
const reach = (f) => (f.type === 'repair' ? f.context ?? 1 : f.type === 'denoise' ? 0.1 : 0.05)

// a file's background per channel (for denoise), kept for the last few files
const profiles = new Map()
async function profilesOf(abs, signal) {
  let k = abs
  try {
    const st = statSync(abs)
    k = `${abs}|${st.size}|${st.mtimeMs}`
  } catch {}
  let p = profiles.get(k)
  if (!p) {
    p = decode(abs, 0, null, signal).then(({ channels }) => channels.map((x) => noiseProfile(x)))
    p.catch(() => profiles.delete(k))
    profiles.set(k, p)
    while (profiles.size > 6) profiles.delete(profiles.keys().next().value)
  }
  return p
}

/**
 * The fixes made on decoded audio, in their order: `channels` (in place) start `offset` s into the file.
 * `profiles`: the file's background per channel (needed for denoise).
 */
function applyPcm(channels, rate, list, offset, profiles) {
  for (const f of list) {
    const ranged = f.start != null && f.end != null
    const a = ranged ? Math.round((f.start - offset) * rate) : 0
    const b = ranged ? Math.round((f.end - offset) * rate) : channels[0].length
    if (f.type === 'repair') repairPcm(channels, rate, [f], offset)
    else if (f.type === 'declick') declickChannels(channels, rate, a, b, f.strength ?? 5)
    else if (f.type === 'denoise') denoiseChannels(channels, profiles, f.amount ?? 12, a, b, { ramp: Math.round(0.01 * rate) })
  }
}

/** Run FFmpeg with `args`, feeding it `input` (or nothing); resolves with its output. `signal`: stop it (no one wants it now). */
function run(args, input, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('cancelled'))
    const ff = spawn(ffmpegPath, args, { windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) })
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
export async function decode(abs, from = 0, dur = null, signal) {
  const wav = await run(['-v', 'error', ...(from > 0 ? ['-ss', String(t(from))] : []), '-i', abs, ...(dur ? ['-t', String(t(dur))] : []), '-vn', '-c:a', 'pcm_f32le', '-f', 'wav', '-'], null, signal)
  const out = parseWav(wav)
  if (!out) throw new Error(`could not decode ${path.basename(abs)}`)
  return out
}

/** A WAV (16-bit or float, as FFmpeg writes it) as float channels and its rate; null if it isn't one. */
export function parseWav(wav) {
  let p = 12
  let fmt = 0
  let bits = 0
  let ch = 0
  let rate = 0
  let data = null
  while (p + 8 <= wav.length) {
    const id = wav.toString('ascii', p, p + 4)
    const size = wav.readUInt32LE(p + 4)
    if (id === 'fmt ') {
      fmt = wav.readUInt16LE(p + 8)
      ch = wav.readUInt16LE(p + 10)
      rate = wav.readUInt32LE(p + 12)
      bits = wav.readUInt16LE(p + 22)
      if (fmt === 0xfffe) fmt = wav.readUInt16LE(p + 32) // extensible: the real format in the sub-format
    } else if (id === 'data') {
      data = wav.subarray(p + 8, Math.min(wav.length, p + 8 + size))
      break
    }
    p += 8 + size + (size & 1)
  }
  if (!ch || !rate || !data) return null
  const float = fmt === 3 && bits === 32
  if (!float && !(fmt === 1 && bits === 16)) return null
  const size = bits / 8
  const n = Math.floor(data.length / size / ch)
  const channels = Array.from({ length: ch }, () => new Float32Array(n))
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const o = (i * ch + c) * size
    channels[c][i] = float ? data.readFloatLE(o) : data.readInt16LE(o) / 32768
  }
  return { channels, rate }
}

/** Float channels as a 32-bit float WAV. */
export function wavOf(channels, rate) {
  const ch = channels.length
  const body = interleave(channels)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + body.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(3, 20)
  h.writeUInt16LE(ch, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * ch * 4, 28)
  h.writeUInt16LE(ch * 4, 32)
  h.writeUInt16LE(32, 34)
  h.write('data', 36)
  h.writeUInt32LE(body.length, 40)
  return Buffer.concat([h, body])
}

/** 16-bit WAV of float channels (half the size of wavOf's, for long listens). */
function wav16(channels, rate) {
  const ch = channels.length
  const n = channels[0].length
  const body = Buffer.alloc(n * ch * 2)
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) body.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(channels[c][i] * 32767))), (i * ch + c) * 2)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + body.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(ch, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * ch * 2, 28)
  h.writeUInt16LE(ch * 2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(body.length, 40)
  return Buffer.concat([h, body])
}

// the part as it plays, kept for the last two loops listened to (each window of a loop reuses it)
const parts = new Map()
function partOf(abs, list, shape, signal) {
  const k = JSON.stringify([abs, list, shape])
  let p = parts.get(k)
  if (!p) {
    p = listenWindow(abs, shape.start ?? 0, shape.end, list, shape, signal).then((w) => {
      const one = parseWav(w)
      if (!one) throw new Error('could not render the part')
      return one
    })
    p.catch(() => parts.delete(k))
    parts.set(k, p)
    while (parts.size > 2) parts.delete(parts.keys().next().value)
  }
  return p
}

/**
 * How the file loops: the part it plays (shape: start, end, fades; with the fixes) repeated, each repeat starting
 * `overlap` seconds before the last one ends, so its fade out runs under the next one's fade in. Without `len`:
 * about a minute (at least 3 repeats), for parts up to 2 minutes. With `len`: `len` seconds of the repeats from
 * `at` seconds into them (16-bit), for a part of any length (up to 10 minutes). Resolves with the WAV and the
 * seconds between repeats.
 */
export async function loopWindow(abs, list, shape, overlap = 0, { at = 0, len = null, signal } = {}) {
  const { channels, rate } = await partOf(abs, list, shape, signal)
  if (len != null) {
    const L = channels[0].length
    const O = Math.min(Math.round(overlap * rate), Math.floor(L / 2))
    const step = Math.max(1, L - O)
    const A = Math.max(0, Math.round(at * rate))
    const W = Math.max(1, Math.round(len * rate))
    const out = channels.map(() => new Float32Array(W))
    const k0 = Math.max(0, Math.ceil((A - L + 1) / step))
    const k1 = Math.floor((A + W - 1) / step)
    for (let k = k0; k <= k1; k++) {
      const s = k * step // the repeat's start in the repeats
      const i0 = Math.max(A, s)
      const i1 = Math.min(A + W, s + L)
      for (let c = 0; c < channels.length; c++) {
        const x = channels[c]
        const y = out[c]
        for (let i = i0; i < i1; i++) y[i - A] += x[i - s]
      }
    }
    return { wav: wav16(out, rate), period: step / rate }
  }
  const L = channels[0].length
  const O = Math.min(Math.round(overlap * rate), Math.floor(L / 2))
  const step = Math.max(1, L - O)
  const n = Math.max(3, Math.min(60, Math.ceil((60 * rate) / step)))
  const total = step * (n - 1) + L
  if (total > 180 * rate * 2) throw new Error('too long to loop here')
  const out = channels.map(() => new Float32Array(total))
  for (let k = 0; k < n; k++) for (let c = 0; c < channels.length; c++) {
    const x = channels[c]
    const y = out[c]
    for (let i = 0, j = k * step; i < L; i++, j++) y[j] += x[i]
  }
  return { wav: wavOf(out, rate), period: step / rate }
}

/**
 * The join of a long part: its last `seconds` then its first, the second starting `overlap` seconds before the
 * first ends (as loopWindow, for parts too long to repeat whole). Resolves with the WAV and where the join starts.
 */
export async function seamWindow(abs, list, shape, overlap = 0, seconds = 6) {
  const a = shape.start ?? 0
  const b = shape.end
  const O = Math.min(overlap, (b - a) / 2)
  const tail = parseWav(await listenWindow(abs, Math.max(a, b - seconds - O), b, list, shape))
  const head = parseWav(await listenWindow(abs, a, Math.min(b, a + seconds), list, shape))
  if (!tail || !head) throw new Error('could not render the join')
  const { rate } = tail
  const T = tail.channels[0].length
  const H = head.channels[0].length
  const o = Math.min(Math.round(O * rate), T, H)
  const out = tail.channels.map((x, c) => {
    const y = new Float32Array(T - o + H)
    y.set(x)
    const h = head.channels[c] ?? head.channels[0]
    for (let i = 0; i < H; i++) y[T - o + i] += h[i]
    return y
  })
  return { wav: wavOf(out, rate), join: (T - o) / rate }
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
 * A window of a file as WAV with its fixes (see windowArgs). With odd sounds, clicks or noise fixed in or near the
 * window, the window and what they need around it are decoded and fixed here, then the other fixes, fades and trim.
 */
export async function listenWindow(abs, from, to, list, shape, signal) {
  const near = pcmFixes(list).filter((f) => f.start == null || (f.end + reach(f) > from && f.start - reach(f) < to))
  if (!near.length) return run(windowArgs(abs, from, to, list, shape), null, signal)
  const lo = Math.max(0, Math.min(from, ...near.map((f) => (f.start == null ? from : f.start - reach(f)))) - 0.1)
  const hi = Math.max(to, ...near.map((f) => (f.end == null ? to : f.end + reach(f)))) + 0.1
  const pr = near.some((f) => f.type === 'denoise') ? await profilesOf(abs, signal) : []
  const { channels, rate } = await decode(abs, lo, hi - lo, signal)
  applyPcm(channels, rate, near, lo, pr)
  // back in the file's own times, so the other fixes, fades and trim line up
  const af = `asetpts=PTS+${t(lo)}/TB,${windowFilters(from, to, list, shape)}`
  return run(['-v', 'error', ...rawIn(rate, channels.length), '-af', af, '-f', 'wav', '-'], interleave(channels), signal)
}
