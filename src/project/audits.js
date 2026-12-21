/**
 * Audits (AUDIT-SPEC.md): checks of one layer by ear, kept per layer and per
 * kind in <project>/audits.json. Each kind has a fingerprint: a hash of
 * exactly the inputs it depends on (layer fields, per-set and per-point
 * fields, per-file settings, the files' fingerprints, a few project settings
 * and the kind's engine version). A passed audit stays passed until its
 * fingerprint changes; then it reads "changed since passed" and says what
 * changed. Nothing else resets.
 *
 * Pure (no files, no Node APIs), so the Studio page computes the same
 * fingerprints from an unsaved draft as the server does from disk.
 *
 * Every field of the layer schema must be placed in FIELDS (with the kinds it
 * affects, or [] for none): tests/unit/audits.test.js fails otherwise, so a new
 * setting can't silently never reset an audit.
 */
import { hash32 } from '../utils/hash.js'

/**
 * The kinds, in the order they're shown. `version`: bump by hand when an
 * engine change alters what this audit hears (every layer's audit of that kind
 * then reads "engine changed").
 */
export const AUDIT_KINDS = [
  { id: 'level', label: 'Level', version: 1, listen: 'The mix without it, then with it, at each energy (and 3 dB quieter and louder). Does it sit right?' },
  { id: 'evenness', label: 'Set evenness', version: 1, listen: 'Every file at the level it plays at. Does one stick out or not belong?' },
  { id: 'ends', label: 'Ends', version: 1, listen: 'How each file ends, then how it starts. Listen for clicks, cut-off tails and hard starts.' },
  { id: 'joins', label: 'Joins', version: 1, listen: 'Where each looping file runs back into its start. Listen for dips, clicks, gaps and doubling.' },
  { id: 'energy', label: 'Across energy', version: 1, listen: '20 s in the mix at low, mid and high energy. Too busy, too sparse or mechanical?' },
  { id: 'comings', label: 'Coming and going', version: 1, listen: 'It coming in and going out as the stream does it, and on cuts. Fades too quick or slow, jumps?' },
]
export const KIND_IDS = AUDIT_KINDS.map((k) => k.id)
const ALL = KIND_IDS

/** States: not done, flagged (open flags), passed, changed since passed, waived. */
export const AUDIT_STATES = ['todo', 'flagged', 'passed', 'changed', 'waived']

/**
 * Which kinds each field affects. `layer`: top-level layer fields. `set`: a
 * set's fields. `point`: an energy point's fields. `pointSet`: a set's values
 * at a point. `file`: one file's own settings (a set's fileSettings[path]).
 * `project`: project.json paths (dotted).
 */
