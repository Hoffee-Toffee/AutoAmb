/**
 * Audit reels and checks (AUDIT-SPEC.md §1, stages 2 and 3): for one layer,
 * the facts the automatic checks read (src/project/auditChecks.js), each
 * audit's reel (a list of short clips, each with what to listen for) and the
 * clips' audio, rendered through the engine's own chunk renderer and cached
 * by everything that goes into them, so a re-open is instant.
 *
 * Clips are what the engine plays: gains from normalize.js and the file's own
 * volume, volumes from the layer's points (volumeAt / weightAt at the
 * layer's intensity for an energy, followIntensity), fades from fileFades,
 * trims from withFileSettings, loop overlaps from crossfadeSeconds, all
 * rendered by renderChunk. Pitch, panning and distance are left out of the
 * file clips (centre, as recorded); the Level and Across-energy clips are
 * whole-engine renders, so they have them.
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { unlink } from 'fs/promises'
import { spawn } from 'child_process'
import path from 'path'
import { normalizeGains } from '../engine/normalize.js'
import { createSoundscape, normalizeLayers, withFileSettings, fileFades } from '../engine/soundscape.js'
import { renderChunk } from '../engine/renderChunk.js'
import { followIntensity, CUT_LEAD } from '../director/stateless.js'
import { volumeAt, weightAt } from '../utils/intensity.js'
import { builtInFades, crossfadeSeconds, usesAutoCrossfade } from '../utils/quiet.js'
import { envelopeOf } from '../utils/envelopes.js'
import { seamPlan } from '../utils/seam.js'
import { ffmpegPath, measureAudio } from '../utils/ffmpeg.js'
import { loopsFiles } from '../project/audits.js'
import { checkLayer, layerLevels, defaultReference, countByKind, clipId, median, ENERGIES } from '../project/auditChecks.js'

/** Bump when what a clip sounds like changes for the same inputs (old renders are then not reused). */
const CLIP_VERSION = 2
const SEED = 'audit'
const T = 1_764_000_000 // on the chunk and epoch grids
const LEVEL_SECONDS = 8
const ENERGY_SECONDS = 20
const NUDGE_DB = 3 // the Level reel's "a little quieter / louder" versions
const EVEN_SECONDS = 3
const END_PART = 1.5
const START_PART = 0.5
const BREATH = 0.4 // silence between a file's end and its start in an Ends clip
const EDGE = 0.08 // the reel's own fade where it cuts a sound short
const COME_BEFORE = 4 // seconds of the mix before a layer enters (and after it has gone)
const COME_AFTER = 6 // seconds once it is fully in (and before its fade out starts)
const COME_MAX = 90 // the longest coming-and-going clip
const COME_SEARCH = 48 * 3600 // how far ahead the director's plan is searched for activations
const CUT_BEFORE = 10 // seconds before a cut (a stopping layer's fade, a stinger landing)
const CUT_AFTER = 6

const clamp2 = (x) => Math.max(0, Math.min(2, x))
const dbOf = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity)
const r2 = (x) => Math.round(x * 100) / 100
const short = (p) => String(p).split('/').pop()
const sha = (v) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20)

/** The listen lines per kind. */
const LISTEN = {
  ends: 'The end of each file (last 1.5 s), a breath, then its start (0.5 s), with the fades as played: clicks, cut-off tails, hard starts.',
  joins: 'Each loop seam (the end running into the start, overlapped as the engine does): dips, clicks, gaps, doubling.',
  evenness: 'Every file of each set, 3 s each, at its level as played: one sticking out, or wrong for its set.',
  level: `The same 8 s of mix (the always-on bed and the tag's reference) without the layer, then with it, at energy 0, 1 and 2; at 1 also with the layer ${NUDGE_DB} dB down and up: does it sit right in the mix?`,
  energy: 'The layer in the mix (bed and reference) at low, mid and high energy, 20 s each: density, rhythm, spacing and level as energy rises.',
  comings: 'The layer entering and leaving as the director plays it (from its real plan), over the always-on bed: each kind of transition it can take, and cuts. Fades too short or too long, a build-in that jumps, a stinger that doesn\'t land.',
}

/** A layer as the solo renders play it: always on, one epoch; a trigger layer plays its sounds in turn, 2 s apart. */
export function soloLayer(base, { rhythm = false } = {}) {
  let layer = { ...base, isConstant: true, trigger: undefined, rhythm: rhythm ? base.rhythm : undefined }
  if (base.trigger) {
    const intensity = Object.fromEntries(Object.entries(base.intensity ?? { 0: {} }).map(([k, v]) => [k, { ...v, frequency: 1 / 2 }]))
    layer = { ...layer, bufferBetweenSounds: true, variance: 0, intensity }
  }
  return layer
}

