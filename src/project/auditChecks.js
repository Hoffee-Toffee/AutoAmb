/**
 * Automatic checks for the audits (AUDIT-SPEC.md §1): warnings worked out
 * from measurements, shown on a layer's audit cards next to the clip they
 * relate to. They never block anything and never pass an audit: they say
 * where to listen first.
 *
 * Pure: the Studio server gathers each layer's facts (src/studio/reels.js,
 * from the engine's own gains, volumes, fades and crossfades and each file's
 * cached level envelope) and these functions apply the thresholds.
 *
 * Layer facts:
 *   { name, tags, published, levels: [LUFS at energy 0, 1, 2] (null: silent),
 *     sets: { [set]: [file facts] } }
 * File facts (levels in dB; envelope = RMS per 50 ms frame):
 *   { path, duration (after trims), loudness (LUFS, null: not measured),
 *     evenDb (the evening gain), gainDb (evening × the file's own volume),
 *     capped (evening gain at its +12 / −24 dB cap), volumes: [set volume at
 *     energy 0, 1, 2, 0 where the set is off], peakDb, medianDb, startDb,
 *     endDb (first and last frame inside the trims), nearEndDb (the frame
 *     100–150 ms before the end), head, tail (its quiet
 *     ends, after trims), fadeIn, fadeOut (as the engine plays it),
 *     loops (the layer loops it: joins apply), crossfade (its loop overlap) }
 */

/** The thresholds: tune here. */
export const THRESHOLDS = {
  levelLu: 4, // a layer this far above or below its tag's median (or reference) at an energy
  peakDbfs: -8, // a 50 ms frame this loud as played (at its set's loudest) may reach the limiter (−1 dBFS)
  evenLu: 4, // a file this far off its set's median, as played
  peakyDb: 6, // a file's loudest 50 ms this far over its set's typical, as played
  measureMin: -60, // loudness at or under this (or none): too short to measure, never evened
  cutDb: 10, // a file still within this of its median level 100–150 ms before its end is cut off (natural decays take longer)
  fadeCovers: 0.03, // a fade at least this long covers a loud end (s)
  startMinLength: 20, // only files at least this long (beds, music, ambiences) are checked for hard starts (s): hits start hard on purpose
  startDb: 6, // …whose first 50 ms is within this of their median level
  dipS: 1, // a loop seam whose quiet ends outlast the crossfade by this much dips (s)
  jumpDb: 12, // a plain loop join (no crossfade) whose end and start levels differ by this much
  quieterDb: 3, // a layer this much quieter at energy 2 than at energy 0
}
export const ENERGIES = [0, 1, 2]

const r1 = (x) => Math.round(x * 10) / 10
const fmt = (x) => (x < 0 ? `−${Math.abs(r1(x)).toFixed(1)}` : r1(x).toFixed(1))
const dbOf = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity)
export const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : null
}
const short = (p) => String(p).split('/').pop()
const measured = (f, t = THRESHOLDS) => typeof f.loudness === 'number' && f.loudness > t.measureMin
/** A file's loudness as played, before its set's volume (LUFS). */
const played = (f) => f.loudness + (f.gainDb ?? 0)

/** Clip ids, shared with the reels. */
export const clipId = {
  ends: (set, file) => `ends:${set}:${file}`,
  join: (set, file) => `join:${set}:${file}`,
  even: (set, file) => `even:${set}:${file}`,
  level: (e, who = 'layer') => `level:${e}:${who}`,
}

/**
 * A layer's level as played at each energy (LUFS): per set on at that energy,
 * the median of its files' loudness as played plus its volume; the sets
 * combined as a power mean (one sound at a time), or summed for stems (`sum`:
 * they play together); plus the master volume. An estimate (panning,
 * distance, ducking, density and the limiter aren't in it): read differences
 * of several dB, not one or two.
 */