export const FIELDS = {
  layer: {
    status: [], notes: [], tags: [], pickWeight: [], pickRange: [], stay: [], // director and relational
    preset: ALL, // a preset's defaults reach every part
    always: ['joins', 'comings'],
    rhythm: ['energy', 'joins'],
    phases: ['energy'],
    volume: ['level'],
    normalize: ['level', 'evenness'],
    duck: ['level'],
    play: ['joins', 'energy'],
    spacingFrom: ['joins', 'energy'],
    spacing: ['joins', 'energy'],
    jitter: ['energy'],
    crossfade: ['joins'],
    fadeIn: ['ends'],
    fadeOut: ['ends'],
    hold: ['joins', 'energy'],
    burst: ['energy'],
    epochCrossfade: ['joins'],
    fileOrder: ['energy'],
    playlist: ['joins', 'energy'],
    enter: ['comings'],
    leave: ['comings'],
    fadeFollows: ['comings'],
    quiet: ['comings'],
    position: ['energy'],
    distance: ['level', 'energy'],
    distanceVaries: ['level', 'energy'],
    pitch: ['evenness', 'ends', 'energy'],
    transition: ['comings'],
    onCut: ['comings'],
    overMusic: ['level', 'comings'],
    trigger: ['comings'],
    wholeFiles: ['joins', 'comings'],
    startAt: ['ends', 'joins', 'comings'],
    buildIn: ['comings'],
    lifetime: [], // director: how long it stays
    stages: ['comings', 'energy'], // which sets play at each intensity
    switchAt: ['joins', 'energy'], // when a stems layer moves between stages
    switchTo: ['joins', 'energy'],
    intensityRange: ['level', 'energy'],
    sets: [], // placed per field below
    intensity: [], // placed per field below
    tiers: ['level', 'energy'],
    stemLevels: ['level', 'energy'],
    systole: ['energy'],
  },
  set: {
    notes: [], tags: [],
    files: ['level', 'evenness', 'ends', 'joins', 'energy'],
    disabled: ['level', 'evenness', 'ends', 'joins', 'energy'],
    volume: ['level', 'evenness'],
    spacing: ['joins', 'energy'],
    jitter: ['energy'],
    fadeIn: ['ends'],
    fadeOut: ['ends'],
    pitch: ['evenness', 'ends', 'energy'],
    position: ['energy'],
    distance: ['level', 'energy'],
    distanceVaries: ['level', 'energy'],
    spacingFrom: ['joins', 'energy'],
    crossfade: ['joins'],
    startAt: ['ends', 'joins'],
    burst: ['energy'],
    fileSettings: [], // placed per file below
  },
  point: {
    notes: [],
    at: ['level', 'energy'],
    volume: ['level', 'energy'],
    spacing: ['energy'],
    jitter: ['energy'],
    pitch: ['energy'],
    position: ['energy'],
    distance: ['level', 'energy'],
    on: ['level', 'energy'],
    bpm: ['energy'],
    sets: [], // placed per value below
  },
  pointSet: {
    volume: ['level', 'energy'],
    spacing: ['energy'],
    jitter: ['energy'],
    pitch: ['energy'],
    position: ['energy'],
    distance: ['level', 'energy'],
  },
  file: {
    volume: ['level', 'evenness'],
    weight: ['energy'],
    trimStart: ['evenness', 'ends', 'joins'],
    trimEnd: ['evenness', 'ends', 'joins'],
    fadeIn: ['ends', 'joins'],
    fadeOut: ['ends', 'joins'],
  },
  project: {
    'render.masterVolume': ['level'],
    'render.normalize': ['level', 'evenness'],
    'render.fileOrder': ['energy'],
    'director.transitions': ['comings'],
  },
}
/** Kinds whose fingerprint includes the fingerprints of the layer's files. */
const FILE_KINDS = new Set(['level', 'evenness', 'ends', 'joins', 'energy'])

const pick = (obj, table, kind) => {
  const out = {}
  for (const [k, v] of Object.entries(obj ?? {})) if (table[k]?.includes(kind) && v !== undefined) out[k] = v
  return out
}
const get = (obj, dotted) => dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
const nonEmpty = (o) => o && Object.keys(o).length > 0

/**
 * Whether a set's files run into themselves end to start (so a loop seam is
 * heard): a held file, a bed or stems, a crossfade, or no spacing.
 * `set` omitted: any set of the layer.
 */
export function loopsFiles(layer, set) {
  const l = layer ?? {}
  const own = (s) => s?.crossfade != null || s?.spacing === 0
  const sets = set === undefined ? Object.values(l.sets ?? {}) : [l.sets?.[set]]
  return Boolean(
    [l.hold].flat().includes('file') || l.preset === 'bed' || l.preset === 'stems' ||
      l.crossfade != null || l.spacing === 0 || sets.some(own),
  )
}

/** Whether a kind applies to a layer (Joins only where a file loops into itself). */
export function appliesTo(kind, layer) {
  if (kind === 'joins') return loopsFiles(layer)
  if (kind === 'comings') return !layer.always
  if (kind === 'energy') return !layer.trigger
  return true
}
export const kindsFor = (layer) => KIND_IDS.filter((k) => appliesTo(k, layer))

/**
 * The inputs one kind of audit depends on, for a layer (source JSON, as
 * edited), given the project, the files' fingerprints (files.json), their
 * fixes (fixes.json) and their own settings (fileSettings.json). A file's
 * fixes and own settings are only part of it when it has some, so files
 * without them keep the fingerprints they had.
 */
