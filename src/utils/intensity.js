import { poissonRandom } from './math.js'

export function getIntensityAtTime(layerName, time, intensityLog) {
  const relevantEntries = intensityLog.filter(
    (entry) => entry.layer === layerName && entry.time <= time
  )
  if (relevantEntries.length === 0) return 0
  const latestEntry = relevantEntries.reduce((prev, current) =>
    prev.time > current.time ? prev : current
  )
  return latestEntry.intensity
}

export function getIntensityForLayer(layerName, progress) {
  // For now, we'll use a simple linear progression of intensity from 0 to 2.
  return Math.min(2, progress * 2)
}

export function interpolateIntensity(layerData, intensity) {
  const intensityKeys = Object.keys(layerData.intensity)
    .map(Number)
    .sort((a, b) => a - b)

  let lowerKey = intensityKeys.findLast((key) => key <= intensity)
  if (lowerKey === undefined) lowerKey = intensityKeys[0]

  let upperKey = intensityKeys.find((key) => key > intensity)
  if (upperKey === undefined) upperKey = lowerKey

  const weight =
    lowerKey === upperKey ? 0 : (intensity - lowerKey) / (upperKey - lowerKey)

  return { lowerKey, upperKey, weight }
}

export function getLayerProperty(
  layerData,
  intensityKey,
  setName,
  propertyName
) {
  const intensityLevel = layerData.intensity[intensityKey]
  if (!intensityLevel) return layerData[propertyName]

  const setSpecificProperty = `${setName}_${propertyName}`
  if (intensityLevel[setSpecificProperty] !== undefined) {
    return intensityLevel[setSpecificProperty]
  }
  if (intensityLevel[propertyName] !== undefined) {
    return intensityLevel[propertyName]
  }
  if (layerData[setSpecificProperty] !== undefined) {
    return layerData[setSpecificProperty]
  }
  return layerData[propertyName]
}

export function getInterpolatedValue(
  layerData,
  setName,
  propertyName,
  { lowerKey, upperKey, weight }
) {
  const lowerValue = getLayerProperty(
    layerData,
    lowerKey,
    setName,
    propertyName
  )
  const upperValue = getLayerProperty(
    layerData,
    upperKey,
    setName,
    propertyName
  )

  if (typeof lowerValue === 'number' && typeof upperValue === 'number') {
    return (1 - weight) * lowerValue + weight * upperValue
  }
  return lowerValue ?? upperValue
}

/**
 * Sparse intensity points (E1): every value is its own track. A track's keys
 * are the points that define it; between keys it blends, and past the first
 * or last key it holds that key's value. A point that doesn't define a value
 * no longer drops it back to a default. When every point defines a value
 * (as all of today's points define `volume`), this is the same as before.
 *
 * Returns the sorted keys of `layerData.intensity` that define `names` (the
 * first name defined at a point wins), with each key's value.
 */
// Keys per points object (they're looked up for every sound planned); points aren't edited in place.
const keysMemo = new WeakMap()
function trackKeys(layerData, names) {
  const points = layerData.intensity
  if (!points) return []
  let memo = keysMemo.get(points)
  if (!memo) keysMemo.set(points, (memo = new Map()))
  const k = names.join('|')
  let keys = memo.get(k)
  if (!keys) memo.set(k, (keys = computeKeys(points, names)))
  return keys
}
function computeKeys(points, names) {
  const out = []
  for (const key of Object.keys(points).map(Number).sort((a, b) => a - b)) {
    const level = points[key]
    for (const name of names) {
      if (level?.[name] !== undefined) {
        out.push([key, level[name]])
        break
      }
    }
  }
  return out
}

/** A track's value at an intensity: numbers (and number pairs) blend between keys, others step. */
function trackValue(keys, intensity) {
  if (!keys.length) return undefined
  if (intensity <= keys[0][0]) return keys[0][1]
  const last = keys[keys.length - 1]
  if (intensity >= last[0]) return last[1]
  const i = keys.findIndex(([k]) => k > intensity)
  const [k0, v0] = keys[i - 1]
  const [k1, v1] = keys[i]
  const f = (intensity - k0) / (k1 - k0)
  if (typeof v0 === 'number' && typeof v1 === 'number') return v0 + (v1 - v0) * f
  // Number ranges (pitch [min, max]) blend end by end.
  if (isNumberPair(v0) && isNumberPair(v1)) return [0, 1].map((j) => v0[j] + (v1[j] - v0[j]) * f)
  return v0
}
const isNumberPair = (v) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number')

