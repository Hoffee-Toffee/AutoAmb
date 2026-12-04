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
 * Checks for one layer. `folderFiles` (the names in its folder) enables the
 * "matches no files" check; leave it out while the listing loads.
 */
export function layerChecks(name: string, json: LayerJson, folderFiles?: string[]): Check[] {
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

  // Sets that match no files (own sets only: preset sets are built from patterns elsewhere).
  if (folderFiles && json.preset !== 'stems') {
    for (const [s, def] of Object.entries((json.sets ?? {}) as Record<string, SetDef>)) {
      if (!membersOf(def, folderFiles).length) out.push({ file, level: 'warning', set: s, message: `set ${s} matches no files in ${String(json.folder)}` })
    }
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
    const minimal = { preset: json.preset, folder: json.folder, sets: json.sets, stemFiles: own.stemFiles, systole: own.systole } as Record<string, unknown>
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
  return out
}
