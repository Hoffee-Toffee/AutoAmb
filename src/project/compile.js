/**
 * Project JSON (the friendly, editable format; see STUDIO-SPEC.md and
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
 *   0 stays 0), jitter (variance), pitch (pitchSpeedRange), position
 *   (directionality); per-set values (also pitch, position, spacingFrom,
 *   crossfade) nested under sets.<name>; intensity as a list of points { at, ... } with
 *   per-set values under sets.<name> and `on` listing the sets that play.
 */

// 'parallel' is the old name for together (R2): each set on its own clock.
const PLAY = { together: undefined, 'in-turn': 'sets', 'files-in-turn': 'files', parallel: undefined, stems: 'stems' }
const PLAY_BACK = { sets: 'in-turn', files: 'files-in-turn', parallel: 'together', stems: 'stems' }

/** seconds ⇄ rate: 0 means gapless / none on both sides. */
const toRate = (seconds) => (seconds > 0 ? 1 / seconds : 0)
const tidy = (x) => (Number.isFinite(x) ? Number(x.toPrecision(12)) : x)
const toSeconds = (rate) => (rate > 0 ? tidy(1 / rate) : 0)

// Where each sound sits (R11): centre, one spot per appearance, a new spot per sound.
// Position: a mode, or a number for a fixed pan (-1 left to 1 right).
const POSITION = { centre: 'none', 'per-appearance': 'shared', 'per-sound': 'unique', 'near-centre': 'near', alternate: 'alternate' }
const POSITION_BACK = { none: 'centre', shared: 'per-appearance', unique: 'per-sound', near: 'near-centre', alternate: 'alternate' }
// Distance: a number or [near, far]; the engine always has a range, so numbers and ranges blend.
const toDistance = (d) => (typeof d === 'number' ? [d, d] : [...d])
const fromDistance = (d) => (d[0] === d[1] ? d[0] : [...d])
const DISTANCE_FIELD = ['distance', 'distance', toDistance, fromDistance]
const toPosition = (p) => (typeof p === 'number' ? p : POSITION[p])
const fromPosition = (d) => (typeof d === 'number' ? d : POSITION_BACK[d])

/** hold (R3): 'file' | 'set' | ['set', 'file'] ⇄ the engine's holdFile / holdSet. */
function holdToEngine(hold, layer) {
  const h = [hold].flat()
  if (h.includes('file')) layer.holdFile = true
  if (h.includes('set')) layer.holdSet = true
}
function holdBack(layer) {
  const h = [layer.holdSet && 'set', layer.holdFile && 'file'].filter(Boolean)
  return h.length === 2 ? h : h[0]
}

/**
 * intensityRange (R7): [at global 0, at global 2] ⇄ the engine's follow /
 * restIntensity (layer = rest + follow × (global − rest)).
 */
function rangeToEngine([lo, hi], layer) {
  const follow = (hi - lo) / 2
  layer.follow = follow
  layer.restIntensity = follow === 1 ? 0.5 : lo / (1 - follow)
}
function rangeBack(layer) {
  const f = layer.follow ?? 1
  const r = layer.restIntensity ?? 0.5
  return [r * (1 - f), r + f * (2 - r)].map((v) => Number(v.toPrecision(12)))
}