/**
 * A layer setting a set may override (`<set>_<name>` over `<name>`), for
 * settings that don't change with intensity (spacingFrom, crossfade).
 */
export const setSetting = (layerData, setName, name) =>
  (setName ? layerData[`${setName}_${name}`] : undefined) ?? layerData[name]

/**
 * Whether any set or intensity point puts sounds at one spot per appearance
 * (so the chain needs a shared spot drawn), not only the layer itself.
 */
export function usesSharedPosition(layerData) {
  const isShared = (obj) => Object.entries(obj ?? {}).some(([k, v]) => k.endsWith('directionality') && v === 'shared')
  return isShared(layerData) || Object.values(layerData.intensity ?? {}).some(isShared)
}

/**
 * A set's value at an intensity. At each point a set's own value wins over
 * the point's (`<set>_<name>` over `<name>`); with no point defining it, the
 * set's baseline, then the layer's.
 */
export function valueAt(layerData, setName, name, intensity) {
  const keys = trackKeys(layerData, setName ? [`${setName}_${name}`, name] : [name])
  const v = trackValue(keys, intensity)
  if (v !== undefined) return v
  return (setName ? layerData[`${setName}_${name}`] : undefined) ?? layerData[name]
}

/**
 * On/off of a set at an intensity (`<set>_weight`, from `on`): it switches at
 * the points that define it and carries forward until the next one; below
 * the first, the first applies. Weight is only on (> 0) or off.
 */
export function weightAt(layerData, setName, intensity) {
  const keys = trackKeys(layerData, [`${setName}_weight`, 'weight'])
  if (!keys.length) return layerData[`${setName}_weight`] ?? layerData.weight ?? 1
  const below = keys.filter(([k]) => k <= intensity)
  const [, w] = below.length ? below[below.length - 1] : keys[0]
  return typeof w === 'number' ? w : 1
}
export const onAt = (layerData, setName, intensity) => weightAt(layerData, setName, intensity) > 0

/**
 * Effective volume = baseline × the volume track × the set's level trim (E16).
 *
 * Baseline: layer `volume` × the set's baseline `<set>_volume` (each 1 by
 * default). The volume track blends the points' `volume` (1 where no point
 * defines it). The set's trim is its own track of `<set>_volume` at points
 * (1 where none define it), so a set's level at a point multiplies the
 * layer's curve instead of replacing it, like its baseline does.
 */
export function volumeAt(layerData, setName, intensity) {
  const baseline = (layerData.volume ?? 1) * (setName ? (layerData[`${setName}_volume`] ?? 1) : 1)
  const curve = trackValue(trackKeys(layerData, ['volume']), intensity) ?? 1
  const trim = setName ? (trackValue(trackKeys(layerData, [`${setName}_volume`]), intensity) ?? 1) : 1
  return baseline * curve * trim
}

/**
 * Effective volume = baseline × intensity volume (the key-pair form used
 * before sparse points; kept for callers that pass interpolation args).
 */
export function getLayerVolume(layerData, setName, { lowerKey, upperKey, weight }) {
  const baseline =
    (layerData.volume ?? 1) * (layerData[`${setName}_volume`] ?? 1)
  const atKey = (key) => {
    const level = layerData.intensity?.[key] ?? {}
    return level[`${setName}_volume`] ?? level.volume ?? 1
  }
  const intensityVolume =
    (1 - weight) * atKey(lowerKey) + weight * atKey(upperKey)
  return baseline * intensityVolume
}

export function getInterpolatedLayerData(layerData, intensity, setName) {
  return {
    volume: volumeAt(layerData, setName, intensity),
    frequency: valueAt(layerData, setName, 'frequency', intensity),
    variance: valueAt(layerData, setName, 'variance', intensity),
    directionality: valueAt(layerData, setName, 'directionality', intensity),
    pitchSpeedRange: valueAt(layerData, setName, 'pitchSpeedRange', intensity),
  }
}