export function auditInputs(kind, layer, { project = {}, fileIds = {}, fixes = {}, fileSettings = {} } = {}) {
  const meta = AUDIT_KINDS.find((k) => k.id === kind)
  if (!meta) throw new Error(`unknown audit kind '${kind}'`)
  const sets = {}
  for (const [name, set] of Object.entries(layer?.sets ?? {})) {
    const own = pick(set, FIELDS.set, kind)
    const files = {}
    for (const [p, fs] of Object.entries(set?.fileSettings ?? {})) {
      const f = pick(fs, FIELDS.file, kind)
      if (nonEmpty(f)) files[p] = f
    }
    if (nonEmpty(files)) own.fileSettings = files
    if (nonEmpty(own)) sets[name] = own
  }
  const points = (Array.isArray(layer?.intensity) ? layer.intensity : []).map((p) => {
    const own = pick(p, FIELDS.point, kind)
    const ps = {}
    for (const [name, values] of Object.entries(p?.sets ?? {})) {
      const v = pick(values, FIELDS.pointSet, kind)
      if (nonEmpty(v)) ps[name] = v
    }
    if (nonEmpty(ps)) own.sets = ps
    return own
  })
  const proj = {}
  for (const [p, kinds] of Object.entries(FIELDS.project)) if (kinds.includes(kind) && get(project, p) !== undefined) proj[p] = get(project, p)
  const inputs = { engine: meta.version, layer: pick(layer, FIELDS.layer, kind) }
  if (nonEmpty(sets)) inputs.sets = sets
  if (points.some(nonEmpty)) inputs.points = points
  if (nonEmpty(proj)) inputs.project = proj
  if (FILE_KINDS.has(kind)) {
    const files = {}
    for (const set of Object.values(layer?.sets ?? {})) for (const f of set?.files ?? []) files[f] = fileIds[f] ?? null
    if (nonEmpty(files)) inputs.files = files
    const fixed = {}
    const own = {}
    for (const f of Object.keys(files)) {
      if (fixes[f]?.length) fixed[f] = fixes[f]
      const o = pick(fileSettings[f], FIELDS.file, kind)
      if (nonEmpty(o)) own[f] = o
    }
    if (nonEmpty(fixed)) inputs.fixes = fixed
    if (nonEmpty(own)) inputs.fileOwn = own
  }
  return inputs
}