// Simple one-to-one fields: [friendly, engine, toEngine, toFriendly]
const same = (x) => x
const LAYER_FIELDS = [
  // status (draft | published) is read by compileProject, not the engine.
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
  ['epochCrossfade', 'epochCrossfade', same, same],
  ['fileOrder', 'fileOrder', same, same],
  ['position', 'directionality', toPosition, fromPosition],
  DISTANCE_FIELD,
  ['distanceVaries', 'distanceVaries', same, same],
  ['pitch', 'pitchSpeedRange', (p) => [...p], (p) => [...p]],
  ['transition', 'transition', same, same],
  ['buildIn', 'buildIn', same, same],
  ['wholeFiles', 'wholeFiles', same, same],
  ['startAt', 'startAt', same, same],
  ['onCut', 'onCut', same, same],
  ['trigger', 'trigger', same, same],
  ['pickWeight', 'pickWeight', same, same],
  ['pickRange', 'pickRange', (r) => [...r], (r) => [...r]],
  ['stay', 'stay', (r) => [...r], (r) => [...r]],
  ['lifetime', 'lifetime', same, same],
  ['arc', 'arc', same, same],
  ['arcRandom', 'arcRandom', same, same],
  ['playlist', 'playlist', same, same],
  ['enter', 'enter', same, same],
  ['leave', 'leave', same, same],
  ['fadeFollows', 'fadeFollows', same, same],
  ['quiet', 'quiet', (q) => ({ ...q }), (q) => ({ ...q })],
  ['duck', 'duck', (d) => structuredClone(d), (d) => structuredClone(d)],
  ['burst', 'burst', (b) => ({ count: [...b.count], gap: [...b.gap] }), (b) => ({ count: [...b.count], gap: [...b.gap] })],
]
const PITCH = ['pitch', 'pitchSpeedRange', (p) => [...p], (p) => [...p]]
const POSITION_FIELD = ['position', 'directionality', toPosition, fromPosition]
// Per-set values: [friendly, engine suffix, toEngine, toFriendly]. A set's
// value wins over the layer's; spacingFrom and crossfade per set only apply
// to sets that play together (each on its own clock).
const SET_FIELDS = [
  ['spacing', 'frequency', toRate, toSeconds],
  ['volume', 'volume', same, same],
  ['jitter', 'variance', same, same],
  ['fadeIn', 'fadeIn', same, same],
  ['fadeOut', 'fadeOut', same, same],
  PITCH,
  POSITION_FIELD,
  DISTANCE_FIELD,
  ['distanceVaries', 'distanceVaries', same, same],
  ['spacingFrom', 'bufferBetweenSounds', (s) => s === 'end', (b) => (b ? 'end' : 'start')],
  ['crossfade', 'crossfade', same, same],
  ['startAt', 'startAt', same, same],
  ['burst', 'burst', (b) => ({ count: [...b.count], gap: [...b.gap] }), (b) => ({ count: [...b.count], gap: [...b.gap] })],
]
// Intensity point values (whole layer): [friendly, engine]. Pitch ranges
// blend between points; position switches at a point.
const POINT_FIELDS = [
  ['volume', 'volume', same, same],
  ['spacing', 'frequency', toRate, toSeconds],
  ['jitter', 'variance', same, same],
  PITCH,
  POSITION_FIELD,
  DISTANCE_FIELD,
]
const POINT_SET_FIELDS = [
  ['volume', 'volume', same, same],
  ['spacing', 'frequency', toRate, toSeconds],
  ['jitter', 'variance', same, same],
  PITCH,
  POSITION_FIELD,
  DISTANCE_FIELD,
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
      // Tiers that follow the layer's arc (its stages) go in the arc's table; intensity keeps the rest.
      const byArc = json.tiersFollow === 'arc'
      const table = {}
      for (const { at, set, volume } of json.tiers) {
        table[at] = Object.fromEntries(names.map((n) => [`${n}_volume`, n === set ? volume : 0]))
      }
      return {
        volume: 1,
        intensity: byArc ? { 0: {} } : table,
        ...(byArc ? { arcLevels: table } : {}),
        frequency: 0,
        variance: 0,
        directionality: 'none',
        bufferBetweenSounds: true,
        crossfade: 3,
        holdFile: true,
        transition: 'slow',
      }
    },
  },
  // Music stems: four sets from one pattern ({n} = 1-4), played in sync,
  // building with intensity: `stemLevels` (E6), else the shared STEM_BUILD.
  stems: {
    params: ['stemFiles', 'stemLevels'],
    base: (json) => ({
      ...(json.stemFiles ? { sets: Object.fromEntries([0, 1, 2, 3].map((i) => [i, json.stemFiles.replace('{n}', String(i + 1))])) } : {}),
      intensity: json.stemLevels ? stemLevelPoints(json.stemLevels, stemNames(json)) : structuredClone(STEM_BUILD),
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

/** A stems layer's stem set names, in order ('0'-'3' from a stemFiles pattern). */
const stemNames = (json) => (json.stemFiles || !json.sets ? ['0', '1', '2', '3'] : Object.keys(json.sets))

/** `stemLevels` ([{ at, levels: [one per stem] }]) → engine points with `<set>_volume`. */
function stemLevelPoints(stemLevels, names) {
  return Object.fromEntries(
    stemLevels.map(({ at, levels }) => [at, Object.fromEntries(levels.map((v, i) => [`${names[i] ?? i}_volume`, v]))]),
  )
}

/** The shared stem build as friendly `stemLevels`, the default for a stems layer. */
export const DEFAULT_STEM_LEVELS = Object.entries(STEM_BUILD).map(([at, level]) => ({
  at: Number(at),
  levels: [0, 1, 2, 3].map((i) => level[`${i}_volume`]),
}))

/**
 * Write a preset layer out as a plain one (R1, "make custom"): the preset's
 * defaults become the layer's own fields (its own values win), and its
 * shorthands (bed `tiers`, `stemFiles` / `stemLevels`, heartbeat `bpm` and
 * `systole`) become sets and intensity points. compileLayer gives the same
 * engine config for both.
 */
export function expandPreset(json) {
  if (!json.preset) return structuredClone(json)
  const { preset, ...own } = structuredClone(json)
  if (preset === 'bed') {
    const { tiers, tiersFollow, ...rest } = own
    const names = Object.keys(rest.sets ?? {})
    const points = tiers.map(({ at, set, volume }) => ({
      at,
      sets: Object.fromEntries(names.map((n) => [n, { volume: n === set ? volume : 0 }])),
    }))
    const out = {
      volume: 1, spacing: 0, jitter: 0, position: 'centre', spacingFrom: 'end', play: 'together',
      crossfade: 3, hold: 'file', transition: 'slow', ...rest,
    }
    if (tiersFollow === 'arc') {
      out.stages = mergePoints(points, rest.stages)
      out.intensity = rest.intensity ?? [{ at: 0 }]
    } else out.intensity = mergePoints(points, rest.intensity)
    return out
  }
  if (preset === 'stems') {
    const { stemFiles, stemLevels = DEFAULT_STEM_LEVELS, ...rest } = own
    const sets = stemFiles
      ? Object.fromEntries([0, 1, 2, 3].map((i) => [String(i), { files: [stemFiles.replace('{n}', String(i + 1))] }]))
      : rest.sets
    const names = stemNames(own)
    const points = stemLevels.map(({ at, levels }) => ({ at, sets: Object.fromEntries(levels.map((v, i) => [names[i] ?? String(i), { volume: v }])) }))
    const out = { sets, jitter: 0, spacing: 0, spacingFrom: 'end', play: 'stems', crossfade: 0.05, hold: 'file', ...rest }
    out.intensity = mergePoints(points, rest.intensity)
    return out
  }
  if (preset === 'heartbeat') {
    const { systole = 0.4, ...rest } = own
    const out = { play: 'in-turn', ...rest }
    out.intensity = (rest.intensity ?? []).map(({ bpm, ...p }) => {
      if (bpm == null) return p
      const beat = 60 / bpm
      return { ...p, sets: { ...p.sets, diastolic: { ...p.sets?.diastolic, spacing: beat * systole }, systolic: { ...p.sets?.systolic, spacing: beat * (1 - systole) } } }
    })
    return out
  }
  throw new Error(`unknown preset '${preset}'`)
}

/** Friendly points merged by `at`: `own` values win, per value (sparse, E1). */
function mergePoints(base, own) {
  const byAt = new Map(base.map((p) => [p.at, structuredClone(p)]))
  for (const p of own ?? []) {
    const into = byAt.get(p.at) ?? { at: p.at }
    for (const [k, v] of Object.entries(p)) {
      if (k === 'sets') {
        into.sets ??= {}
        for (const [n, vals] of Object.entries(v)) into.sets[n] = { ...into.sets[n], ...vals }
      } else into[k] = v
    }
    byAt.set(p.at, into)
  }
  return [...byAt.values()].sort((a, b) => a.at - b.at)
}

// ── JSON → engine ────────────────────────────────────────────────────────

/** A layer's JSON without some sets: their point values, `on` entries and stem levels go too. */
function withoutSets(json, names) {
  const drop = new Set(names)
  const out = structuredClone(json)
  const order = stemNames(json)
  out.sets = Object.fromEntries(Object.entries(json.sets).filter(([n]) => !drop.has(n)).map(([n, s]) => [n, structuredClone(s)]))
  if (json.preset === 'stems' && Array.isArray(json.stemLevels)) {
    const keep = order.map((n, i) => (drop.has(n) ? -1 : i)).filter((i) => i >= 0)
    out.stemLevels = json.stemLevels.map((p) => ({ ...p, levels: keep.map((i) => p.levels[i] ?? 0) }))
  }
  for (const p of out.intensity ?? []) {
    if (p.on) p.on = p.on.filter((n) => !drop.has(n))
    if (p.sets) for (const n of drop) delete p.sets[n]
  }
  return out
}

export function compileLayer(json) {
  // Disabled sets (`disabled: true`) stay in the layer's JSON but play
  // nowhere: they are taken out here, with their keys and stem levels, and
  // kept aside (disabledSets) so decompiling gives them back.
  const off = Object.entries(json.sets ?? {}).filter(([, s]) => s?.disabled)
  if (off.length) {
    const compiled = compileLayer(withoutSets(json, off.map(([n]) => n)))
    compiled.disabledSets = Object.fromEntries(off.map(([n, s]) => [n, structuredClone(s)]))
    return compiled
  }
  const preset = json.preset ? PRESETS[json.preset] : null
  if (json.preset && !preset) throw new Error(`unknown preset '${json.preset}'`)
  const layer = preset ? preset.base(json) : {}

  for (const [f, e, to] of LAYER_FIELDS) if (json[f] !== undefined) layer[e] = to(json[f])
  if (json.hold !== undefined) holdToEngine(json.hold, layer)
  if (json.intensityRange !== undefined) rangeToEngine(json.intensityRange, layer)

  // Without a folder, sets list library paths (LIBRARY-SPEC.md): the engine
  // plays exactly those files, in that order.
  const fileList = json.folder === undefined
  if (fileList) {
    layer.category = ''
    layer.fileList = true
  }
  if (json.sets) {
    layer.sets = {}
    for (const [name, set] of Object.entries(json.sets)) {
      if (fileList) layer.sets[name] = [...(set.files ?? [])]
      else {
        const patterns = setPatterns(set)
        layer.sets[name] = patterns.length === 1 ? patterns[0] : patterns
      }
      for (const [f, e, to] of SET_FIELDS) if (set[f] !== undefined) layer[`${name}_${e}`] = to(set[f])
      // Set tags (TAGS-SPEC §3): every set's list, so the director knows them all.
      if (Object.values(json.sets).some((x) => x?.tags?.length)) (layer.setTags ??= {})[name] = [...(set.tags ?? [])]
      // One file's own settings (volume, weight, trims, fades), by path. Only
      // for listed files: with a folder, a set's files are patterns.
      const own = Object.entries(set.fileSettings ?? {}).filter(([, v]) => v && Object.keys(v).length)
      if (fileList && own.length) (layer.fileSettings ??= {})[name] = Object.fromEntries(own.map(([p, v]) => [p, { ...v }]))
    }
  }

  if (json.intensity) {
    const setNames = Object.keys(layer.sets ?? {})
    // A preset's own points (bed tiers, stem levels) merge with the layer's,
    // per value, instead of being replaced (R1).
    const merged = { ...(layer.intensity ?? {}) }
    for (const p of json.intensity) {
      const level = { ...(merged[p.at] ?? {}) }
      for (const [f, e, to] of POINT_FIELDS) if (p[f] !== undefined) level[e] = to(p[f])
      for (const [name, values] of Object.entries(p.sets ?? {})) {
        for (const [f, e, to] of POINT_SET_FIELDS) if (values[f] !== undefined) level[`${name}_${e}`] = to(values[f])
      }
      if (p.on) for (const n of setNames) level[`${n}_weight`] = p.on.includes(n) ? 1 : 0
      merged[p.at] = level
    }
    layer.intensity = merged
  }
  // Stages: set volumes by the layer's arc (its own climb over each stay), laid over its intensity.
  if (json.stages) {
    const merged = { ...(layer.arcLevels ?? {}) }
    for (const p of json.stages) {
      const level = { ...(merged[p.at] ?? {}) }
      for (const [name, values] of Object.entries(p.sets ?? {})) if (values.volume !== undefined) level[`${name}_volume`] = values.volume
      merged[p.at] = level
    }
    layer.arcLevels = merged
  }
  preset?.finish?.(json, layer)
  return layer
}

/**
 * The engine config for a project. `tags` is tags.json; `layers` maps name →
 * layer JSON; `audioDir` / `cacheDir` are resolved by the loader.
 */
export function compileProject({ project, tags = {}, layers, fileIds, fixes, fileSettings }, { audioDir = null, cacheDir = null } = {}) {
  const r = project.render
  const config = {
    audioDir,
    ...(fileIds && Object.keys(fileIds).length ? { fileIds } : {}),
    ...(fixes && Object.keys(fixes).length ? { fixes } : {}),
    ...(fileSettings && Object.keys(fileSettings).length ? { fileSettings } : {}),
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
  // Pair rules (tags.json `with`): one rule per pair of tags, both ways; set
  // on either tag (if both set it, the first tag in the file wins).
  const tagPairs = []
  const seenPairs = new Set()
  for (const [tag, t] of Object.entries(tags)) {
    for (const [other, r] of Object.entries(t.with ?? {})) {
      const key = [tag, other].sort().join('|')
      if (seenPairs.has(key)) continue
      seenPairs.add(key)
      tagPairs.push({ a: tag, b: other, together: r.together, overlap: r.overlap ?? 1 })
    }
  }
  if (tagPairs.length) director.tagPairs = tagPairs
  // Tags that rise or fall with intensity (tags.json `intensity`).
  const tagIntensity = Object.fromEntries(Object.entries(tags).filter(([, t]) => t.intensity).map(([tag, t]) => [tag, { follows: t.intensity, strength: t.strength ?? 1 }]))
  if (Object.keys(tagIntensity).length) director.tagIntensity = tagIntensity
  director.tagLimits = tagLimits
  director.tagExclusions = tagExclusions
  const out = { config, director, layers: {} }
  if (project.stream) out.stream = structuredClone(project.stream)
  // Unpublished layers (status other than 'published'; the default) are compiled
  // apart: nothing that plays the soundscape sees them (packs, streams,
  // renders, the mix), but the Studio can still edit and solo them.
  out.unpublished = {}
  for (const [name, json] of Object.entries(layers)) {
    try {
      const compiled = compileLayer(json)
      if (json.status === 'published') out.layers[name] = compiled
      else out.unpublished[name] = compiled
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
  const known = new Set(['sets', 'intensity', 'arcLevels', 'holdFile', 'holdSet', 'follow', 'restIntensity', 'fileList', 'fileSettings', 'disabledSets', 'setTags'])
  for (const [f, e, , back] of LAYER_FIELDS) {
    known.add(e)
    if (layer[e] !== undefined) json[f] = back(layer[e])
  }
  if (layer.fileList) delete json.folder
  if (layer.holdFile || layer.holdSet) json.hold = holdBack(layer)
  if (layer.follow !== undefined || layer.restIntensity !== undefined) json.intensityRange = rangeBack(layer)
  const sets = setsOf(layer.sets ?? {})
  json.sets = {}
  for (const [name, files] of Object.entries(sets)) {
    const set = { files }
    for (const [f, e, , back] of SET_FIELDS) {
      const key = `${name}_${e}`
      known.add(key)
      if (layer[key] !== undefined) set[f] = back(layer[key])
    }
    if (layer.fileSettings?.[name]) set.fileSettings = structuredClone(layer.fileSettings[name])
    if (layer.setTags?.[name]?.length) set.tags = [...layer.setTags[name]]
    json.sets[name] = set
  }
  for (const [name, set] of Object.entries(layer.disabledSets ?? {})) json.sets[name] = structuredClone(set)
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
  if (layer.arcLevels) {
    json.stages = Object.keys(layer.arcLevels)
      .map(Number)
      .sort((a, b) => a - b)
      .map((at) => {
        const level = layer.arcLevels[at]
        const sets = {}
        for (const n of Object.keys(json.sets)) if (level[`${n}_volume`] !== undefined) sets[n] = { volume: level[`${n}_volume`] }
        const left = Object.keys(level).filter((k) => !k.endsWith('_volume') || !(k.slice(0, -7) in json.sets))
        if (left.length) throw new Error(`stage ${at}: can't express ${left.join(', ')}`)
        return { at, sets }
      })
  }
  return json
}
