import { spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import path from 'path'
import { ffmpegPath } from '../utils/ffmpeg.js'
import { BYTES_PER_SAMPLE, evict } from './decodeCache.js'

// The chunk mix in Node. FFmpeg only prepares each sound's source (decode,
// resample, cuts, fades, distance, pitch: chunkProcessor.sourceChain), once,
// into the decode cache; every chunk then reads the slice it needs and does
// here what FFmpeg's graph did after the source: delay, pan, the volume
// envelope per 10 ms frame, the sum, the master volume and the padding. Each
// step rounds to float32 as FFmpeg's float filters do (pan, volume, amix's
// multiply-add), so the result matches the FFmpeg mix.

export const SAMPLE_RATE = 44100
const FRAME = 441 // the volume envelope's step (chunkProcessor.js)
const CHANNELS = 2

/** A volume expression (chunkProcessor.volumeExpression) as a function of chunk time t. */
export function gainFunction(expr) {
  if (/^[0-9.]+$/.test(expr)) {
    const v = Number(expr)
    return () => v
  }
  if (!/^[-+*/().,0-9t clip]+$/.test(expr)) throw new Error(`unexpected volume expression: ${expr}`)
  const clip = (x, lo, hi) => Math.min(Math.max(x, lo), hi)
  // FFmpeg reads `t--1.2` as t - (-1.2); JavaScript would read a decrement.
  return new Function('clip', 't', `return ${expr.replace(/-(?=-)/g, '- ')}`).bind(null, clip)
}

/**
 * Mixes sounds into one chunk: Float32Array of `frames` interleaved stereo
 * frames. Each sound: { pcm (interleaved stereo, starting at the sound's
 * resume point), delay (frames), pan: [left, right] gains or null, gain
 * (t → volume) }, in the order FFmpeg's amix took them.
 */
export function mix(sounds, frames, masterVolume = 1) {
  const out = new Float32Array(frames * CHANNELS)
  const fr = Math.fround
  for (const s of sounds) {
    const len = Math.min(s.pcm.length / CHANNELS, frames - s.delay)
    if (len <= 0) continue
    const pl = s.pan ? fr(s.pan[0]) : 1
    const pr = s.pan ? fr(s.pan[1]) : 1
    const src = s.pcm
    const end = s.delay + len
    // A 10 ms frame at a time: one gain for the frame.
    for (let pos = s.delay; pos < end; ) {
      const k = (pos / FRAME) | 0
      const stop = Math.min(end, (k + 1) * FRAME)
      // FFmpeg evaluates the expression at the frame's start (pts · 1/44100), in double, then uses it as a float.
      const g = fr(s.gain(FRAME * k * (1 / SAMPLE_RATE)))
      let i = 2 * (pos - s.delay)
      let o = 2 * pos
      if (s.pan) {
        for (; pos < stop; pos++, i += 2, o += 2) {
          out[o] += fr(fr(src[i] * pl) * g)
          out[o + 1] += fr(fr(src[i + 1] * pr) * g)
        }
      } else if (g === 1) {
        for (; pos < stop; pos++, i += 2, o += 2) {
          out[o] += src[i]
          out[o + 1] += src[i + 1]
        }
      } else {
        for (; pos < stop; pos++, i += 2, o += 2) {
          out[o] += fr(src[i] * g)
          out[o + 1] += fr(src[i + 1] * g)
        }
      }
    }
  }
  if (masterVolume !== 1) {
    const v = Math.fround(masterVolume)
    for (let i = 0; i < out.length; i++) out[i] *= v
  }
  return out
}

/** A 32-bit float stereo 44.1 kHz WAV of interleaved samples. */
export function wavFile(samples) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  return Buffer.concat([wavHeader(data.length), data])
}

/** Writes wavFile(samples) without copying the samples. */
export async function writeWav(file, samples) {
  const fh = await fs.open(file, 'w')
  try {
    await fh.writev([wavHeader(samples.byteLength), Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)])
  } finally {
    await fh.close()
  }
}

function wavHeader(dataBytes) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + dataBytes, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(3, 20) // IEEE float
  h.writeUInt16LE(CHANNELS, 22)
  h.writeUInt32LE(SAMPLE_RATE, 24)
  h.writeUInt32LE(SAMPLE_RATE * CHANNELS * 4, 28)
  h.writeUInt16LE(CHANNELS * 4, 32)
  h.writeUInt16LE(32, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(dataBytes, 40)
  return h
}