export function calculateFrequenciesAndCounts(layerData, intensity, config) {
  const sets = Object.keys(layerData.sets)
  const frequencies = {}
  const scaledFrequencies = {}
  const counts = {}

  for (const set of sets) {
    const data = getInterpolatedLayerData(layerData, intensity, set)
    const baseFrequency = data.frequency || layerData.frequency || 0
    const variance = data.variance

    frequencies[set] = baseFrequency

    const freqPerScheduleUnit =
      baseFrequency * (config.scheduleGranularity / config.frequencyUnit)
    scaledFrequencies[
      `scaled${set.charAt(0).toUpperCase() + set.slice(1)}Frequency`
    ] = freqPerScheduleUnit

    const safeFreqPerScheduleUnit = Math.max(0, freqPerScheduleUnit)
    const stdDev = Math.sqrt(safeFreqPerScheduleUnit)
    const rangeDelta = (variance || 0) * stdDev

    const minN = Math.max(0, Math.floor(safeFreqPerScheduleUnit - rangeDelta))
    const maxN = Math.ceil(safeFreqPerScheduleUnit + rangeDelta)

    counts[`${set}Events`] = Math.min(
      maxN,
      Math.max(minN, poissonRandom(safeFreqPerScheduleUnit))
    )
  }

  return { frequencies, scaledFrequencies, counts }
}

/**
 * Samples an event's volume over its length so it can follow intensity
 * changes (rises, peaks, fades) instead of a single start→end ramp.
 * Returns [{ time, volume }] in absolute timeline seconds, starting at
 * `start` and ending at `start + duration`, at most `step` seconds apart.
 *
 * @param {(time: number) => number} intensityOf intensity of the layer at a time
 * @param {(time: number) => number} [gainOf] an extra volume factor at a time
 *   (the layer's presence while it comes in or goes out; default 1)
 */
export function buildVolumeEnvelope(
  layerData,
  setName,
  start,
  duration,
  intensityOf,
  step = 1,
  gainOf = null,
  extraTimes = [],
) {
  const segments = Math.max(1, Math.ceil(duration / step))
  // Regular steps, plus any extra moments that must be exact (e.g. a cut).
  const times = Array.from({ length: segments + 1 }, (_, i) => start + (duration * i) / segments)
  for (const t of extraTimes) if (t > start && t < start + duration) times.push(t)
  times.sort((a, b) => a - b)
  const points = []
  for (const time of times) {
    const { volume } = getInterpolatedLayerData(
      layerData,
      intensityOf(time),
      setName,
    )
    points.push({ time, volume: gainOf ? volume * gainOf(time) : volume })
  }
  return points
}

const stagePoints = new WeakMap()
/**
 * A set's share of the layer's volume at an arc value (stages, `arcLevels`): its stage volumes,
 * fading linearly from point to point; 1 when the layer has no stages, the set is in none, or
 * there is no arc. Multiplied into the set's volume from its intensity.
 */
export function stageGain(layerData, setName, arc) {
  const table = layerData?.arcLevels
  if (!table || arc == null || !setName) return 1
  let bySet = stagePoints.get(table)
  if (!bySet) stagePoints.set(table, (bySet = new Map()))
  let pts = bySet.get(setName)
  if (!pts) {
    const key = `${setName}_volume`
    pts = Object.keys(table).map(Number).filter((at) => table[at][key] !== undefined).sort((a, b) => a - b).map((at) => [at, table[at][key]])
    bySet.set(setName, pts)
  }
  if (!pts.length) return 1
  if (arc <= pts[0][0]) return pts[0][1]
  for (let i = 1; i < pts.length; i++) {
    const [a, va] = pts[i - 1]
    const [b, vb] = pts[i]
    if (arc <= b) return va + ((arc - a) / (b - a)) * (vb - va)
  }
  return pts.at(-1)[1]
}

/**
 * Stems layers: whether a set plays in a round that starts at this arc value. The round takes the stage
 * point the arc has reached (the last at or below it); a set that point gives a volume above 0 plays, one
 * it gives 0 sits the round out, and a set no point names plays in every stage. Without stages or an arc,
 * every set plays.
 */
export function inStage(layerData, setName, arc) {
  const table = layerData?.arcLevels
  if (!table || arc == null) return true
  const key = `${setName}_volume`
  const ats = Object.keys(table).map(Number).sort((a, b) => a - b)
  if (!ats.some((at) => table[at][key] !== undefined)) return true
  const at = ats.findLast((a) => a <= arc + 1e-9) ?? ats[0]
  return (table[at][key] ?? 0) > 0
}
