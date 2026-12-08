// Set actions on a layer's friendly JSON (STUDIO-SPEC.md section 5; stage 1
// sketch 2): rename, delete, merge, split, move files, reorder, add a pair.
// Pure functions: each returns a new layer. A set is an ordered list of
// library paths (LIBRARY-SPEC.md), so every change is exact.
import type { Point } from './points'

/** One file's own settings in a set (`fileSettings` in layer.schema.json). */
export interface FileSettings { volume?: number; weight?: number; trimStart?: number; trimEnd?: number; fadeIn?: number; fadeOut?: number }
export interface SetDef { files?: string[]; spacing?: number; volume?: number; fileSettings?: Record<string, FileSettings>; [k: string]: unknown }
export interface SetsLayer { sets?: Record<string, SetDef>; intensity?: Point[]; phases?: string[]; [k: string]: unknown }

const clone = <T>(x: T): T => structuredClone(x)
const uniq = (xs: string[]) => [...new Set(xs)]

/** The files a set plays, in order. */
export const membersOf = (def: SetDef | undefined): string[] => [...(def?.files ?? [])]

/** Add files to the end of a set (files already in it stay where they are). */
export function addFiles(layer: SetsLayer, set: string, files: string[]): SetsLayer {
  const l = clone(layer)
  const d = l.sets![set]
  d.files = uniq([...(d.files ?? []), ...files])
  return l
}

/** Remove files from a set (their own settings go with them). */
export function removeFiles(layer: SetsLayer, set: string, files: string[]): SetsLayer {
  const l = clone(layer)
  const d = l.sets![set]
  d.files = (d.files ?? []).filter((f) => !files.includes(f))
  dropSettings(d, files)
  return l
}

/** Drop files' own settings from a set (in place); the map goes when empty. */
export function dropSettings(d: SetDef, files: string[]) {
  if (!d.fileSettings) return
  for (const f of files) delete d.fileSettings[f]
  if (!Object.keys(d.fileSettings).length) delete d.fileSettings
}

/** Rename files' own settings in a set (in place): { old: new }. */
export function rekeySettings(d: SetDef, map: Record<string, string>) {
  if (!d.fileSettings) return
  d.fileSettings = Object.fromEntries(Object.entries(d.fileSettings).map(([p, v]) => [map[p] ?? p, v]))
}

/** Copy files' own settings into a set (in place). */
function carrySettings(d: SetDef, from: Record<string, FileSettings> | undefined, files: string[]) {
  for (const f of files) if (from?.[f]) (d.fileSettings ??= {})[f] = clone(from[f])
}

/** Set (or clear, with undefined) one value of a file's own settings. */
export function setFileSetting(layer: SetsLayer, set: string, file: string, field: keyof FileSettings, v: number | undefined): SetsLayer {
  const l = clone(layer)
  const d = l.sets![set]
  const own = { ...(d.fileSettings?.[file] ?? {}) }
  if (v === undefined) delete own[field]
  else own[field] = v
  if (Object.keys(own).length) (d.fileSettings ??= {})[file] = own
  else dropSettings(d, [file])
  return l
}

/** Rebuild `sets` keeping order, with `fn` mapping each [name, def] (null drops it). */
function mapSets(l: SetsLayer, fn: (name: string, def: SetDef) => [string, SetDef][] | null): Record<string, SetDef> {
  const out: Record<string, SetDef> = {}
  for (const [n, d] of Object.entries(l.sets ?? {})) for (const [k, v] of fn(n, d) ?? []) out[k] = v
  return out
}

export function renameSet(layer: SetsLayer, from: string, to: string): SetsLayer {
  if (from === to || !layer.sets?.[from] || layer.sets[to]) return layer
  const l = clone(layer)
  l.sets = mapSets(l, (n, d) => [[n === from ? to : n, d]])
  for (const p of l.intensity ?? []) {
    if (p.on) p.on = p.on.map((s) => (s === from ? to : s))
    if (p.sets?.[from]) {
      p.sets[to] = p.sets[from]
      delete p.sets[from]
    }
  }
  return l
}

export function deleteSet(layer: SetsLayer, name: string): SetsLayer {
  const l = clone(layer)
  l.sets = mapSets(l, (n, d) => (n === name ? null : [[n, d]]))
  for (const p of l.intensity ?? []) {
    if (p.on) p.on = p.on.filter((s) => s !== name)
    if (p.sets?.[name]) {
      delete p.sets[name]
      if (!Object.keys(p.sets).length) delete p.sets
    }
  }
  return l
}

