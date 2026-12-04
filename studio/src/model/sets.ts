// Set actions on a layer's friendly JSON (STUDIO-SPEC.md section 5; stage 1
// sketch 2): rename, delete, merge, split, move files, reorder, add a pair.
// Pure functions: each returns a new layer. File moves are stored as the
// sets' `include` / `exclude` lists, so they are exact whatever the patterns.
import { setPatterns } from '@engine/project/compile.js'
import type { Point } from './points'

export interface SetDef { files?: string[]; include?: string[]; exclude?: string[]; spacing?: number; volume?: number; [k: string]: unknown }
export interface SetsLayer { sets?: Record<string, SetDef>; intensity?: Point[]; phases?: string[]; [k: string]: unknown }

const clone = <T>(x: T): T => structuredClone(x)
const uniq = (xs: string[]) => [...new Set(xs)]

/** The files of `names` (a folder listing) that a set picks, as the engine matches them. */
export function membersOf(def: SetDef, names: string[]): string[] {
  const res = (setPatterns(def) as string[]).map((p) => {
    try {
      return new RegExp(`^${p}$`)
    } catch {
      return null
    }
  })
  return names.filter((n) => res.some((r) => r?.test(n)))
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

/** Move named files from one set to another (exact: include / exclude lists). */
export function moveFiles(layer: SetsLayer, from: string, to: string, files: string[]): SetsLayer {
  const l = clone(layer)
  const a = l.sets![from], b = l.sets![to]
  a.include = (a.include ?? []).filter((f) => !files.includes(f))
  a.exclude = uniq([...(a.exclude ?? []), ...files])
  b.exclude = (b.exclude ?? []).filter((f) => !files.includes(f))
  b.include = uniq([...(b.include ?? []), ...files])
  for (const d of [a, b]) {
    if (!d.include?.length) delete d.include
    if (!d.exclude?.length) delete d.exclude
  }
  return l
}

/** Split named files out of a set into a new set, right after it, with the same on-ranges. */
export function splitSet(layer: SetsLayer, from: string, files: string[], newName: string): SetsLayer {
  if (layer.sets?.[newName]) return layer
  const l = clone(layer)
  l.sets = mapSets(l, (n, d) => (n === from ? [[n, d], [newName, { include: [] }]] : [[n, d]]))
  for (const p of l.intensity ?? []) if (p.on?.includes(from)) p.on = Object.keys(l.sets).filter((s) => p.on!.includes(s) || s === newName)
  return moveFiles(l, from, newName, files)
}

/** Merge one set into another: its patterns and added files join; it is deleted. */
export function mergeSet(layer: SetsLayer, from: string, into: string): SetsLayer {
  const l = clone(layer)
  const a = l.sets![from], b = l.sets![into]
  if (a.files?.length) b.files = uniq([...(b.files ?? []), ...a.files])
  if (a.include?.length) b.include = uniq([...(b.include ?? []), ...a.include])
  return deleteSet(l, from)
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
  const outDef: SetDef = 'reuse' in out ? clone(l.sets![out.reuse]) : { include: out.files }
  l.sets = { ...l.sets, [inName]: { include: inFiles }, [outName]: outDef }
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

/**
 * Move named files from a set of one layer to a set of another (two files
 * change). Both layers must use the same folder: sets name files in it.
 */
export function moveToLayer(from: SetsLayer, fromSet: string, to: SetsLayer, toSet: string, files: string[]): [SetsLayer, SetsLayer] {
  if (from.folder !== to.folder) throw new Error(`the layers use different folders (${String(from.folder)}, ${String(to.folder)})`)
  if (!from.sets?.[fromSet] || !to.sets?.[toSet]) throw new Error('no such set')
  const a = clone(from)
  const b = clone(to)
  const src = a.sets![fromSet]
  src.include = (src.include ?? []).filter((f) => !files.includes(f))
  src.exclude = uniq([...(src.exclude ?? []), ...files])
  const dst = b.sets![toSet]
  dst.exclude = (dst.exclude ?? []).filter((f) => !files.includes(f))
  dst.include = uniq([...(dst.include ?? []), ...files])
  for (const d of [src, dst]) {
    if (!d.include?.length) delete d.include
    if (!d.exclude?.length) delete d.exclude
  }
  return [a, b]
}
