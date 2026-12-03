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
 * Effective volume = baseline × intensity volume.
 *
 * Baseline: layer `volume` × layer-level `<set>_volume` (each defaults to 1).
 * Intensity volume: interpolated between intensity keys, where each key uses
 * `<set>_volume`, else `volume`, else 1. The baseline is never used as an
 * intensity fallback, so it is applied exactly once.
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
  const { lowerKey, upperKey, weight } = interpolateIntensity(
    layerData,
    intensity
  )
  const interpolationArgs = { lowerKey, upperKey, weight }

  const volume = getLayerVolume(layerData, setName, interpolationArgs)
  const frequency = getInterpolatedValue(
    layerData,
    setName,
    'frequency',
    interpolationArgs
  )
  const variance = getInterpolatedValue(
    layerData,
    setName,
    'variance',
    interpolationArgs
  )
  const directionality = getInterpolatedValue(
    layerData,
    setName,
    'directionality',
    interpolationArgs
  )
  const pitchSpeedRange = getInterpolatedValue(
    layerData,
    setName,
    'pitchSpeedRange',
    interpolationArgs
  )

  return {
    volume,
    frequency,
    variance,
    directionality,
    pitchSpeedRange,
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
