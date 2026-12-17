// The Studio's own checks on a layer (STUDIO-SPEC.md section 13), on top of
// the server's schema and cross-checks: things that load fine but probably
// aren't what was meant. Each says which set or field it is about, so it can
// be shown there as well as in the Changes drawer.
//
// error: won't save (from the server). warning: likely a mistake (saves).
// note: worth knowing (e.g. a setting this layer ignores).
import { compileLayer, expandPreset } from '@engine/project/compile.js'
import { valueAt, weightAt } from '@engine/utils/intensity.js'
import { membersOf, type SetDef } from './sets'
import type { FileInfo } from './library'
import type { LayerJson } from './kinds'

export type Level = 'error' | 'warning' | 'note'
export interface Check { file: string; level: Level; message: string; field?: string; set?: string }

const GRID = Array.from({ length: 201 }, (_, i) => i / 100)
const fmt = (x: number) => String(Math.round(x * 100) / 100)

/** Ranges of the grid where `on(i)` holds, as [from, to] pairs. */
function ranges(on: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = []
  let start: number | null = null
  for (const i of GRID) {
    if (on(i) && start === null) start = i
    if (!on(i) && start !== null) {
      out.push([start, i])
      start = null
    }
  }
  if (start !== null) out.push([start, 2])
  return out
}

// Fields that only matter for layers the director picks in and out.
const DIRECTOR_ONLY = ['pickWeight', 'buildIn', 'transition', 'onCut', 'wholeFiles', 'intensityRange'] as const

/**
 * Checks for one layer. `files` (what the server knows about each listed
 * file) enables the moved / missing checks; leave it out while it loads.
 */
export function layerChecks(name: string, json: LayerJson, files?: Record<string, FileInfo>): Check[] {
  const file = `layers/${name}.json`
  const out: Check[] = []
  let c: Record<string, unknown>
  try {
    c = compileLayer(json) as Record<string, unknown>
  } catch (err) {
    return [{ file, level: 'error', message: `doesn't compile: ${err instanceof Error ? err.message : String(err)}` }]
  }
  const sets = Object.keys((c.sets as object) ?? {})
  const own = json as Record<string, unknown>

  // Sets with no files; files moved in the library (still found) or missing.
  for (const [s, def] of Object.entries((json.sets ?? {}) as Record<string, SetDef>)) {
    const list = membersOf(def)
    if (!list.length) {
      out.push({ file, level: 'warning', set: s, message: `set ${s} has no files` })
      continue
    }
    if (!files) continue
    const moved = list.filter((p) => files[p]?.movedTo)
    const missing = list.filter((p) => files[p] && !files[p].exists && !files[p].movedTo)
    if (moved.length) out.push({ file, level: 'warning', set: s, message: `set ${s}: ${moved.length} file${moved.length > 1 ? 's' : ''} moved or renamed in the library (still played from the new place; update the paths in the set)` })
    if (missing.length) out.push({ file, level: 'warning', set: s, message: `set ${s}: ${missing.length} file${missing.length > 1 ? 's' : ''} not found in the library (${missing.slice(0, 2).join(', ')}${missing.length > 2 ? ', …' : ''})` })
  }

  // When each set is on; sets never on; stretches where nothing is on.
  const onAt = (s: string, i: number) => (weightAt(c, s, i) as number) > 0
  for (const s of sets) {
    if (!GRID.some((i) => onAt(s, i))) out.push({ file, level: 'warning', set: s, message: `set ${s} is never on (no point turns it on)` })
  }
  const quiet = ranges((i) => !sets.some((s) => onAt(s, i)))
  for (const [a, b] of quiet) {
    out.push({ file, level: 'note', message: b >= 2 && a <= 0 ? 'nothing is on at any intensity' : `nothing plays from ${fmt(a)} to ${fmt(b)}${c.trigger ? ' (no sound for those cut sizes)' : ''}` })
  }

  // In start mode, a set with no spacing never plays (each sound waits for a spacing that never comes).
  const startMode = !c.bufferBetweenSounds && !c.trigger && json.play !== 'stems' && !json.preset
  if (startMode) {
    for (const s of sets) {
      const on = GRID.filter((i) => onAt(s, i))
      if (on.length && on.every((i) => !(Number(valueAt(c, s, 'frequency', i)) > 0))) {
        out.push({ file, level: 'warning', set: s, message: `set ${s} has no spacing where it is on, so it never plays (spacing is measured from each sound's start)` })
      }
    }
  }

  // A preset's own settings overridden by the layer's fields.
  if (json.preset) {
    const minimal = { preset: json.preset, sets: json.sets, systole: own.systole } as Record<string, unknown>
    let byPreset: string[] = []
    try {
      const expanded = expandPreset(minimal) as Record<string, unknown>
      byPreset = Object.keys(expanded).filter((k) => !(k in minimal) && k !== 'intensity')
    } catch {
      /* an unknown preset is the schema's to report */
    }
    for (const k of byPreset) if (k in own) out.push({ file, level: 'note', field: k, message: `${k} overrides the ${String(json.preset)} preset's own` })
  }

  // pickWeight with a fraction: how it is used.
  const w = own.pickWeight
  if (typeof w === 'number' && w % 1 !== 0 && !c.isConstant) {
    const whole = Math.floor(w)
    const pct = Math.round((w - whole) * 100)
    out.push({ file, level: 'note', field: 'pickWeight', message: `pickWeight ${w}: ${whole ? `${whole} place${whole > 1 ? 's' : ''} in each running order, plus one more` : 'one place'} in ${pct} % of rounds` })
  }

  // Settings this layer ignores.
  if (c.isConstant) {
    for (const k of DIRECTOR_ONLY) if (k in own) out.push({ file, level: 'note', field: k, message: `${k} is ignored here: it only matters for layers the director picks (this one is always on)` })
  }
  if (c.trigger) {
    const spaced = ((json.intensity ?? []) as unknown[]).some((p) => (p as { spacing?: unknown }).spacing !== undefined || Object.values((p as { sets?: Record<string, { spacing?: unknown }> }).sets ?? {}).some((v) => v.spacing !== undefined))
    if (spaced || 'spacing' in own) out.push({ file, level: 'note', field: 'spacing', message: 'spacing is ignored here: a triggered layer plays one sound per trigger' })
  }
  // Per-set clock settings only apply to sets that play together, each on its
  // own clock; stems never change pitch.
  const together = c.cycleMode === undefined && !c.trigger
  for (const [s, def] of Object.entries((json.sets ?? {}) as Record<string, Record<string, unknown>>)) {
    if (!together) for (const k of ['spacingFrom', 'crossfade']) {
      if (k in def) out.push({ file, level: 'note', set: s, message: `set ${s}: its own ${k} is ignored here (only for sets that play together; ${c.trigger ? 'a triggered layer' : 'these sets share one clock'})` })
    }
    if (c.cycleMode === 'stems' && 'pitch' in def) out.push({ file, level: 'note', set: s, message: `set ${s}: pitch is ignored (stems never change pitch, so they stay aligned)` })
    // A file's own settings: left behind by a hand edit, or trims that would pull stems apart.
    const own = (def.fileSettings ?? {}) as Record<string, Record<string, number>>
    const listed = new Set((def.files ?? []) as string[])
    const stale = Object.keys(own).filter((p) => !listed.has(p))
    if (stale.length) out.push({ file, level: 'note', set: s, message: `set ${s}: settings for ${stale.length} file${stale.length > 1 ? 's' : ''} not in the set (${stale[0].split('/').pop()}${stale.length > 1 ? ', …' : ''}) do nothing` })
  }
  if (c.cycleMode === 'stems') out.push(...stemChecks(file, json, files))
  return out
}

