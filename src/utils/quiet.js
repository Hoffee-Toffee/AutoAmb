/**
 * Quiet regions (FILES-SPEC.md section 2): where a file's short-term level
 * stays under a threshold for a while. Pure functions over a file's level
 * envelope (RMS dBFS per 50 ms frame), which is measured once per file and
 * cached by its fingerprint (see envelopes.js), so any threshold can be tried
 * without decoding the file again.
 *
 * An envelope: { frame: 0.05, duration, median, levels: [dBFS per frame] }.
 * The last frame may be shorter than `frame` (it ends at `duration`).
 */

export const FRAME = 0.05
/** Level of a silent frame (dBFS). */
export const FLOOR = -120

/** RMS level per frame (dBFS, 0.1 dB steps) of mono samples at `rate` Hz. */
export function levelEnvelope(samples, rate, frame = FRAME) {
  const size = Math.max(1, Math.round(rate * frame))
  const levels = []
  for (let i = 0; i < samples.length; i += size) {
    const end = Math.min(samples.length, i + size)
    let sum = 0
    for (let j = i; j < end; j++) sum += samples[j] * samples[j]
    const ms = sum / (end - i)
    levels.push(ms > 0 ? Math.max(FLOOR, Math.round(10 * Math.log10(ms) * 10) / 10) : FLOOR)
  }
  return { frame, duration: samples.length / rate, median: medianLevel(levels), levels }
}

/** The file's typical level: the median of its frame levels (dBFS). */
export function medianLevel(levels) {
  if (!levels.length) return FLOOR
  const sorted = [...levels].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** The level under which a frame counts as quiet: `level` (absolute dBFS), else `thresholdDb` under the median. */
export function quietLevel(envelope, { thresholdDb = 12, level } = {}) {
  return typeof level === 'number' ? level : (envelope.median ?? medianLevel(envelope.levels)) - thresholdDb
}

const r3 = (x) => Math.round(x * 1000) / 1000

/**
 * Stretches where the level stays under the threshold for at least
 * `minLength` seconds: [[start, end], ...] in seconds, in order.
 *
 * - thresholdDb: dB under the file's median level (default 12), or `level`
 *   for an absolute dBFS threshold.
 * - minLength: shortest region kept (default 1 s), so the short gaps
 *   between words in speech don't count.
 * - loops: the file's end joins its start, so a quiet stretch across the
 *   loop seam is one region. It is given as [start, end] with end past the
 *   file's length (it runs on from 0 to end − duration). A file that is
 *   quiet throughout is one region [0, duration].
 */
export function quietRegions(envelope, { thresholdDb = 12, level, minLength = 1, loops = false } = {}) {
  const { levels } = envelope
  const frame = envelope.frame ?? FRAME
  const duration = envelope.duration ?? levels.length * frame
  const limit = quietLevel(envelope, { thresholdDb, level })
  const at = (k) => Math.min(duration, k * frame)
  const runs = []
  let from = -1
  for (let k = 0; k <= levels.length; k++) {
    const quiet = k < levels.length && levels[k] < limit
    if (quiet && from < 0) from = k
    else if (!quiet && from >= 0) {
      runs.push([at(from), at(k)])
      from = -1
    }
  }
  if (loops && runs.length > 1 && runs[0][0] === 0 && runs.at(-1)[1] === duration) {
    // Across the seam: the last run carries on into the first.
    const first = runs.shift()
    const last = runs.pop()
    runs.push([last[0], duration + first[1]])
  }
  return runs.filter(([s, e]) => e - s >= minLength - 1e-9).map(([s, e]) => [r3(s), r3(e)])
}

/**
 * Where the level starts falling into a quiet point at `at` seconds: walking
 * back from it while the level keeps rising (backwards), up to `maxLen` s.
 * A fade from there to `at` follows the file's own fall (FILES-SPEC §4).
 */
export function fallingInto(envelope, at, maxLen = 10) {
  const { levels } = envelope
  const frame = envelope.frame ?? FRAME
  let k = Math.min(levels.length - 1, Math.max(0, Math.round(at / frame)))
  const stop = Math.max(0, k - Math.round(maxLen / frame))
  while (k > stop && levels[k - 1] > levels[k] + 0.5) k--
  return r3(Math.min(at, k * frame))
}

/**
 * A file's built-in fades: the seconds at its start (`head`) and end
 * (`tail`) that are quieter than its body (under the threshold, default
 * 12 dB under the median). A file that loops dips by head + tail at the seam.
 */
export function builtInFades(envelope, { thresholdDb = 12, level } = {}) {
  const { levels } = envelope
  const frame = envelope.frame ?? FRAME
  const duration = envelope.duration ?? levels.length * frame
  const limit = quietLevel(envelope, { thresholdDb, level })
  let h = 0
  while (h < levels.length && levels[h] < limit) h++
  if (h === levels.length) return { head: r3(duration), tail: 0 } // quiet throughout
  let t = 0
  while (t < levels.length && levels[levels.length - 1 - t] < limit) t++
  // The last frame can be short: the tail ends at the file's end.
  const tail = t ? duration - (levels.length - t) * frame : 0
  return { head: r3(Math.min(duration, h * frame)), tail: r3(Math.max(0, tail)) }
}

/**
 * The auto loop crossfade (`crossfade: "auto"`): the file's own fade
 * lengths, head + tail, so a held loop's built-in fade-out and fade-in
 * overlap and the dip at the seam fills in. Capped at half the file.
 */
export function autoCrossfade(fades, duration = Infinity) {
  if (!fades) return 0
  return r3(Math.min((fades[0] ?? 0) + (fades[1] ?? 0), duration / 2))
}

/** Whether a layer (engine form) uses the auto loop crossfade anywhere: `crossfade` or `<set>_crossfade` "auto". */
export const usesAutoCrossfade = (layerData) =>
  Object.entries(layerData ?? {}).some(([k, v]) => (k === 'crossfade' || k.endsWith('_crossfade')) && v === 'auto')

/**
 * A set's loop crossfade in seconds for one of its files (the `crossfade`
 * setting, the set's over the layer's): a number as set, or for "auto" that
 * file's own head + tail (`layerData.fileFades`, lined up with the set's
 * files; 0 when not measured).
 */
export function crossfadeSeconds(layerData, setName, fileIndex) {
  const x = (setName ? layerData[`${setName}_crossfade`] : undefined) ?? layerData.crossfade
  if (x !== 'auto') return x
  return autoCrossfade(layerData.fileFades?.[setName]?.[fileIndex])
}
