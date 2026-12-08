/**
 * Level envelopes (RMS dBFS per 50 ms, see quiet.js), measured once per file
 * and cached by the file's fingerprint in <cacheDir>/envelopes/<id>.json, so
 * a moved or renamed file isn't measured again, and quiet regions can be
 * worked out for any threshold without decoding the file again.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { decodeMono } from './ffmpeg.js'
import { fingerprint } from './library.js'
import { levelEnvelope, builtInFades, quietRegions, fallingInto } from './quiet.js'

// Bump when the stored envelope changes meaning.
export const ENVELOPE_VERSION = 1
const RATE = 8000

const memo = new Map() // "file:size:mtime" → Promise<envelope>

/**
 * The level envelope of an audio file: { id, version, frame, duration,
 * median, levels }. `cacheDir` null: measured, not stored.
 */
export async function envelopeOf(file, cacheDir) {
  const st = await fs.stat(file)
  const key = `${path.resolve(file)}:${st.size}:${st.mtimeMs}:${cacheDir ?? ''}`
  if (!memo.has(key)) {
    const p = measure(file, st.size, cacheDir)
    memo.set(key, p)
    p.catch(() => memo.delete(key))
    if (memo.size > 2000) memo.delete(memo.keys().next().value)
  }
  return memo.get(key)
}

async function measure(file, size, cacheDir) {
  const id = await fingerprint(file, size)
  const store = cacheDir ? path.join(cacheDir, 'envelopes', `${id}.json`) : null
  if (store) {
    try {
      const known = JSON.parse(await fs.readFile(store, 'utf8'))
      if (known.version === ENVELOPE_VERSION) return { ...known, id }
    } catch {}
  }
  const env = { version: ENVELOPE_VERSION, ...levelEnvelope(await decodeMono(file, RATE), RATE) }
  env.duration = Math.round(env.duration * 1e4) / 1e4
  if (store) {
    await fs.mkdir(path.dirname(store), { recursive: true })
    await fs.writeFile(store, JSON.stringify(env))
  }
  return { ...env, id }
}

/**
 * Each set's files' built-in fades, [head, tail] in seconds, lined up with
 * `validFiles` ({ set: [name] }; names relative to `dir`): the data behind
 * `crossfade: "auto"`. A file that can't be measured gets [0, 0].
 */
export async function fadesOf(validFiles, dir, cacheDir) {
  const out = {}
  for (const [set, names] of Object.entries(validFiles)) {
    out[set] = []
    for (const name of names) {
      try {
        const { head, tail } = builtInFades(await envelopeOf(path.join(dir, name), cacheDir))
        out[set].push([head, tail])
      } catch {
        out[set].push([0, 0])
      }
    }
  }
  return out
}

/**
 * Each listed file's quiet regions ({ set: [[[start, end], ...]] }), from its
 * cached envelope: the data behind `enter` / `leave: "quiet"`. `opts` are the
 * layer's `quiet` settings ({ below: dB under the file's median, minLength })
 * and `loops` (a held loop joins its end to its start).
 */
export async function quietOf(validFiles, dir, cacheDir, { below = 12, minLength = 1, loops = false } = {}) {
  const out = {}
  for (const [set, names] of Object.entries(validFiles)) {
    out[set] = []
    for (const name of names) {
      try {
        const env = await envelopeOf(path.join(dir, name), cacheDir)
        // Each region also notes where the level starts falling into it.
        out[set].push(quietRegions(env, { thresholdDb: below, minLength, loops }).map(([s0, e0]) => [s0, e0, fallingInto(env, s0)]))
      } catch {
        out[set].push([])
      }
    }
  }
  return out
}

/** Whether a layer comes in or leaves at quiet points (it then needs quietOf). */
export const usesQuiet = (layerData) => layerData.enter === 'quiet' || layerData.leave === 'quiet'

export { usesAutoCrossfade } from './quiet.js'
