/**
 * Crossfade at a handover seam (HOSTING-SPEC 8): a new process that takes a stream over renders
 * the old process's config as well for the first seconds after the handover time T, and mixes
 * the two with a linear ramp: out = (1 − a)·old + a·new, a going 0 → 1 over [T, T + fade).
 *
 * Linear on purpose: whatever both configs render identically passes through unchanged (bit for
 * bit), so only what differs crosses over. At T the output is exactly the old config's, so it
 * carries on from the old stream's last sample.
 *
 * The old process leaves what it plays from in its run folder (config-<pid>.json: the compiled
 * config, the file lists it loaded, and the library release it reads). When both compile to the
 * same thing (the common code-only deploy) there's nothing to fade: no second render at all.
 */
import { createHash } from 'crypto'
import { existsSync, promises as fs, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import { renderChunk } from '../engine/renderChunk.js'
import { wavPcm, SAMPLE_RATE, CHANNELS } from './streamer.js'

export const snapshotFile = (runDir, pid) => path.join(runDir, `config-${pid}.json`)

/** JSON with sorted keys, so the same data gives the same text whatever order it was built in. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

/**
 * What a run renders, as one hash: the compiled config and loaded file lists (not where the
 * library is, nor the start time), and each file's id in the library release (its manifest,
 * scripts/host-release.js) or, without one, the library folder itself.
 */
export function runHash(mainConfig, files, library) {
  const { audioDir, cacheDir, outDir, startTime, ...config } = mainConfig.config
  const { project, config: _all, ...rest } = mainConfig
  const lists = Object.fromEntries(Object.entries(files).map(([k, { playCounts, lastPlayedFiles, ...f }]) => [k, f]))
  let audio = library
  try {
    const manifest = JSON.parse(readFileSync(path.join(path.dirname(library), 'manifest.json'), 'utf8'))
    const used = new Set(Object.values(lists).flatMap((f) => Object.values(f.validFiles ?? {}).flat()))
    audio = [...used].sort().map((p) => manifest.files?.[`audio/${p}`]?.id ?? `${library}/${p}`)
  } catch {
    /* no release manifest: the folder stands for its files */
  }
  return createHash('sha1').update(stable({ config, rest, lists, audio })).digest('hex').slice(0, 16)
}

/** Save what this run plays from, for a process that takes over from it. Removed on exit. */
export function saveSnapshot(runDir, { mainConfig, files, library }, pid = process.pid) {
  const file = snapshotFile(runDir, pid)
  // Left behind by runs that didn't exit cleanly.
  for (const n of readdirSync(runDir)) {
    const m = /^config-(\d+)\.json$/.exec(n)
    if (m && +m[1] !== pid) {
      try {
        process.kill(+m[1], 0)
      } catch (e) {
        if (e.code !== 'EPERM') rmSync(path.join(runDir, n), { force: true })
      }
    }
  }
  const hash = runHash(mainConfig, files, library)
  writeFileSync(file, JSON.stringify({ hash, library, mainConfig, files }))
  process.on('exit', () => rmSync(file, { force: true }))
  return hash
}

/** The snapshot a running process left (null if none: a version from before crossfades). */
export function loadSnapshot(runDir, pid) {
  const file = snapshotFile(runDir, pid)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Mix `oldPcm` into `newPcm` in place (both f32le stereo from `start`): a = (t − from)/(to − from),
 * clamped to [0, 1], out = (1 − a)·old + a·new. Frames at or past `to` are left as they are (new).
 */
export function mixInto(newPcm, oldPcm, { start, from, to, rate = SAMPLE_RATE }) {
  const bytesPerFrame = 4 * CHANNELS
  const frames = Math.floor(newPcm.length / bytesPerFrame)
  const span = to - from
  for (let k = 0; k < frames; k++) {
    const a = Math.min(1, Math.max(0, (start + k / rate - from) / span))
    if (a >= 1) break
    for (let c = 0; c < CHANNELS; c++) {
      const off = k * bytesPerFrame + c * 4
      const o = off + 4 <= oldPcm.length ? oldPcm.readFloatLE(off) : 0
      newPcm.writeFloatLE((1 - a) * o + a * newPcm.readFloatLE(off), off)
    }
  }
}

/**
 * A chunk renderer (as renderChunk) that, for windows overlapping [from, to), also renders `old`
 * ({ soundscape, mainConfig }) and mixes the two into the new chunk's file. Elsewhere: renderChunk.
 */
export function crossfadeRenderer({ old, from, to }) {
  return async (soundscape, mainConfig, name, s, e) => {
    if (e <= from || s >= to) return renderChunk(soundscape, mainConfig, name, s, e)
    // One after the other: a worker stays one render at a time.
    const before = await renderChunk(old.soundscape, old.mainConfig, `${name}_old`, s, e)
    const after = await renderChunk(soundscape, mainConfig, name, s, e)
    const buf = await fs.readFile(after.tempFile)
    mixInto(wavPcm(buf), wavPcm(await fs.readFile(before.tempFile)), { start: s, from, to })
    await fs.writeFile(after.tempFile, buf)
    await fs.unlink(before.tempFile).catch(() => {})
    return after
  }
}
