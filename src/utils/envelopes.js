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

/** Bump when hitsOf measures differently (cached hits are then measured again). */
export const HITS_VERSION = 3
/** The span a stinger's loudest moment is measured over, s: sustained loudness, so a brief transient doesn't count. */
export const HIT_SPAN = 0.5

/** How close to its loudest a swell must be (dB) for its "rise" (hitsOf): from then on it covers the music. */
export const RISE_WITHIN = 6

/**
 * Each listed file's loudest moment, [seconds in, dBFS, rise] per file, lined up
 * with `validFiles`: where a stinger hits (a swell's peak comes seconds in).
 * The loudest HIT_SPAN (power mean), its middle: many stingers open with a
 * short hit as loud as the swell that follows, and the swell is what lands.
 * rise: seconds before that moment the file stays within RISE_WITHIN dB of
 * it (a swell that jumps up late has a short rise).
 * Kept in the layer's file cache, so packs carry it. Unmeasurable: [0, null].
 */
export async function hitsOf(validFiles, dir, cacheDir) {
  const out = {}
  for (const [set, names] of Object.entries(validFiles)) {
    out[set] = []
    for (const name of names) {
      try {
        const { frame, levels } = await envelopeOf(path.join(dir, name), cacheDir)
        const k = Math.max(1, Math.min(levels.length, Math.round(HIT_SPAN / frame)))
        const pow = levels.map((d) => 10 ** (d / 10))
        let sum = pow.slice(0, k).reduce((a, b) => a + b, 0)
        let best = sum
        let at = 0
        for (let i = 1; i + k <= pow.length; i++) {
          sum += pow[i + k - 1] - pow[i - 1]
          if (sum > best) [best, at] = [sum, i]
        }
        // Walk back from the loudest span while each span stays within RISE_WITHIN dB.
        const floor = best * 10 ** (-RISE_WITHIN / 10)
        let from = at
        let s = best
        for (let i = at - 1; i >= 0; i--) {
          s += pow[i] - pow[i + k]
          if (s < floor) break
          from = i
        }
        const r = (x) => Math.round(x * 1000) / 1000
        out[set].push([r((at + k / 2) * frame), Math.round(10 * Math.log10(best / k) * 10) / 10, r((at - from) * frame)])
      } catch {
        out[set].push([0, null])
      }
    }
  }
  return out
}

/** Seconds per frame of the coarse levels (levelsOf). */
export const COARSE_FRAME = 0.5

/**
 * Each listed file's level over time, coarse (dBFS per COARSE_FRAME s, the
 * power mean of the fine frames), lined up with `validFiles`: how loud the
 * music is at a moment (a stinger is set against it). Unmeasurable: [].
 */
export async function levelsOf(validFiles, dir, cacheDir) {
  const out = {}
  for (const [set, names] of Object.entries(validFiles)) {
    out[set] = []
    for (const name of names) {
      try {
        const { frame, levels } = await envelopeOf(path.join(dir, name), cacheDir)
        const per = Math.max(1, Math.round(COARSE_FRAME / frame))
        const coarse = []
        for (let i = 0; i < levels.length; i += per) {
          const part = levels.slice(i, i + per)
          const p = part.reduce((a, d) => a + 10 ** (d / 10), 0) / part.length
          coarse.push(Math.round(10 * Math.log10(p) * 10) / 10)
        }
        out[set].push(coarse)
      } catch {
        out[set].push([])
      }
    }
  }
  return out
}

/** A stinger layer (trigger 'cut') needs its files' hits; a layer a cut stops, its levels. */
export const usesHits = (layerData) => layerData.trigger === 'cut'
export const usesLevels = (layerData) => layerData.onCut === 'stop'

/** Whether a layer comes in or leaves at quiet points (it then needs quietOf). */
export const usesQuiet = (layerData) => layerData.enter === 'quiet' || layerData.leave === 'quiet'

export { usesAutoCrossfade } from './quiet.js'