export function layerLevels(sets, master = 1, { sum = false } = {}) {
  return ENERGIES.map((_, k) => {
    const parts = []
    for (const files of Object.values(sets ?? {})) {
      const m = median(files.filter((f) => measured(f)).map(played))
      const v = files[0]?.volumes?.[k] ?? 0
      if (m !== null && v > 0) parts.push(m + dbOf(v))
    }
    if (!parts.length) return null
    const power = parts.reduce((a, l) => a + 10 ** (l / 10), 0)
    return r1(10 * Math.log10(sum ? power : power / parts.length) + dbOf(master))
  })
}

/** The published layers with a tag (not `except`), with a level at energy 1. */
const ofTag = (tag, layers, except) => layers.filter((l) => l.published && l.name !== except && (l.tags ?? []).includes(tag) && l.levels?.[1] != null)

/**
 * The default reference for a tag: its published layer closest to the tag's
 * median level at energy 1 (null with none).
 */
export function defaultReference(tag, layers) {
  const list = ofTag(tag, layers)
  const m = median(list.map((l) => l.levels[1]))
  if (m === null) return null
  return [...list].sort((a, b) => Math.abs(a.levels[1] - m) - Math.abs(b.levels[1] - m) || a.name.localeCompare(b.name))[0].name
}

/**
 * Warnings for one layer: [{ kind, clip, set?, file?, text }], in the order
 * the cards show them. `layers`: every layer's facts (for the tag medians);
 * `references`: { tag: layer name } chosen (else the default).
 */
