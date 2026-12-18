// Whether the seed can change what a layer alone plays (audit 3.7): the
// transport's seed control is greyed out when it can't. Read from the layer
// as the engine sees it (compileLayer), plus how many files each set has.
// The engine's random choices for one layer along a shape are: which file a
// set plays (unless it has one file, or files take turns), which set a held
// layer plays, jitter on spacing, pan / distance per sound or per appearance,
// pitch ranges, distance ranges, burst counts / gaps and where a sound that
// starts anywhere joins its file (for stems: where the piece starts, and so
// where its loop point falls). Anything unknown counts as random.

type EngineLayer = Record<string, unknown>

// Positions drawn at random (a fixed spot and the centre are not).
const RANDOM_SPOT: Record<string, string> = { unique: 'per sound', shared: 'per appearance', near: 'near centre', alternate: 'alternating sides' }

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isRange = (x: unknown): x is [number, number] => Array.isArray(x) && x.length >= 2
const varies = (r: unknown) => !isRange(r) || Number(r[0]) !== Number(r[1])

/** The values of a layer and of its intensity points, by key. */
function* entries(layer: EngineLayer): Generator<[string, unknown, string]> {
  for (const [k, v] of Object.entries(layer)) if (k !== 'intensity' && k !== 'sets') yield [k, v, '']
  const points = (layer.intensity ?? {}) as Record<string, Record<string, unknown>>
  for (const [at, p] of Object.entries(points)) for (const [k, v] of Object.entries(p ?? {})) yield [k, v, ` at ${at}`]
}

/**
 * Why the seed changes what this layer alone plays ([] = it changes nothing).
 * `fileCounts`: each set's number of files (null: not known yet).
 */
export function randomnessOf(layer: EngineLayer | null | undefined, fileCounts: Record<string, number> | null): string[] {
  if (!layer) return ['the layer is not known']
  const why: string[] = []
  const sets = Object.keys((layer.sets ?? {}) as object)
  if (!fileCounts) why.push('file counts are not known yet')
  else if (layer.cycleMode !== 'files') {
    for (const s of sets) {
      const n = fileCounts[s]
      if (n === undefined) why.push(`set ${s}: file count not known`)
      else if (n > 1) why.push(`set ${s} picks among ${n} files`)
    }
  }
  if (layer.holdSet && sets.length > 1) why.push('it holds one of its sets, picked at random')
  for (const [k, v, where] of entries(layer)) {
    if (/(^|_)variance$/.test(k) && (!isNum(v) || v > 0)) why.push(`jitter${where}`)
    else if (/(^|_)directionality$/.test(k) && typeof v === 'string' && v in RANDOM_SPOT) why.push(`position ${RANDOM_SPOT[v]}${where}`)
    else if (/(^|_)pitchSpeedRange$/.test(k) && varies(v)) why.push(`pitch range${where}`)
    else if (/(^|_)distance$/.test(k) && varies(v)) why.push(`distance range${where}`)
    else if (/(^|_)startAt$/.test(k) && v === 'anywhere') why.push(layer.cycleMode === 'stems' ? 'where the piece starts (and so where it loops)' : `where it starts in the file${where}`)
    else if (/(^|_)burst$/.test(k) && v) {
      const b = v as { count?: unknown; gap?: unknown }
      if (varies(b.count) || (varies(b.gap) && Number((b.count as number[] | undefined)?.[1] ?? 2) > 1)) why.push(`burst${where}`)
    }
  }
  return [...new Set(why)]
}