/**
 * Stems: every stem of a piece starts together on each round (the scheduler), so a trim at the end keeps them in
 * line. A different trim at the start moves a stem against the others: right only when its recording is offset
 * by that much (some uploads are), so a note, not a warning. A stem up to 0.5% shorter is played that much slower
 * so it ends with the others (the engine's STEM_STRETCH, scheduler.js); stems of different lengths leave the shorter ones quiet before
 * the piece comes round again. Only for one file per set (one piece), with the lengths known.
 */
const STEM_STRETCH = 0.005 // as in src/scheduler/scheduler.js
function stemChecks(file: string, json: LayerJson, files?: Record<string, FileInfo>): Check[] {
  const sets = Object.entries((json.sets ?? {}) as Record<string, Record<string, unknown>>)
  const one = sets.filter(([, d]) => ((d.files ?? []) as string[]).length === 1)
  if (one.length < 2 || one.length !== sets.length) return []
  const stems = one.map(([s, d]) => {
    const path = (d.files as string[])[0]
    const own = ((d.fileSettings ?? {}) as Record<string, Record<string, number>>)[path] ?? {}
    const duration = files?.[path]?.duration ?? null
    const start = own.trimStart ?? 0
    return { s, start, length: duration === null ? null : duration - start - (own.trimEnd ?? 0) }
  })
  const out: Check[] = []
  const starts = stems.map((x) => x.start)
  if (Math.max(...starts) - Math.min(...starts) > 0.01) {
    const common = starts.sort((a, b) => starts.filter((x) => x === b).length - starts.filter((x) => x === a).length)[0]
    for (const x of stems) if (Math.abs(x.start - common) > 0.01) out.push({ file, level: 'note', set: x.s, message: `set ${x.s}: starts ${x.start.toFixed(2)} s into its file, the others ${common.toFixed(2)} s. Right only if its recording is offset by the difference` })
  }
  const known = stems.filter((x) => x.length !== null) as { s: string; length: number }[]
  if (known.length === stems.length) {
    const longest = Math.max(...known.map((x) => x.length))
    const xfade = typeof json.crossfade === 'number' ? json.crossfade : 0.05
    for (const x of known) {
      const short = longest - x.length
      if (short > Math.max(0.25, xfade) && short > longest * STEM_STRETCH) out.push({ file, level: 'warning', set: x.s, message: `set ${x.s}: ${short.toFixed(2)} s shorter than the longest stem, so it goes quiet before the piece repeats` })
    }
  }
  return out
}