export function checkLayer(facts, { layers = [], references = {}, t = THRESHOLDS } = {}) {
  const out = []
  const add = (kind, clip, text, set = null, file = null) => out.push({ kind, clip, set, file, text })
  const sets = facts.sets ?? {}

  // ── Level: against the tag's median and its reference, at each energy ──
  const tag = (facts.tags ?? [])[0]
  if (tag && facts.levels) {
    const others = ofTag(tag, layers, facts.name)
    const refName = references[tag] ?? defaultReference(tag, layers)
    const ref = refName !== facts.name ? layers.find((l) => l.name === refName) : null
    ENERGIES.forEach((e, k) => {
      const mine = facts.levels[k]
      if (mine == null) return
      const notes = []
      let worst = 0
      const m = others.length >= 2 ? median(others.map((l) => l.levels[k]).filter((x) => x != null)) : null
      if (m !== null && Math.abs(mine - m) >= t.levelLu) {
        notes.push(`${fmt(Math.abs(mine - m))} LU ${mine > m ? 'above' : 'under'} the ${tag} median (${fmt(m)})`)
        worst = mine - m
      }
      const rl = ref?.levels?.[k]
      if (rl != null && Math.abs(mine - rl) >= t.levelLu) {
        notes.push(`${fmt(Math.abs(mine - rl))} LU ${mine > rl ? 'above' : 'under'} ${ref.name} (reference, ${fmt(rl)})`)
        if (Math.abs(mine - rl) > Math.abs(worst)) worst = mine - rl
      }
      if (notes.length) add('level', clipId.level(e), `At energy ${e}: about ${fmt(mine)} LUFS, ${notes.join(' and ')}: may be too ${worst > 0 ? 'loud' : 'quiet'}.`)
    })
  }
  if (facts.levels?.[0] != null && facts.levels?.[2] != null && facts.levels[0] - facts.levels[2] >= t.quieterDb) {
    add('level', clipId.level(2), `Gets quieter as energy rises: ${fmt(facts.levels[0])} LUFS at 0, ${fmt(facts.levels[2])} at 2.`)
  }

  for (const [set, files] of Object.entries(sets)) {
    // ── Level: peaks near the limiter ──
    for (const f of files) {
      const vmax = Math.max(0, ...(f.volumes ?? []))
      if (f.peakDb == null || !(vmax > 0)) continue
      const peak = f.peakDb + (f.gainDb ?? 0) + dbOf(vmax) + dbOf(facts.master ?? 1)
      if (peak >= t.peakDbfs) add('level', clipId.even(set, f.path), `${short(f.path)} (${set}) reaches ${fmt(peak)} dBFS over 50 ms as played at its loudest: may hit the limiter (−1 dBFS).`, set, f.path)
    }

    // ── Set evenness ──
    const loud = median(files.filter((f) => measured(f, t)).map(played))
    const peakMedian = median(files.filter((f) => f.peakDb != null).map((f) => f.peakDb + (f.gainDb ?? 0)))
    const evenOn = files.some((f) => f.evenDb !== undefined && f.evenDb !== null)
    for (const f of files) {
      const id = clipId.even(set, f.path)
      if (!measured(f, t)) {
        add('evenness', id, `${short(f.path)} is too short (or quiet) to measure${evenOn ? ', so it is never evened' : ''}: it plays at its recorded level.`, set, f.path)
        continue
      }
      if (f.capped) add('evenness', id, `${short(f.path)}: its evening gain is at the cap (${f.evenDb > 0 ? '+12' : '−24'} dB), so it stays ${f.evenDb > 0 ? 'quieter' : 'louder'} than the rest.`, set, f.path)
      if (files.length >= 2 && loud !== null && Math.abs(played(f) - loud) >= t.evenLu) {
        add('evenness', id, `${short(f.path)} is ${fmt(Math.abs(played(f) - loud))} LU ${played(f) > loud ? 'louder' : 'quieter'} than its set as played.`, set, f.path)
      }
      if (files.length >= 3 && f.peakDb != null && peakMedian !== null && f.peakDb + (f.gainDb ?? 0) - peakMedian >= t.peakyDb) {
        add('evenness', id, `${short(f.path)} is peaky: its loudest moment is ${fmt(f.peakDb + (f.gainDb ?? 0) - peakMedian)} dB over its set's typical.`, set, f.path)
      }
    }

    // ── Ends: loud ends (and long files' starts) with no fade covering them ──
    for (const f of files) {
      if (f.medianDb == null) continue
      const id = clipId.ends(set, f.path)
      if (f.nearEndDb != null && f.nearEndDb >= f.medianDb - t.cutDb && !((f.fadeOut ?? 0) >= t.fadeCovers)) {
        add('ends', id, `${short(f.path)} is still near full level 0.1 s before it ends (${fmt(f.nearEndDb - f.medianDb)} dB from its median), with no fade-out: cut off?`, set, f.path)
      }
      if (f.duration >= t.startMinLength && f.startDb != null && f.startDb >= f.medianDb - t.startDb && !((f.fadeIn ?? 0) >= t.fadeCovers)) {
        add('ends', id, `${short(f.path)} starts at full level with no fade-in: a hard start?`, set, f.path)
      }
    }

    // ── Joins: seams that dip or jump ──
    for (const f of files) {
      if (!f.loops) continue
      const id = clipId.join(set, f.path)
      const dip = (f.head ?? 0) + (f.tail ?? 0) - (f.crossfade ?? 0)
      if (dip >= t.dipS) add('joins', id, `${short(f.path)} dips for about ${fmt(dip)} s at each loop (its quiet ends ${fmt((f.head ?? 0) + (f.tail ?? 0))} s, crossfade ${(f.crossfade ?? 0).toFixed(2)} s).`, set, f.path)
      if (!((f.crossfade ?? 0) > 0.01) && f.endDb != null && f.startDb != null && Math.abs(f.endDb - f.startDb) >= t.jumpDb) {
        add('joins', id, `${short(f.path)}: the level jumps ${fmt(Math.abs(f.endDb - f.startDb))} dB at its loop join, with no crossfade.`, set, f.path)
      }
    }
  }
  return out
}

/** Warnings per kind: { kind: count }. */
export const countByKind = (warnings) => warnings.reduce((o, w) => ((o[w.kind] = (o[w.kind] ?? 0) + 1), o), {})