/** Whether a set's files run into themselves (see audits.js); spaced one-shots of an always-on layer don't. */
export { loopsFiles }

/** Convert a rendered WAV (32-bit float) to 16-bit PCM at `out`. */
function toPcm16(src, out) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-v', 'error', '-y', '-i', src, '-c:a', 'pcm_s16le', out], { windowsHide: true })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg (clip) exited ${code}: ${err.slice(0, 300)}`))))
  })
}

/**
 * deps: { layerIn(compiled, name), filesFor(compiled, name), cacheDir,
 * outDir (renders), quietly(fn), mixScape(s, name) → { cfg, sc } (the saved
 * project's mix with only `name` sounding), audition(s, name, seconds, keys,
 * seed) → { file } (the solo render along a shape) }.
 */
export function createReels(deps) {
  const { layerIn, filesFor, cacheDir, outDir, quietly = (fn) => fn() } = deps
  const factsMemo = new Map() // "state key|layer|envelopes" → Promise<facts>
  const inFlight = new Map() // clip key → Promise<file>

  /** A layer's facts (see auditChecks.js), plus what the reels need: the engine layer, files, events' makings. */
  function factsOf(s, name, { envelopes = true } = {}) {
    const k = `${s.key}|${name}|${envelopes}`
    if (!factsMemo.has(k)) {
      const p = measureFacts(s, name, envelopes)
      p.catch(() => factsMemo.delete(k))
      factsMemo.set(k, p)
      if (factsMemo.size > 600) factsMemo.delete(factsMemo.keys().next().value)
    }
    return factsMemo.get(k)
  }

  async function measureFacts(s, name, envelopes) {
    const base = layerIn(s.compiled, name)
    if (!base) throw Object.assign(new Error(`no layer '${name}'`), { status: 404 })
    const layerData = normalizeLayers({ [name]: base })[name]
    const files = await filesFor(s.compiled, name)
    const own = withFileSettings(files)
    const mode = layerData.normalize ?? s.compiled.config.normalize ?? false
    const evening = normalizeGains(layerData, files, s.compiled.config.normalize)
    const master = s.compiled.config.volume ?? 1
    const src = s.read.layers[name] ?? {}
    const ld = own.fades && usesAutoCrossfade(layerData) ? { ...layerData, fileFades: own.fades } : layerData
    const sets = {}
    const making = {} // set → [{ abs, filename, trimStart, duration, gain, fadeIn, fadeOut, crossfade }]
    for (const [set, list] of Object.entries(files.validFiles ?? {})) {
      const loops = loopsFiles(src, set)
      const volumes = ENERGIES.map((g) => {
        const i = clamp2(followIntensity(layerData, g))
        return weightAt(layerData, set, i) > 0 ? volumeAt(layerData, set, i) : 0
      })
      // The set's loudest where it is on, over intensity 0–2 (as the file previews play it).
      let vmax = 0
      let any = 0
      for (let j = 0; j <= 40; j++) {
        const v = volumeAt(layerData, set, j / 20)
        any = Math.max(any, v)
        if (weightAt(layerData, set, j / 20) > 0) vmax = Math.max(vmax, v)
      }
      sets[set] = []
      making[set] = []
      for (let i = 0; i < list.length; i++) {
        const filename = list[i]
        const opt = files.options?.[set]?.[filename] ?? {}
        const rawDur = files.durations?.[set]?.[i] ?? 0
        const duration = own.durations?.[set]?.[i] ?? rawDur
        const even = evening(set, filename)
        const gain = even * (opt.volume ?? 1)
        const loudness = files.loudness?.[set]?.[i] ?? null
        const abs = path.join(s.audioDir ?? '', base.category ?? '', filename)
        const env = envelopes ? await quietly(() => envelopeOf(abs, cacheDir)).catch(() => null) : null
        const trimStart = opt.trimStart ?? 0
        const trimEnd = opt.trimEnd ?? 0
        let peakDb = null
        let medianDb = null
        let startDb = null
        let endDb = null
        let nearEndDb = null
        let head = 0
        let tail = 0
        if (env?.levels?.length) {
          const fr = env.frame ?? 0.05
          const k0 = Math.min(env.levels.length - 1, Math.floor(trimStart / fr))
          const k1 = Math.max(k0 + 1, Math.ceil((rawDur - trimEnd) / fr))
          const slice = env.levels.slice(k0, k1)
          peakDb = Math.max(...slice)
          medianDb = median(slice)
          startDb = slice[0]
          endDb = slice.at(-1)
          nearEndDb = slice.length >= 3 ? slice.at(-3) : null
          const bf = builtInFades(env)
          head = Math.max(0, bf.head - trimStart)
          tail = Math.max(0, bf.tail - trimEnd)
        }
        const builtIn = own.fades?.[set]?.[i] ?? [head, tail]
        const f = fileFades(layerData, set, opt, () => builtIn)
        const fadeIn = f.fadeIn > 0 ? Math.min(f.fadeIn, duration) : 0
        const fadeOut = f.fadeOut > 0 ? Math.min(f.fadeOut, duration) : 0
        const crossfade = loops ? Math.min(Number(crossfadeSeconds(ld, set, i)) || 0, duration / 2) : 0
        const measuredOk = typeof loudness === 'number' && loudness > -60
        const evenDb = mode === false ? null : r2(dbOf(even))
        sets[set].push({
          path: filename, duration, loudness, evenDb, gainDb: r2(dbOf(gain)),
          capped: Boolean(measuredOk && evenDb !== null && (evenDb >= 11.99 || evenDb <= -23.99)),
          volumes, peakDb, medianDb, startDb, endDb, nearEndDb, head, tail, fadeIn, fadeOut, loops, crossfade,
        })
        making[set].push({ abs, filename, trimStart, duration, gain, vmax: vmax || any, fadeIn, fadeOut, crossfade })
      }
    }
    const levels = layerLevels(sets, master, { sum: layerData.cycleMode === 'stems' })
    return { name, tags: src.tags ?? [], published: src.status === 'published', always: Boolean(src.always), master, levels, sets, making, layerData }
  }

  /** Light facts (levels only) of every published layer, for the tag medians. */
  async function publishedFacts(s) {
    const out = []
    for (const [n, j] of Object.entries(s.read.layers)) {
      if (j?.status !== 'published' || !layerIn(s.compiled, n)) continue
      out.push(await factsOf(s, n, { envelopes: false }).catch(() => null))
    }
    return out.filter(Boolean)
  }

  /** The always-on bed: published always-on layers that loop or hold a file. */
  const bedOf = (s, except) =>
    Object.entries(s.read.layers)
      .filter(([n, j]) => n !== except && j?.status === 'published' && j.always && ([j.hold].flat().includes('file') || j.crossfade != null) && layerIn(s.compiled, n))
      .map(([n]) => n)
      .sort()

  /** A layer's warnings and level context. `references`: { tag: layer } chosen. */
  async function checks(s, name, references = {}) {
    const facts = await factsOf(s, name)
    const layers = await publishedFacts(s)
    if (!layers.some((l) => l.name === name)) layers.push(facts)
    const warnings = checkLayer(facts, { layers, references })
    const tag = facts.tags[0] ?? null
    let level = null
    if (tag) {
      const members = layers.filter((l) => l.published && l.tags.includes(tag))
      level = {
        tag,
        median: ENERGIES.map((_, k) => median(members.filter((l) => l.name !== name).map((l) => l.levels?.[k]))),
        reference: references[tag] ?? defaultReference(tag, layers),
        defaultReference: defaultReference(tag, layers),
        candidates: members.map((l) => ({ name: l.name, levels: l.levels })).sort((a, b) => a.name.localeCompare(b.name)),
      }
    }
    return { layer: name, levels: facts.levels, level, warnings, counts: countByKind(warnings), bed: bedOf(s, name) }
  }

  /** Counts of warnings per layer and kind ({ layer: { kind: n } }), filled into `out` layer by layer. */
  async function allCounts(s, references = {}, names = Object.keys(s.read.layers), out = {}) {
    const layers = await publishedFacts(s)
    for (const n of names) {
      if (!layerIn(s.compiled, n)) continue
      try {
        const facts = await factsOf(s, n)
        out[n] = countByKind(checkLayer(facts, { layers: layers.some((l) => l.name === n) ? layers : [...layers, facts], references }))
      } catch {}
    }
    return out
  }

  // ── reels ──
  const note = (f) => {
    const bits = []
    if (f.fadeIn > 0) bits.push(`fade in ${r2(f.fadeIn)} s`)
    if (f.fadeOut > 0) bits.push(`fade out ${r2(f.fadeOut)} s`)
    return bits.join(', ') || 'no fades'
  }

  /** A kind's clips: [{ id, label, what, detail, set, file, seconds, warn: [text] }], warned ones first. */
  async function reel(s, name, kind, references = {}) {
    const facts = await factsOf(s, name)
    const { warnings } = await checks(s, name, references)
    const warnOf = (id) => warnings.filter((w) => w.clip === id).map((w) => w.text)
    const clips = []
    const each = (fn) => {
      for (const [set, files] of Object.entries(facts.sets)) files.forEach((f, i) => fn(set, f, facts.making[set][i]))
    }
    let text = null
    if (kind === 'ends') {
      each((set, f, m) => clips.push({ id: clipId.ends(set, f.path), label: short(f.path), what: set, detail: note(m), set, file: f.path, seconds: r2(Math.min(END_PART, m.duration) + BREATH + Math.min(START_PART + EDGE, m.duration)) }))
    } else if (kind === 'joins') {
      each((set, f, m) => {
        if (!f.loops) return
        const p = seamPlan(m.duration, { seconds: 4, crossfade: m.crossfade })
        clips.push({ id: clipId.join(set, f.path), label: short(f.path), what: set, detail: m.crossfade > 0 ? `crossfade ${r2(m.crossfade)} s` : 'plain join (no crossfade)', set, file: f.path, seconds: p.length })
      })
      if (facts.always) {
        const epoch = s.compiled.config.constantEpoch ?? 300
        for (let i = 1; i <= 3; i++) clips.push({ id: `epoch:${i}`, label: `Always-on join ${i}`, what: `every ${Math.round(epoch / 60)} min`, detail: 'the mix with only this layer, 3 s each side of an epoch handover', set: null, file: null, seconds: 6 })
      }
      if (!clips.length) text = 'No file here runs into itself, so there are no loop seams to play: listen to sounds back to back with the transport, and tick it by hand.'
    } else if (kind === 'evenness') {
      each((set, f, m) => {
        const lufs = typeof f.loudness === 'number' && f.loudness > -60 ? `${(f.loudness + f.gainDb + dbOf(m.vmax) + dbOf(facts.master)).toFixed(1)} LUFS as played` : 'not measured'
        clips.push({ id: clipId.even(set, f.path), label: short(f.path), what: set, detail: lufs, set, file: f.path, seconds: r2(Math.min(EVEN_SECONDS, m.duration)) })
      })
    } else if (kind === 'level' || kind === 'energy') {
      const ctx = await contextOf(s, name, references)
      const mix = ctx.length ? ctx.join(' + ') : null
      const est = (x) => (x == null ? 'silent alone' : `alone est. ${x.toFixed(1)} LUFS`)
      if (!mix) text = 'No always-on bed and no reference, so there is no mix to hear it in: the clips are the layer alone.'
      if (kind === 'level') {
        ENERGIES.forEach((e, k) => {
          if (mix) clips.push({ id: clipId.level(e, 'without'), label: `Energy ${e} · mix without it`, what: mix, detail: 'the context', set: null, file: null, seconds: LEVEL_SECONDS, energy: e, measure: true })
          clips.push({ id: clipId.level(e, 'with'), label: `Energy ${e} · mix with ${name}`, what: mix ? `${mix} + ${name}` : name, detail: est(facts.levels?.[k]), set: null, file: null, seconds: LEVEL_SECONDS, energy: e, measure: true })
          if (e === 1) {
            for (const [who, db] of [['down', -NUDGE_DB], ['up', NUDGE_DB]]) {
              clips.push({ id: clipId.level(e, who), label: `Energy ${e} · with ${name} ${db > 0 ? '+' : '−'}${NUDGE_DB} dB`, what: mix ? `${mix} + ${name}` : name, detail: `as if its volume were ${db > 0 ? 'up' : 'down'} ${NUDGE_DB} dB`, set: null, file: null, seconds: LEVEL_SECONDS, energy: e, measure: true })
            }
          }
        })
      } else {
        const names = ['Low', 'Mid', 'High']
        ENERGIES.forEach((e, k) => {
          clips.push({ id: `ctx:${e}`, label: `${names[k]} (energy ${e}) · ${name} in the mix`, what: mix ? `${mix} + ${name}` : name, detail: `layer intensity ${r2(clamp2(followIntensity(facts.layerData, e)))}, rhythm on`, set: null, file: null, seconds: ENERGY_SECONDS, energy: e, measure: true })
        })
      }
    } else if (kind === 'comings') {
      const plan = await comingsOf(s, name)
      clips.push(...plan.clips.map(({ id, label, what, detail, seconds }) => ({ id, label, what, detail, set: null, file: null, seconds })))
      text = plan.note
    }
    for (const c of clips) c.warn = warnOf(c.id)
    // Warned clips first (in their own order), then the rest; Level and Across energy keep their order.
    const ordered = kind === 'level' || kind === 'energy' ? clips : [...clips.filter((c) => c.warn.length), ...clips.filter((c) => !c.warn.length)]
    return { layer: name, kind, listen: LISTEN[kind] ?? '', clips: ordered, note: text }
  }

  /** The mix a layer is heard in for Level and Across energy: the always-on bed and its tag's reference (not itself). */
  async function contextOf(s, name, references) {
    const c = await checks(s, name, references)
    const ref = c.level?.reference && c.level.reference !== name ? [c.level.reference] : []
    return [...new Set([...bedOf(s, name), ...ref])].filter((n) => layerIn(s.compiled, n))
  }

  // ── clip audio ──
  /** Render the window [from, to) of some events (engine form) to `out`. */
  async function renderEvents(s, events, from, to, out) {
    const sc = { eventsInWindow: (t0, t1) => events.filter((e) => e.start < t1 && e.start + e.duration > t0).map((e) => ({ ...e })) }
    return renderScape(s, sc, from, to, out)
  }
  async function renderScape(s, sc, from, to, out, cfg0 = s.compiled) {
    const tmpDir = path.join(outDir, '_chunks')
    mkdirSync(tmpDir, { recursive: true })
    const cfg = { ...cfg0, config: { ...cfg0.config, outDir: tmpDir } }
    const r = await quietly(() => renderChunk(sc, cfg, `audit_${process.pid}_${Date.now()}_${Math.round(Math.random() * 1e6)}`, from, to))
    try {
      await toPcm16(r.tempFile, out)
    } finally {
      unlink(r.tempFile).catch(() => {})
    }
  }

  /** One play of a file as the engine makes it (level: linear, before the master). */
  function playOf(m, start, level, { cut } = {}) {
    const duration = cut !== undefined && cut < m.duration ? cut : m.duration
    const e = {
      file: m.abs, filename: m.filename, layer: 'audit', set: 'audit', start, duration,
      startVolume: level, endVolume: level, volumeEnvelope: [{ time: start, volume: level }, { time: start + duration, volume: level }],
    }
    if (m.trimStart > 0) e.fileOffset = m.trimStart
    if (m.fadeIn > 0) e.fadeIn = Math.min(m.fadeIn, duration)
    if (cut !== undefined && cut < m.duration) e.fadeOut = Math.min(EDGE, duration) // the reel's cut, not the engine's
    else if (m.fadeOut > 0) e.fadeOut = Math.min(m.fadeOut, duration)
    return e
  }

  /**
   * Some layers at a forced energy, each always on (the Level and Across-energy
   * clips). `rhythm`: the layers that keep their rhythm; `gainDb`: { layer: dB }.
   */
  async function forcedScape(s, names, g, { rhythm = [], gainDb = {} } = {}) {
    const layers = {}
    const files = {}
    for (const n of names) {
      layers[n] = soloLayer(layerIn(s.compiled, n), { rhythm: rhythm.includes(n) })
      files[n] = await filesFor(s.compiled, n)
    }
    const norm = normalizeLayers(layers)
    const cfg = { ...s.compiled, director: {}, layers, config: { ...s.compiled.config, seed: SEED, startTime: T, constantEpoch: 3600 } }
    const director = { intensityAt: (n, _t) => clamp2(followIntensity(norm[n], g)), activationsInRange: () => [] }
    const sc = createSoundscape(cfg, files, { director, notBefore: T })
    const scaled = Object.entries(gainDb).filter(([, db]) => db)
    if (!scaled.length) return { cfg, sc }
    const gains = Object.fromEntries(scaled.map(([n, db]) => [n, 10 ** (db / 20)]))
    const scale = (e) => {
      const k = gains[e.layer]
      if (!k) return e
      return { ...e, startVolume: e.startVolume * k, endVolume: e.endVolume * k, volumeEnvelope: e.volumeEnvelope?.map((p) => ({ ...p, volume: p.volume * k })) }
    }
    return { cfg, sc: { ...sc, eventsInWindow: (...args) => sc.eventsInWindow(...args).map(scale) } }
  }

  /**
   * A clip of the mix at energy `g`: the context layers, with or without `name`
   * (nudged by `gainDb`), from just before the layer's first sound, so the
   * with and without clips are the same stretch of the same mix.
   */
  async function mixClip(s, name, ctx, g, { withLayer, gainDb = 0, rhythm = false, seconds }, out) {
    const all = [...ctx, name]
    const opts = { rhythm: rhythm ? [name] : [], gainDb: { [name]: gainDb } }
    const full = await forcedScape(s, all, g, opts)
    const first = full.sc.eventsInWindow(T, T + 600, { includeEarlier: false }).find((e) => e.layer === name && e.start >= T)
    const from = Math.round((first ? Math.max(T, first.start - 0.5) : T) * 100) / 100
    const { cfg, sc } = withLayer ? full : await forcedScape(s, ctx, g, opts)
    await renderScape(s, sc, from, from + seconds, out, cfg)
  }

  // ── coming and going (stage 3): real activations from the director's plan ──
  const comingsMemo = new Map() // state key|layer → Promise<{ clips, note }>
  function comingsOf(s, name) {
    const k = `${s.key}|${name}`
    if (!comingsMemo.has(k)) {
      const p = planComings(s, name)
      p.catch(() => comingsMemo.delete(k))
      comingsMemo.set(k, p)
      if (comingsMemo.size > 200) comingsMemo.delete(comingsMemo.keys().next().value)
    }
    return comingsMemo.get(k)
  }

  /**
   * Search the director's plan (from T, the same plan the streams play for this
   * seed) for this layer's activations, and pick one to hear entering and one
   * leaving for each kind of transition it takes, plus a cut where it has one:
   * [{ id, label, what, detail, seconds, from, to, extra: [layers heard besides the bed] }].
   */
  async function planComings(s, name) {
    const facts = await factsOf(s, name, { envelopes: false })
    const { sc } = await deps.fullScape(s)
    const director = sc.director
    const l = facts.layerData
    const bed = bedOf(s, name)
    const mixOf = (extra = []) => [...new Set([...bed, ...extra])].filter((n) => n !== name)
    // The bed by name; the layers a cut stops (or the stingers it fires) as a group.
    const what = (extra, group) => [...bed, ...(extra.length ? [group] : []), name].join(' + ')
    const clips = []
    if (facts.always) return { clips, note: 'Always on: it never comes or goes, so there is nothing to hear here.' }
    if (!director?.activationsInRange) return { clips, note: 'This project has no director, so layers never come and go.' }
    const transitions = { fast: s.compiled.director?.transitions?.fast ?? [4, 15], slow: s.compiled.director?.transitions?.slow ?? [25, 60] }
    const kindOf = (sec) => (Math.abs(sec - (transitions.slow[0] + transitions.slow[1]) / 2) < Math.abs(sec - (transitions.fast[0] + transitions.fast[1]) / 2) ? 'slow' : 'fast')
    const noFades = Boolean(l.trigger || l.wholeFiles)
    // A stinger has no entry of its own to hear: it lands on the cut (the cut clip), then plays out.
    const kinds = l.trigger === 'cut' ? [] : noFades ? ['whole'] : l.transition === 'slow' || l.transition === 'fast' ? [l.transition] : ['fast', 'slow']
    const want = new Map() // "enter:kind" / "leave:kind" / "cut" → clip
    const stoppers = Object.keys(s.compiled.layers).filter((n) => s.compiled.layers[n]?.onCut === 'stop')
    const wantCut = l.onCut === 'stop' || l.trigger === 'cut'
    const done = () => kinds.every((k) => want.has(`enter:${k}`) && want.has(`leave:${k}`)) && (!wantCut || want.has('cut')) && (l.trigger !== 'cut' || want.has('leave:whole'))
    const r1 = (x) => Math.round(x * 10) / 10
    // Over COME_MAX: an entry keeps its start, a leaving its end.
    const clipOf = (id, label, detail, from, to, { extra = [], group = '', keepEnd = false } = {}) => {
      const f = Math.round((keepEnd ? Math.max(from, to - COME_MAX) : from) * 100) / 100
      const t = Math.round((keepEnd ? to : Math.min(to, from + COME_MAX)) * 100) / 100
      return { id, label, what: what(extra, group), detail, seconds: r2(t - f), from: f, to: t, extra: mixOf(extra).filter((n) => !bed.includes(n)) }
    }
    const HOUR = 3600
    for (let t0 = T; t0 < T + COME_SEARCH && !done(); t0 += HOUR) {
      for (const a of director.activationsInRange(t0, t0 + HOUR)) {
        if (a.layer !== name || a.activationTime < t0) continue // each activation once, where it starts
        const { fadeIn, fadeOut } = noFades ? { fadeIn: 0, fadeOut: 0 } : director.fadesOf(a)
        const build = l.buildIn > 0 ? l.buildIn : 0
        const inKind = noFades ? 'whole' : kindOf(fadeIn)
        const outKind = noFades ? 'whole' : kindOf(fadeOut)
        const when = (x) => `${r1((x - T) / 60)} min into the plan`
        if (l.trigger === 'cut') {
          // A stinger: the stopping layers fade out over CUT_LEAD and it lands on the cut.
          if (!want.has('cut')) want.set('cut', clipOf('come:cut', 'Landing on a cut', `the music stops and it plays · ${when(a.activationTime)}, cut level ${r2(a.cutLevel ?? 0)}`, a.activationTime - CUT_BEFORE, a.activationTime + CUT_AFTER + 4, { extra: stoppers, group: 'the music' }))
          if (!want.has('leave:whole')) want.set('leave:whole', clipOf('come:leave:whole', 'Playing out', 'after the cut: its sound runs out, the bed carries on', a.activationTime + 4, a.activationTime + 24, { extra: stoppers, group: 'the music' }))
          continue
        }
        if (!want.has(`enter:${inKind}`) && kinds.includes(inKind)) {
          const lead = Math.max(fadeIn, build)
          const long = lead + COME_BEFORE + COME_AFTER > COME_MAX ? ` (the first ${COME_MAX} s)` : ''
          const detail = noFades ? (l.wholeFiles ? 'whole files: no fade, its sounds start whole' : 'no fade') : `fade in ${r1(fadeIn)} s (${inKind})${build ? `, build-in ${r1(build)} s` : ''}${long}`
          want.set(`enter:${inKind}`, clipOf(`come:enter:${inKind}`, `Entering · ${inKind === 'whole' ? 'whole files' : inKind}`, `${detail} · ${when(a.activationTime)}`, a.activationTime - COME_BEFORE, a.activationTime + lead + COME_AFTER))
        }
        if (!want.has(`leave:${outKind}`) && kinds.includes(outKind)) {
          const detail = noFades ? 'no fade: its last sounds play out' : `fade out ${r1(fadeOut)} s (${outKind})`
          want.set(`leave:${outKind}`, clipOf(`come:leave:${outKind}`, `Leaving · ${outKind === 'whole' ? 'whole files' : outKind}`, `${detail} · ${when(a.retirement)}`, a.retirement - fadeOut - COME_AFTER, a.retirement + COME_BEFORE, { keepEnd: true }))
        }
        if (l.onCut === 'stop' && !want.has('cut')) {
          const cut = (director.rawCutsInRange?.(a.activationTime + fadeIn, a.retirement) ?? []).find((c) => director.presenceAt(name, c.time - CUT_LEAD - 1e-3) > 0.6)
          if (cut) {
            const stingers = Object.keys(s.compiled.layers).filter((n) => s.compiled.layers[n]?.trigger === 'cut')
            want.set('cut', clipOf('come:cut', 'Stopped by a cut', `onCut stop: out over ${CUT_LEAD} s before the cut${stingers.length ? ', with the stingers' : ''} · ${when(cut.time)}`, cut.time - CUT_BEFORE, cut.time + CUT_AFTER, { extra: stingers, group: 'stingers' }))
          }
        }
      }
    }
    const order = l.trigger === 'cut' ? ['cut', 'leave:whole'] : [...kinds.flatMap((k) => [`enter:${k}`, `leave:${k}`]), 'cut']
    for (const k of order) if (want.has(k)) clips.push(want.get(k))
    const missing = order.filter((k) => !want.has(k) && (k !== 'cut' || wantCut))
    let note = null
    if (!clips.length) note = `The director didn't bring it in within ${COME_SEARCH / 3600} h of its plan (is it picked at all: tags, pickWeight, energy?). Listen with the transport and tick it by hand.`
    else if (missing.length) note = `Not found within ${COME_SEARCH / 3600} h of the plan: ${missing.map((m) => m.replace(':', ' ')).join(', ')}.`
    return { clips, note }
  }

  /** The cache key and the recipe of a clip. */
  async function recipe(s, name, kind, id, references) {
    const facts = await factsOf(s, name)
    const [type, a, ...rest] = id.split(':')
    const fileKey = (m) => {
      const st = existsSync(m.abs) ? statSync(m.abs) : null
      return [m.abs, st?.size, st?.mtimeMs]
    }
    const findMaking = (set, file) => {
      const i = facts.sets[set]?.findIndex((f) => f.path === file) ?? -1
      if (i < 0) throw Object.assign(new Error(`no file ${file} in ${name}/${set}`), { status: 404 })
      return facts.making[set][i]
    }
    const master = facts.master
    if (type === 'ends' || type === 'join' || type === 'even') {
      const set = a
      const file = rest.join(':')
      const m = findMaking(set, file)
      const level = m.gain * m.vmax
      const base = [CLIP_VERSION, type, fileKey(m), m.trimStart, m.duration, m.fadeIn, m.fadeOut, m.crossfade, level, master]
      if (type === 'ends') {
        const A = playOf(m, 100 - m.duration, level)
        const B = playOf(m, 100 + BREATH, level, { cut: Math.min(m.duration, START_PART + EDGE) })
        return { key: sha(base), ext: 'wav', run: (out) => renderEvents(s, [A, B], 100 - Math.min(END_PART, m.duration), 100 + BREATH + B.duration, out) }
      }
      if (type === 'join') {
        const p = seamPlan(m.duration, { seconds: 4, crossfade: m.crossfade })
        // A plays to its end at 100; B starts the overlap before, cut at the window's end.
        const A = playOf(m, 100 - m.duration, level)
        const bStart = 100 - p.crossfade
        const left = 100 - p.endPart + p.length - bStart
        const B = playOf(m, bStart, level, left < m.duration ? { cut: left } : {})
        return { key: sha(base), ext: 'wav', run: (out) => renderEvents(s, [A, B], 100 - p.endPart, 100 - p.endPart + p.length, out) }
      }
      // even: 3 s from the end of its quiet head (the whole file if shorter).
      const f = facts.sets[set].find((x) => x.path === file)
      const len = Math.min(EVEN_SECONDS, m.duration)
      const skip = m.duration > len + (f.head ?? 0) ? Math.min(f.head ?? 0, m.duration - len) : 0
      const play = { ...m, trimStart: m.trimStart + skip, duration: m.duration - skip, fadeIn: skip > 0 ? 0 : m.fadeIn }
      const E = playOf(play, 100, level, len < play.duration ? { cut: len } : {})
      return { key: sha([...base, skip]), ext: 'wav', run: (out) => renderEvents(s, [E], 100, 100 + E.duration, out) }
    }
    if (type === 'epoch') {
      const epoch = s.compiled.config.constantEpoch ?? 300
      const at = T + Number(a) * epoch
      return { key: sha([CLIP_VERSION, 'epoch', s.key, name, at]), ext: 'wav', run: async (out) => {
        const { cfg, sc } = await deps.mixScape(s, name)
        await renderScape(s, sc, at - 3, at + 3, out, cfg)
      } }
    }
    if (type === 'come') {
      const plan = await comingsOf(s, name)
      const c = plan.clips.find((x) => x.id === id)
      if (!c) throw Object.assign(new Error(`unknown clip ${id}`), { status: 404 })
      return {
        key: sha([CLIP_VERSION, 'come', s.key, name, c.from, c.to, c.extra, bedOf(s, name)]),
        ext: 'wav',
        run: async (out) => {
          const { cfg, sc } = await deps.fullScape(s)
          const keep = new Set([name, ...bedOf(s, name), ...c.extra])
          const only = { eventsInWindow: (...args) => sc.eventsInWindow(...args).filter((e) => keep.has(e.layer)) }
          await renderScape(s, only, c.from, c.to, out, cfg)
        },
      }
    }
    if (type === 'level' || type === 'ctx') {
      const g = Number(a)
      if (!ENERGIES.includes(g)) throw Object.assign(new Error('energy: 0, 1 or 2'), { status: 400 })
      const who = type === 'ctx' ? 'with' : rest[0] ?? 'with'
      if (!['with', 'without', 'up', 'down'].includes(who)) throw Object.assign(new Error(`unknown clip ${id}`), { status: 400 })
      const ctx = await contextOf(s, name, references)
      if (who === 'without' && !ctx.length) throw Object.assign(new Error('no mix to play'), { status: 404 })
      const opts = {
        withLayer: who !== 'without',
        gainDb: who === 'up' ? NUDGE_DB : who === 'down' ? -NUDGE_DB : 0,
        rhythm: type === 'ctx',
        seconds: type === 'ctx' ? ENERGY_SECONDS : LEVEL_SECONDS,
      }
      return {
        key: sha([CLIP_VERSION, type, s.key, name, ctx, g, opts]),
        ext: 'wav',
        measure: true,
        run: (out) => mixClip(s, name, ctx, g, opts, out),
      }
    }
    throw Object.assign(new Error(`unknown clip ${id}`), { status: 400 })
  }

  /** A clip's audio file (rendered once, then cached): { file, type, seconds, lufs? }. */
  async function clip(s, name, kind, id, references = {}) {
    const r = await recipe(s, name, kind, id, references)
    const dir = path.join(outDir, 'audits')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${r.key}.${r.ext}`)
    const info = path.join(dir, `${r.key}.json`)
    if (!existsSync(file)) {
      if (!inFlight.has(r.key)) {
        const p = (async () => {
          const tmp = `${file}.part.${r.ext}`
          await r.run(tmp)
          let meta = {}
          if (r.measure) {
            const m = await measureAudio(tmp).catch(() => null)
            meta = { lufs: m && Number.isFinite(m.loudness) ? Math.round(m.loudness * 10) / 10 : null }
          }
          writeFileSync(info, JSON.stringify(meta))
          renameSync(tmp, file)
        })()
        inFlight.set(r.key, p)
        p.finally(() => inFlight.delete(r.key)).catch(() => {})
      }
      await inFlight.get(r.key)
    }
    const meta = existsSync(info) ? JSON.parse(readFileSync(info, 'utf8')) : {}
    return { file, type: r.ext === 'flac' ? 'audio/flac' : 'audio/wav', ...meta }
  }

  return { factsOf, checks, allCounts, reel, clip }
}
