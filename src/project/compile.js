/**
 * Project JSON (the friendly, editable format; see STUDIO.md and
 * schema/*.json) ⇄ the engine's config shape (what the engine has always
 * read: `<set>_frequency`, rates as 1 / seconds, intensity keys as an object).
 *
 * compileLayer / compileProject:   JSON → engine
 * decompileLayer:                   engine → JSON (used to convert an old
 *                                   config.js, and by tests for round trips)
 *
 * Friendly format, in short:
 *   folder (category), always (isConstant), play (cycleMode),
 *   spacingFrom 'end' (bufferBetweenSounds), spacing in seconds (1 / frequency;
 *   0 stays 0), jitter (variance), pitch (pitchSpeedRange); per-set values
 *   nested under sets.<name>; intensity as a list of points { at, ... } with
 *   per-set values under sets.<name> and `on` listing the sets that play.
 */

const PLAY = { together: undefined, 'in-turn': 'sets', 'files-in-turn': 'files', parallel: 'parallel', stems: 'stems' }
const PLAY_BACK = { sets: 'in-turn', files: 'files-in-turn', parallel: 'parallel', stems: 'stems' }

/** seconds ⇄ rate: 0 means gapless / none on both sides. */
const toRate = (seconds) => (seconds > 0 ? 1 / seconds : 0)
const tidy = (x) => (Number.isFinite(x) ? Number(x.toPrecision(12)) : x)
const toSeconds = (rate) => (rate > 0 ? tidy(1 / rate) : 0)

// Simple one-to-one fields: [friendly, engine, toEngine, toFriendly]
const same = (x) => x
const LAYER_FIELDS = [
  ['folder', 'category', same, same],
  ['tags', 'tags', (t) => [...t], (t) => [...t]],
  ['always', 'isConstant', same, same],
  ['rhythm', 'rhythm', same, same],
  ['phases', 'phases', (p) => [...p], (p) => [...p]],
  ['volume', 'volume', same, same],
  ['normalize', 'normalize', same, same],
  ['play', 'cycleMode', (p) => PLAY[p], (c) => PLAY_BACK[c]],
  ['spacingFrom', 'bufferBetweenSounds', (s) => s === 'end', (b) => (b ? 'end' : 'start')],
  ['spacing', 'frequency', toRate, toSeconds],
  ['jitter', 'variance', same, same],
  ['crossfade', 'crossfade', same, same],
  ['fadeIn', 'fadeIn', same, same],
  ['fadeOut', 'fadeOut', same, same],
  ['holdFile', 'holdFile', same, same],
  ['epochCrossfade', 'epochCrossfade', same, same],
  ['fileOrder', 'fileOrder', same, same],
  ['directionality', 'directionality', same, same],
  ['pitch', 'pitchSpeedRange', (p) => [...p], (p) => [...p]],
  ['transition', 'transition', same, same],
  ['buildIn', 'buildIn', same, same],
  ['wholeFiles', 'wholeFiles', same, same],
  ['onCut', 'onCut', same, same],
  ['trigger', 'trigger', same, same],
  ['pickWeight', 'pickWeight', same, same],
  ['follow', 'follow', same, same],
  ['restIntensity', 'restIntensity', same, same],
  ['holdSet', 'holdSet', same, same],
  ['burst', 'burst', (b) => ({ count: [...b.count], gap: [...b.gap] }), (b) => ({ count: [...b.count], gap: [...b.gap] })],
]
// Per-set values: [friendly, engine suffix, toEngine, toFriendly]
const SET_FIELDS = [
  ['spacing', 'frequency', toRate, toSeconds],
  ['volume', 'volume', same, same],
  ['weight', 'weight', same, same],
  ['fadeIn', 'fadeIn', same, same],
  ['fadeOut', 'fadeOut', same, same],
  ['burst', 'burst', (b) => ({ count: [...b.count], gap: [...b.gap] }), (b) => ({ count: [...b.count], gap: [...b.gap] })],
]
// Intensity point values (whole layer): [friendly, engine]
const POINT_FIELDS = [
  ['volume', 'volume', same, same],
  ['spacing', 'frequency', toRate, toSeconds],
  ['jitter', 'variance', same, same],
  ['directionality', 'directionality', same, same],
  ['pitch', 'pitchSpeedRange', (p) => [...p], (p) => [...p]],
]
const POINT_SET_FIELDS = [
  ['volume', 'volume', same, same],
  ['spacing', 'frequency', toRate, toSeconds],
  ['weight', 'weight', same, same],
]

/** A file name as a pattern that matches exactly that name. */
export const exactPattern = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A set's file patterns for the engine: its `files` patterns plus the
 * `include`d file names (exact), each guarded so `exclude`d names never
 * match. The engine matches each as ^pattern$.
 */
