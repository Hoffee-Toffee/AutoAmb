// Editing intensity points as separate tracks (STUDIO-SPEC.md section 4). In
// the JSON a point holds several values; in the editor each value is its own
// track, so moving one value's key never moves the others: the value leaves
// its old point (which is removed when nothing is left) and joins or creates
// a point at the new intensity. Points stay sorted by `at`.
export interface Point {
  at: number
  volume?: number
  spacing?: number
  jitter?: number
  on?: string[]
  sets?: Record<string, { volume?: number; spacing?: number; jitter?: number; pitch?: number[]; position?: string | number; distance?: number | [number, number] }>
  bpm?: number
  [key: string]: unknown
}

/** A track: a top-level point value ('volume', 'spacing', ...) or a set's value. */
export type Track = { field: 'volume' | 'spacing' | 'jitter' | 'bpm' } | { set: string; field: 'volume' | 'spacing' }

const round = (x: number, step = 0.01) => Number((Math.round(x / step) * step).toFixed(6))
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

export function getValue(p: Point, t: Track): number | undefined {
  return 'set' in t ? p.sets?.[t.set]?.[t.field] : (p[t.field] as number | undefined)
}

function setOn(p: Point, t: Track, v: number | undefined) {
  if ('set' in t) {
    if (v === undefined) {
      if (p.sets?.[t.set]) {
        delete p.sets[t.set][t.field]
        if (!Object.keys(p.sets[t.set]).length) delete p.sets[t.set]
        if (!Object.keys(p.sets).length) delete p.sets
      }
    } else ((p.sets ??= {})[t.set] ??= {})[t.field] = v
  } else if (v === undefined) delete p[t.field]
  else p[t.field] = v
}

const isEmpty = (p: Point) => Object.keys(p).every((k) => k === 'at')
const sorted = (ps: Point[]) => ps.filter((p) => !isEmpty(p)).sort((a, b) => a.at - b.at)

/** Set (or clear, with undefined) a track's key at an intensity. */
export function setKey(points: Point[], at: number, t: Track, v: number | undefined): Point[] {
  const out = points.map((p) => structuredClone(p))
  const a = round(Math.max(0, Math.min(2, at)))
  let p = out.find((q) => near(q.at, a))
  if (!p) {
    if (v === undefined) return sorted(out)
    p = { at: a }
    out.push(p)
  }
  setOn(p, t, v)
  return sorted(out)
}

/** A value the graph doesn't draw (pitch ranges, positions): set or clear it at a key. */
export type PointSetting = 'jitter' | 'pitch' | 'position' | 'distance'
export function setPointValue(points: Point[], at: number, set: string | null, field: PointSetting, v: number | number[] | string | undefined): Point[] {
  const t = (set ? { set, field } : { field }) as unknown as Track
  return setKey(points, at, t, v as number | undefined)
}

/** Move a track's key from one intensity to another, leaving the point's other values where they are. */
export function moveKey(points: Point[], t: Track, from: number, to: number): Point[] {
  const p = points.find((q) => near(q.at, from))
  const v = p && getValue(p, t)
  if (v === undefined) return points
  return setKey(setKey(points, from, t, undefined), to, t, v)
}

/**
 * Switch a set on or off from an intensity up (until the next point that says
 * otherwise): writes the full `on` list at that point, from what is on there now.
 */
export function setOnFrom(points: Point[], at: number, set: string, on: boolean, onNow: string[], allSets: string[]): Point[] {
  const out = points.map((p) => structuredClone(p))
  const a = round(Math.max(0, Math.min(2, at)))
  let p = out.find((q) => near(q.at, a))
  if (!p) {
    p = { at: a }
    out.push(p)
  }
  const list = new Set(p.on ?? onNow)
  if (on) list.add(set)
  else list.delete(set)
  p.on = allSets.filter((s) => list.has(s))
  return sorted(out)
}

/** Move a whole point (all its values) to another intensity; null if a point is already there. */
export function movePoint(points: Point[], from: number, to: number): Point[] | null {
  const a = round(Math.max(0, Math.min(2, to)))
  if (near(a, from)) return points
  if (points.some((q) => near(q.at, a))) return null
  return sorted(points.map((p) => (near(p.at, from) ? { ...structuredClone(p), at: a } : structuredClone(p))))
}

/** Remove a whole point. */
export function removePoint(points: Point[], at: number): Point[] {
  return points.filter((p) => !near(p.at, at)).map((p) => structuredClone(p))
}

/** Remove a point's on/off list (the list before it then holds on through it). */
export function clearOn(points: Point[], at: number): Point[] {
  const out = points.map((p) => structuredClone(p))
  const p = out.find((q) => near(q.at, at))
  if (p) delete p.on
  return sorted(out)
}

/**
 * The stretches of a sampled range where `test` holds, as [first, last] sample
 * values (a stretch of one sample has first === last). Used to draw a set only
 * where it's on.
 */
export function runsWhere(xs: number[], test: (x: number) => boolean): [number, number][] {
  const out: [number, number][] = []
  let start: number | null = null
  xs.forEach((v, n) => {
    const ok = test(v)
    if (ok && start === null) start = v
    if (start !== null && (!ok || n === xs.length - 1)) {
      out.push([start, ok ? v : xs[n - 1]])
      start = null
    }
  })
  return out
}

/**
 * Snap an intensity to 0, 1, 2 or an existing point when within `within`
 * (clicks near the left edge are meant as 0, not 0.01).
 */
export function snapAt(at: number, points: Point[], within = 0.04): number {
  const targets = [0, 1, 2, ...points.map((p) => p.at)]
  let best = at
  let d = within
  for (const t of targets) {
    if (Math.abs(t - at) <= d) {
      best = t
      d = Math.abs(t - at)
    }
  }
  return round(best)
}

/**
 * A fixed log axis for spacings: whole decades around the values with some
 * headroom (so a single key isn't pinned to the top), and ticks at 1-2-5.
 */
export function spacingAxis(values: number[]): { min: number; max: number; ticks: number[] } {
  const vs = values.filter((v) => v > 0 && Number.isFinite(v))
  const lo = vs.length ? Math.min(...vs) : 1
  const hi = vs.length ? Math.max(...vs) : 10
  const min = Math.max(0.01, 10 ** Math.floor(Math.log10(lo / 1.4)))
  let max = 10 ** Math.ceil(Math.log10(hi * 1.4))
  if (max / min < 10) max = min * 10
  const ticks: number[] = []
  for (let d = min; d <= max * 1.0001; d *= 10) for (const m of [1, 2, 5]) if (d * m <= max * 1.0001) ticks.push(Number((d * m).toPrecision(3)))
  return { min, max, ticks }
}
