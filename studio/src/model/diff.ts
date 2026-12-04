// What changed in a file, for the Changes drawer: one line per changed value,
// by its path in the JSON. Arrays of plain values count as one value (a list
// of file names or a pitch range reads better whole).
export interface Change { path: string; before: unknown; after: unknown }

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const plainList = (x: unknown) => Array.isArray(x) && x.every((v) => !isObj(v) && !Array.isArray(v))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function diffJson(before: unknown, after: unknown, path = ''): Change[] {
  if (same(before, after)) return []
  if (isObj(before) && isObj(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    return keys.flatMap((k) => diffJson(before[k], after[k], path ? `${path}.${k}` : k))
  }
  if (Array.isArray(before) && Array.isArray(after) && !(plainList(before) && plainList(after))) {
    // Points are matched by their "at" when they have one, else by position.
    const byAt = before.every((p) => isObj(p) && 'at' in p) && after.every((p) => isObj(p) && 'at' in p)
    if (byAt) {
      const ats = [...new Set([...before, ...after].map((p) => (p as { at: number }).at))].sort((a, b) => a - b)
      const find = (list: unknown[], at: number) => list.find((p) => (p as { at: number }).at === at)
      return ats.flatMap((at) => diffJson(find(before, at), find(after, at), `${path}[at ${at}]`))
    }
    const n = Math.max(before.length, after.length)
    return Array.from({ length: n }, (_, i) => diffJson(before[i], after[i], `${path}[${i}]`)).flat()
  }
  return [{ path: path || '(file)', before, after }]
}

/** A value as a short string for a diff line. */
export function show(v: unknown): string {
  if (v === undefined) return '—'
  const s = JSON.stringify(v)
  return s.length > 80 ? `${s.slice(0, 77)}…` : s
}