export function setPatterns(set) {
  const patterns = [...(set.files ?? []), ...(set.include ?? []).map(exactPattern)]
  if (!set.exclude?.length) return patterns
  const guard = `(?!(?:${set.exclude.map(exactPattern).join('|')})$)`
  return patterns.map((p) => `${guard}(?:${p})`)
}

// ── presets ──────────────────────────────────────────────────────────────

/** Stems build: stems enter one by one and stay in (see the stems preset). */
export const STEM_BUILD = {
  0: { '0_volume': 0.5, '1_volume': 0, '2_volume': 0, '3_volume': 0 },
  0.6: { '0_volume': 0.55, '1_volume': 0.65, '2_volume': 0, '3_volume': 0 },
  1.2: { '0_volume': 0.6, '1_volume': 0.7, '2_volume': 0.85, '3_volume': 0 },
  1.8: { '0_volume': 0.65, '1_volume': 0.75, '2_volume': 0.85, '3_volume': 1 },
}

/**
 * Presets: (json) → engine fields the preset provides. The layer's own
 * fields are compiled and laid over these, then `finish` runs (if any) to
 * fill in what depends on both.
 */
export const PRESETS = {
  // Tiers that all loop at once, each peaking at its point and fading
  // linearly into its neighbours, so intensity crossfades distant → near.
  bed: {
    params: ['tiers'],
    base: (json) => {
      const names = Object.keys(json.sets ?? {})
      const intensity = {}
      for (const { at, set, volume } of json.tiers) {
        intensity[at] = Object.fromEntries(names.map((n) => [`${n}_volume`, n === set ? volume : 0]))
      }
      return {
        volume: 1,
        intensity,
        frequency: 0,
        variance: 0,
        directionality: 'none',
        bufferBetweenSounds: true,
        cycleMode: 'parallel',
        crossfade: 3,
        holdFile: true,
        transition: 'slow',
      }
    },
  },
  // Music stems: four sets from one pattern ({n} = 1-4), played in sync,
  // building with intensity (STEM_BUILD unless the layer has its own points).
  stems: {
    params: ['stemFiles'],
    base: (json) => ({
      sets: Object.fromEntries([0, 1, 2, 3].map((i) => [i, json.stemFiles.replace('{n}', String(i + 1))])),
      intensity: STEM_BUILD,
      variance: 0,
      frequency: 0,
      bufferBetweenSounds: true,
      cycleMode: 'stems',
      crossfade: 0.05,
      holdFile: true,
    }),
  },
  // Heartbeat: points give BPM; each beat splits `systole` : (1 - systole)
  // between the boom → ba and ba → next boom. In-turn sets: a set's
  // frequency is the gap before it, so the ba ('diastolic') follows the
  // systole and the boom ('systolic') the diastole.
  heartbeat: {
    params: ['systole'],
    base: () => ({ cycleMode: 'sets' }),
    finish: (json, layer) => {
      const systole = json.systole ?? 0.4
      json.intensity.forEach((p) => {
        if (p.bpm == null) return
        const beat = 60 / p.bpm
        Object.assign(layer.intensity[p.at], {
          diastolic_frequency: 1 / (beat * systole),
          systolic_frequency: 1 / (beat * (1 - systole)),
        })
      })
    },
  },
}

// ── JSON → engine ────────────────────────────────────────────────────────

export function compileLayer(json) {
  const preset = json.preset ? PRESETS[json.preset] : null
  if (json.preset && !preset) throw new Error(`unknown preset '${json.preset}'`)
  const layer = preset ? preset.base(json) : {}

  for (const [f, e, to] of LAYER_FIELDS) if (json[f] !== undefined) layer[e] = to(json[f])

  if (json.sets) {
    layer.sets = {}
    for (const [name, set] of Object.entries(json.sets)) {
      const patterns = setPatterns(set)
      layer.sets[name] = patterns.length === 1 ? patterns[0] : patterns
      for (const [f, e, to] of SET_FIELDS) if (set[f] !== undefined) layer[`${name}_${e}`] = to(set[f])
    }
  }

  if (json.intensity) {
    const setNames = Object.keys(layer.sets ?? {})
    layer.intensity = {}
    for (const p of json.intensity) {
      const level = {}
      for (const [f, e, to] of POINT_FIELDS) if (p[f] !== undefined) level[e] = to(p[f])
      for (const [name, values] of Object.entries(p.sets ?? {})) {
        for (const [f, e, to] of POINT_SET_FIELDS) if (values[f] !== undefined) level[`${name}_${e}`] = to(values[f])
      }
      if (p.on) for (const n of setNames) level[`${n}_weight`] = p.on.includes(n) ? 1 : 0
      layer.intensity[p.at] = level
    }
  }
  preset?.finish?.(json, layer)
  return layer
}