/** `frames` stereo frames of a raw f32 file from frame `from` (fewer at its end). */
export async function readFrames(file, from, frames) {
  const fh = await fs.open(file, 'r')
  try {
    // Not zero-filled (only what is read is used); its own memory, so the samples are aligned.
    const bytes = Buffer.allocUnsafeSlow(Math.max(0, frames) * BYTES_PER_SAMPLE)
    const { bytesRead } = await fh.read(bytes, 0, bytes.length, from * BYTES_PER_SAMPLE)
    return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytesRead / 4) & ~1)
  } finally {
    await fh.close()
  }
}

const BATCH = 32 // sources per FFmpeg run (Windows caps a command line at 32 767 characters)

/**
 * Renders sources, BATCH per FFmpeg run: each job { file, chainAt(i) (its
 * source chain on input `${i}:a`: { parts, label }), out, trim: [startFrame,
 * endFrame] or null for all of it } to a raw f32 stereo file, written whole or
 * not at all.
 */
export async function renderSources(jobs) {
  // A stream renders chunks in parallel (render.workers): two chunks needing the same uncached source
  // share one render of it, and wait for it, rather than each writing it.
  const waits = []
  const own = []
  for (const j of jobs) {
    if (inFlight.has(j.out)) waits.push(inFlight.get(j.out))
    else if (!own.some((o) => o.out === j.out)) own.push(j)
  }
  const batches = []
  for (let i = 0; i < own.length; i += BATCH) {
    const batch = own.slice(i, i + BATCH)
    const p = (batches.at(-1) ?? Promise.resolve()).catch(() => {}).then(() => renderBatch(batch))
    for (const j of batch) inFlight.set(j.out, p)
    batches.push(p)
  }
  try {
    await Promise.all([...batches, ...waits])
  } finally {
    for (const j of own) inFlight.delete(j.out)
  }
}

/** Sources being rendered in this process: out file → the render's promise. */
const inFlight = new Map()
// Each FFmpeg run's own temp names: renders in parallel (in this process or another) never share one.
let runs = 0

async function renderBatch(jobs, again = true) {
  if (!jobs.length) return
  try {
    await renderOnce(jobs)
  } catch (err) {
    // The folder went while the render ran: on Linux, logind removes everything a user has in /dev/shm
    // (the decode cache) when that user's last login ends, unless linger is on (21-12: both streams
    // failed). It is made again and the render tried once more.
    const dirs = [...new Set(jobs.map((j) => path.dirname(j.out)))]
    if (!again || dirs.every((d) => existsSync(d))) throw err
    await Promise.all(dirs.map((d) => fs.mkdir(d, { recursive: true })))
    await renderBatch(jobs, false)
  }
}

async function renderOnce(jobs) {
  const run = `${process.pid}_${++runs}`
  const args = ['-v', 'error']
  for (const j of jobs) args.push('-guess_layout_max', '0', '-i', j.file)
  const graph = jobs
    .map((j, i) => [j, j.chainAt(i)])
    .map(([j, c], i) => `${c.parts.join(';')};[${c.label}]${j.trim ? `atrim=start_sample=${j.trim[0]}:end_sample=${j.trim[1]}` : 'anull'}[o${i}]`)
    .join(';')
  const script = `${jobs[0].out}.${run}.graph.txt`
  await fs.writeFile(script, graph)
  args.push('-filter_complex_script', script)
  const tmp = jobs.map((j) => `${j.out}.${run}.tmp`)
  jobs.forEach((j, i) => args.push('-map', `[o${i}]`, '-ar', String(SAMPLE_RATE), '-ac', '2', '-f', 'f32le', '-y', tmp[i]))
  try {
    await new Promise((resolve, reject) => {
      const ff = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      ff.stderr.on('data', (d) => { err += d })
      ff.on('error', reject)
      ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg (sources): ${err.trim().slice(0, 400)}`))))
    })
    await Promise.all(jobs.map((j, i) => fs.rename(tmp[i], j.out)))
  } finally {
    await Promise.all([script, ...tmp].map((f) => fs.rm(f, { force: true })))
  }
}

let lastEvict = 0
/** The decode cache kept to size, at most once a minute per process. */
export async function evictSometimes(dir, maxBytes) {
  if (Date.now() - lastEvict < 60_000) return
  lastEvict = Date.now()
  await evict(dir, maxBytes)
}

