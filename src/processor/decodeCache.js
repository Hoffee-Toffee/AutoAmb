import { spawn } from 'child_process'
import { createHash } from 'crypto'
import fsSync, { mkdirSync, promises as fs, readFileSync, statSync } from 'fs'
import os from 'os'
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
const MiB = 2 ** 20

/** Total and available memory in bytes (Linux: MemAvailable, which counts what the kernel can free). */
export function memory() {
  try {
    const m = readFileSync('/proc/meminfo', 'utf8')
    const kb = (k) => Number(m.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1]) * 1024
    const total = kb('MemTotal')
    const available = kb('MemAvailable')
    if (total > 0 && available >= 0) return { total, available }
  } catch {}
  return { total: os.totalmem(), available: os.freemem() }
}

/** Size and free bytes of the filesystem holding dir (null if unknown). */
export function diskOf(dir) {
  try {
    const s = fsSync.statfsSync(dir)
    return { size: s.blocks * s.bsize, free: s.bavail * s.bsize }
  } catch {
    return null
  }
}

/**
 * The size the cache may grow to when render.decodeCacheMB is "auto": what
 * memory is free now, less a reserve for the streams (the larger of 1.5 GiB and
 * 15%), at most 40% of the memory. It also leaves room on its own filesystem
 * (the larger of 512 MiB and 15% of it): in memory (/dev/shm, itself half the
 * memory) the streams' other files share it, and a full one fails their writes.
 * A cache in memory counts its own bytes as free, since dropping them frees
 * them. So it grows on an idle machine and shrinks as more streams start.
 * Never below 64 MiB unless the filesystem has no room.
 */
export function autoBytes(cached, { inMemory = false, mem = memory(), disk = null } = {}) {
  const reserve = Math.max(1536 * MiB, 0.15 * mem.total)
  let limit = Math.min(0.4 * mem.total, (inMemory ? cached : 0) + mem.available - reserve)
  if (disk) limit = Math.min(limit, cached + disk.free - Math.max(512 * MiB, 0.15 * disk.size))
  return Math.max(disk ? Math.min(64 * MiB, cached + disk.free - 512 * MiB) : 64 * MiB, limit, 0)
}

/** The cache's size limit: bytes, or a function of the bytes held (auto). */
export const limitOf = (cache) =>
  cache?.mb === 'auto'
    ? (cached) => autoBytes(cached, { inMemory: !!cache.inMemory, disk: cache.dir ? diskOf(cache.dir) : null })
    : (cache?.mb ?? 4096) * MiB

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
  // A nearly full filesystem is left to the streams' own files: the sound is decoded as usual.
  const disk = diskOf(dir)
  if (disk && disk.free < 768 * MiB) return Promise.resolve()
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

/** Drops the least recently used entries until the cache fits in maxBytes (bytes, or a function of the bytes held). */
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
  if (typeof maxBytes === 'function') maxBytes = maxBytes(total)
  for (const e of entries.sort((a, b) => a.used - b.used)) {
    if (total <= maxBytes) break
    // A render reading it keeps its copy (Linux); on Windows a busy file stays until next time.
    try {
      await fs.rm(e.f)
      total -= e.size
    } catch {}
  }
}
