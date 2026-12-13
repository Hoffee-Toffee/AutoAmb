import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { mkdirSync, promises as fs, statSync } from 'fs'
import path from 'path'
import { ffmpegPath } from '../utils/ffmpeg.js'

// Decoded sounds, so a sound resumed in a later chunk is read from where it is
// instead of decoded (and resampled, shaped, pitched) from its first sample
// again in every chunk. An entry is the output of a sound's whole source chain
// (everything before the resume trim, see chunkProcessor.js) as raw 44.1 kHz
// stereo float32: reading it from byte 8·n gives exactly the samples that
// trimming n samples off the chain gives. Shared by every process on the
// machine (entries appear by rename, whole or not at all) and kept to a size
// by dropping the least recently used.

export const BYTES_PER_SAMPLE = 8 // stereo float32
export const MIN_SECONDS = 30 // shorter sounds are cheap to decode again

const building = new Map()

/** Settles once the builds started so far have (tests, tools). */
export const settled = () => Promise.all([...building.values()])

/** The cache key: the source file as it is now, and the chain that shapes it. */
export function cacheKey(file, chain) {
  let stat = ''
  try {
    const s = statSync(file)
    stat = `${s.size}:${Math.round(s.mtimeMs)}`
  } catch {}
  return createHash('sha1').update(`${path.resolve(file)}\n${stat}\n${chain}`).digest('hex').slice(0, 20)
}

export const entry = (dir, key) => path.join(dir, `${key}.f32`)

/** The entry's path if it is there (and marks it used), else null. */
export function lookup(dir, key) {
  const f = entry(dir, key)
  try {
    statSync(f)
  } catch {
    return null
  }
  const now = new Date()
  fs.utimes(f, now, now).catch(() => {})
  return f
}

/**
 * Renders the entry in the background, once per key per process. `chain`
 * reads input `0:a` and ends in `[label]`.
 */
export function build(dir, key, file, chain, label, { maxBytes = 4096 * 2 ** 20 } = {}) {
  if (building.has(key) || lookup(dir, key)) return building.get(key) ?? Promise.resolve()
  mkdirSync(dir, { recursive: true })
  const tmp = `${entry(dir, key)}.${process.pid}.tmp`
  const p = new Promise((resolve) => {
    const args = ['-v', 'error', '-guess_layout_max', '0', '-i', file, '-filter_complex', chain, '-map', `[${label}]`,
      '-ar', '44100', '-ac', '2', '-f', 'f32le', '-y', tmp]
    const ff = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    ff.stderr.on('data', (d) => { err += d })
    ff.on('error', () => resolve(false))
    ff.on('close', (code) => resolve(code === 0 || (console.warn(`decode cache: ${path.basename(file)}: ${err.trim().slice(0, 200)}`), false)))
  })
    .then(async (ok) => {
      if (ok) await fs.rename(tmp, entry(dir, key))
      else await fs.rm(tmp, { force: true })
      await evict(dir, maxBytes)
    })
    .catch(() => fs.rm(tmp, { force: true }).catch(() => {}))
    .finally(() => building.delete(key))
  building.set(key, p)
  return p
}

/** Drops the least recently used entries until the cache fits in maxBytes. */
export async function evict(dir, maxBytes) {
  let names
  try {
    names = await fs.readdir(dir)
  } catch {
    return
  }
  const entries = []
  for (const n of names.filter((n) => n.endsWith('.f32'))) {
    try {
      const s = await fs.stat(path.join(dir, n))
      entries.push({ f: path.join(dir, n), size: s.size, used: s.mtimeMs })
    } catch {}
  }
  let total = entries.reduce((a, e) => a + e.size, 0)
  for (const e of entries.sort((a, b) => a.used - b.used)) {
    if (total <= maxBytes) break
    // A render reading it keeps its copy (Linux); on Windows a busy file stays until next time.
    try {
      await fs.rm(e.f)
      total -= e.size
    } catch {}
  }
}