/**
 * The engine config for a project. `tags` is tags.json; `layers` maps name →
 * layer JSON; `audioDir` / `cacheDir` are resolved by the loader.
 */
export function compileProject({ project, tags = {}, layers }, { audioDir = null, cacheDir = null } = {}) {
  const r = project.render
  const config = {
    audioDir,
    ...(cacheDir ? { cacheDir } : {}),
    ...(r.outputFile !== undefined ? { outputFile: r.outputFile } : {}),
    ...(r.duration !== undefined ? { duration: r.duration } : {}),
    chunkDuration: r.chunkDuration,
    scheduleGranularity: r.scheduleGranularity,
    frequencyUnit: 1, // spacing is in seconds; the rate unit is fixed
    ...(r.fileOrder !== undefined ? { fileOrder: r.fileOrder } : {}),
    ...(r.normalize !== undefined ? { normalize: r.normalize } : {}),
    volume: r.masterVolume,
    ...(project.seed !== undefined ? { seed: project.seed } : {}),
    ...(r.constantEpoch !== undefined ? { constantEpoch: r.constantEpoch } : {}),
    ...(r.volumeAutomationStep !== undefined ? { volumeAutomationStep: r.volumeAutomationStep } : {}),
    ...(r.limiter !== undefined ? { limiter: r.limiter } : {}),
  }
  const director = { ...structuredClone(project.director ?? {}) }
  if (director.mode === 'activation') delete director.mode
  const tagLimits = {}
  const tagExclusions = []
  for (const [tag, t] of Object.entries(tags)) {
    if (t.limit !== undefined) tagLimits[tag] = t.limit
    for (const other of t.excludes ?? []) tagExclusions.push([tag, other])
  }
  director.tagLimits = tagLimits
  director.tagExclusions = tagExclusions
  const out = { config, director, layers: {} }
  if (project.stream) out.stream = structuredClone(project.stream)
  for (const [name, json] of Object.entries(layers)) {
    try {
      out.layers[name] = compileLayer(json)
    } catch (err) {
      throw new Error(`layer '${name}': ${err.message}`)
    }
  }
  return out
}

// ── engine → JSON ────────────────────────────────────────────────────────

const setsOf = (sets) => {
  if (typeof sets === 'string') return { main: [sets] }
  if (Array.isArray(sets)) return { main: [...sets] }
  return Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]))
}

/** Engine layer → friendly JSON (no preset). Throws on anything it can't express. */
export function decompileLayer(layer) {
  const json = {}
  const known = new Set(['sets', 'intensity'])
  for (const [f, e, , back] of LAYER_FIELDS) {
    known.add(e)
    if (layer[e] !== undefined) json[f] = back(layer[e])
  }
  const sets = setsOf(layer.sets ?? {})
  json.sets = {}
  for (const [name, files] of Object.entries(sets)) {
    const set = { files }
    for (const [f, e, , back] of SET_FIELDS) {
      const key = `${name}_${e}`
      known.add(key)
      if (layer[key] !== undefined) set[f] = back(layer[key])
    }
    json.sets[name] = set
  }
  const unknown = Object.keys(layer).filter((k) => !known.has(k))
  if (unknown.length) throw new Error(`can't express: ${unknown.join(', ')}`)

  if (layer.intensity) {
    json.intensity = Object.keys(layer.intensity)
      .map(Number)
      .sort((a, b) => a - b)
      .map((at) => {
        const level = layer.intensity[at]
        const p = { at }
        const used = new Set()
        for (const [f, e, , back] of POINT_FIELDS) {
          if (level[e] !== undefined) {
            p[f] = back(level[e])
            used.add(e)
          }
        }
        const names = Object.keys(sets)
        const weights = names.map((n) => level[`${n}_weight`])
        if (names.length && weights.every((w) => w === 0 || w === 1)) {
          p.on = names.filter((n, i) => weights[i] === 1)
          names.forEach((n) => used.add(`${n}_weight`))
        }
        for (const n of names) {
          for (const [f, e, , back] of POINT_SET_FIELDS) {
            const key = `${n}_${e}`
            if (used.has(key) || level[key] === undefined) continue
            ;((p.sets ??= {})[n] ??= {})[f] = back(level[key])
            used.add(key)
          }
        }
        const left = Object.keys(level).filter((k) => !used.has(k))
        if (left.length) throw new Error(`intensity ${at}: can't express ${left.join(', ')}`)
        return p
      })
  }
  return json
}