/** JSON with sorted keys, so equal inputs always give equal text. */
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`
  return JSON.stringify(v ?? null)
}
/** A short fingerprint of some inputs (two 32-bit hashes, 16 hex digits). */
export function auditHash(inputs) {
  const s = stableJson(inputs)
  return hash32('audit', s).toString(16).padStart(8, '0') + hash32(s, 'audit').toString(16).padStart(8, '0')
}

/** What changed between two sets of inputs: [{ path, before, after }], paths like 'sets.soft.fadeOut'. */
export function diffInputs(before, after, prefix = '', out = []) {
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x)
  if (isObj(before) && isObj(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) diffInputs(before[k], after[k], prefix ? `${prefix}.${k}` : k, out)
  } else if (Array.isArray(before) && Array.isArray(after) && before.length === after.length && prefix.endsWith('points')) {
    before.forEach((b, i) => diffInputs(b, after[i], `${prefix}.${i}`, out))
  } else if (stableJson(before) !== stableJson(after)) {
    out.push({ path: prefix, before: before ?? null, after: after ?? null })
  }
  return out
}

/** A change in a line: "sets.soft.fadeOut 0.15 → 0.3", "engine 1 → 2", "files.x.ogg: file changed". */
export function describeChange({ path, before, after }) {
  const short = (v) => {
    if (v === null || v === undefined) return 'unset'
    const s = typeof v === 'string' ? v : JSON.stringify(v)
    return s.length > 40 ? `${s.slice(0, 37)}…` : s
  }
  if (path.startsWith('files.')) {
    const f = path.slice(6)
    return before == null ? `${f}: added` : after == null ? `${f}: removed` : `${f}: file changed on disk`
  }
  if (path === 'engine') return `engine changed (${before} → ${after})`
  return `${path} ${short(before)} → ${short(after)}`
}

/**
 * One audit's state now: the stored record against the layer as it is.
 * Returns { kind, state, changes, flags, at, note, reason }.
 */
export function auditStatus(kind, layer, ctx, stored) {
  const inputs = auditInputs(kind, layer, ctx)
  const hash = auditHash(inputs)
  const rec = stored ?? null
  const flags = rec?.flags ?? []
  const openFlags = flags.filter((f) => f.state === 'open')
  let state = 'todo'
  let changes = []
  if (rec?.state === 'passed' || rec?.state === 'waived') {
    if (rec.hash === hash) state = rec.state
    else {
      state = 'changed'
      changes = rec.inputs ? diffInputs(rec.inputs, inputs).map(describeChange) : ['(what changed was not kept)']
    }
  } else if (openFlags.length) state = 'flagged'
  return { kind, state, changes, flags, at: rec?.at ?? null, note: rec?.note ?? '', reason: rec?.reason ?? '', hash, inputs }
}

/** Every applicable audit of a layer: [{ kind, state, … }]. */
export function layerAudits(name, layer, ctx, audits = {}) {
  return kindsFor(layer).map((k) => auditStatus(k, layer, ctx, audits.layers?.[name]?.[k]))
}

/** Audits that aren't passed (or waived and unchanged), per layer: { layer: [{ kind, state, changes }] }. */
export function auditGaps(layers, ctx, audits = {}, names = Object.keys(layers)) {
  const out = {}
  for (const name of names) {
    if (!layers[name]) continue
    const open = layerAudits(name, layers[name], ctx, audits)
      .filter((a) => a.state !== 'passed' && a.state !== 'waived')
      .map(({ kind, state, changes }) => ({ kind, state, changes }))
    if (open.length) out[name] = open
  }
  return out
}

/**
 * Record a decision on an audit, returning the new audits object (the input
 * isn't changed). state 'passed' or 'waived' stores the fingerprint and inputs
 * (a pass needs no open flags); 'todo' clears it. Flags: { add: { note, set?,
 * file? } } or { resolve: index, as: 'fixed' | 'wont-fix', reason? }.
 */
export function recordAudit(audits, name, kind, layer, ctx, { state, note, reason, flag, at = new Date().toISOString() } = {}) {
  if (!KIND_IDS.includes(kind)) throw new Error(`unknown audit kind '${kind}'`)
  const next = structuredClone(audits ?? {})
  next.layers ??= {}
  next.layers[name] ??= {}
  const rec = { ...(next.layers[name][kind] ?? {}) }
  rec.flags = [...(rec.flags ?? [])]
  if (flag?.add) rec.flags.push({ note: String(flag.add.note ?? ''), set: flag.add.set ?? null, file: flag.add.file ?? null, state: 'open', at })
  if (flag && flag.resolve !== undefined) {
    const f = rec.flags[flag.resolve]
    if (!f) throw new Error(`no flag ${flag.resolve}`)
    if (flag.as === 'wont-fix' && !String(flag.reason ?? '').trim()) throw new Error("won't fix needs a reason")
    rec.flags[flag.resolve] = { ...f, state: flag.as === 'wont-fix' ? 'wont-fix' : 'fixed', reason: flag.reason ?? '', resolvedAt: at }
  }
  if (state === 'passed' || state === 'waived') {
    if (state === 'passed' && rec.flags.some((f) => f.state === 'open')) throw new Error('resolve the open flags first (fixed, or won\'t fix with a reason)')
    if (state === 'waived' && !String(reason ?? '').trim()) throw new Error('waiving needs a reason')
    const inputs = auditInputs(kind, layer, ctx)
    Object.assign(rec, { state, at, hash: auditHash(inputs), inputs, note: note ?? rec.note ?? '', reason: state === 'waived' ? String(reason) : '' })
  } else if (state === 'todo') {
    delete rec.state
    delete rec.hash
    delete rec.inputs
    delete rec.reason
    rec.at = at
  } else if (state !== undefined && state !== 'flagged') {
    throw new Error(`state: passed, waived or todo`)
  }
  if (flag?.add && rec.state === 'passed') {
    // A new flag on a passed audit reopens it.
    delete rec.state
    delete rec.hash
  }
  if (!rec.flags.length) delete rec.flags
  next.layers[name][kind] = rec
  return next
}