/** Move files from one set to another (they join the end of it). */
export function moveFiles(layer: SetsLayer, from: string, to: string, files: string[]): SetsLayer {
  const l = addFiles(removeFiles(layer, from, files), to, files)
  carrySettings(l.sets![to], layer.sets?.[from]?.fileSettings, files)
  return l
}

/** Split named files out of a set into a new set, right after it, with the same on-ranges. */
export function splitSet(layer: SetsLayer, from: string, files: string[], newName: string): SetsLayer {
  if (layer.sets?.[newName]) return layer
  const l = clone(layer)
  l.sets = mapSets(l, (n, d) => (n === from ? [[n, d], [newName, { files: [] }]] : [[n, d]]))
  for (const p of l.intensity ?? []) if (p.on?.includes(from)) p.on = Object.keys(l.sets).filter((s) => p.on!.includes(s) || s === newName)
  return moveFiles(l, from, newName, files)
}

/** Merge one set into another: its files join the end; it is deleted. */
export function mergeSet(layer: SetsLayer, from: string, into: string): SetsLayer {
  const l = clone(layer)
  const a = l.sets![from], b = l.sets![into]
  b.files = uniq([...(b.files ?? []), ...(a.files ?? [])])
  carrySettings(b, a.fileSettings, a.files ?? [])
  return deleteSet(l, from)
}

/** Switch a set off (kept in the layer, never played) or back on. */
export function setDisabled(layer: SetsLayer, name: string, disabled: boolean): SetsLayer {
  const l = clone(layer)
  const d = l.sets?.[name]
  if (!d) return layer
  if (disabled) d.disabled = true
  else delete d.disabled
  return l
}

/** Move a set to a new position in the list (play order for in turn and pairs). */
export function reorderSet(layer: SetsLayer, name: string, index: number): SetsLayer {
  const l = clone(layer)
  const entries = Object.entries(l.sets ?? {})
  const i = entries.findIndex(([n]) => n === name)
  if (i < 0) return layer
  const [moved] = entries.splice(i, 1)
  entries.splice(Math.max(0, Math.min(entries.length, index)), 0, moved)
  l.sets = Object.fromEntries(entries)
  for (const p of l.intensity ?? []) if (p.on) p.on = entries.map(([n]) => n).filter((n) => p.on!.includes(n))
  return l
}

/**
 * Add a breath-style pair: `<name>_in` (the given files) and `<name>_out` (the
 * given files, or a copy of another set's definition), on from `onFrom` up to
 * (not including) `onTo`. `onAt(at)` says which sets are on at an intensity now.
 */
export function addPair(
  layer: SetsLayer,
  name: string,
  inFiles: string[],
  out: { files: string[] } | { reuse: string },
  onFrom: number,
  onTo: number,
  onAt: (at: number) => string[],
): SetsLayer {
  const l = clone(layer)
  const inName = `${name}_in`, outName = `${name}_out`
  if (l.sets?.[inName] || l.sets?.[outName]) return layer
  const outDef: SetDef = 'reuse' in out ? clone(l.sets![out.reuse]) : { files: out.files }
  l.sets = { ...l.sets, [inName]: { files: inFiles }, [outName]: outDef }
  const order = Object.keys(l.sets)
  const pts: Point[] = clone(l.intensity ?? [])
  const at = (a: number) => {
    let p = pts.find((q) => Math.abs(q.at - a) < 1e-9)
    if (!p) {
      p = { at: a }
      pts.push(p)
    }
    return p
  }
  // On at onFrom: what is on there now, plus the pair.
  const start = at(onFrom)
  start.on = order.filter((s) => (start.on ?? onAt(onFrom)).includes(s) || s === inName || s === outName)
  // Off from onTo (if inside 0-2): what is on there now, without the pair.
  if (onTo <= 2) {
    const end = at(onTo)
    end.on = order.filter((s) => (end.on ?? onAt(onTo)).includes(s) && s !== inName && s !== outName)
  }
  // Points between keep their own lists; the pair joins those inside its range.
  for (const p of pts) if (p.on && p.at > onFrom && p.at < onTo) p.on = order.filter((s) => p.on!.includes(s) || s === inName || s === outName)
  l.intensity = pts.sort((a, b) => a.at - b.at)
  return l
}

/** Move files from a set of one layer to a set of another (two files change). */
export function moveToLayer(from: SetsLayer, fromSet: string, to: SetsLayer, toSet: string, files: string[]): [SetsLayer, SetsLayer] {
  if (!from.sets?.[fromSet] || !to.sets?.[toSet]) throw new Error('no such set')
  const into = addFiles(to, toSet, files)
  carrySettings(into.sets![toSet], from.sets?.[fromSet]?.fileSettings, files)
  return [removeFiles(from, fromSet, files), into]
}
