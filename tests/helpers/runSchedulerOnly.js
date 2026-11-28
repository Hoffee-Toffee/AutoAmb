/**
 * Runs only the scheduling portion of the pipeline (no FFmpeg/audio processing).
 * Returns the sorted timeline event array.
 *
 * This mirrors the scheduling loop in src/index.js but accepts pre-built filesData
 * and uses a supplied config, enabling tests without real audio files.
 */
import {
  initializeDirector,
  updateActiveLayers,
  getIntensity,
  getActiveLayers,
} from '../../src/director/director.js'
import { generateTimelineEvents } from '../../src/scheduler/scheduler.js'
import {
  calculateFrequenciesAndCounts,
  getInterpolatedLayerData,
} from '../../src/utils/intensity.js'
import { normalizeSets } from '../../src/utils/audio.js'

/**
 * @param {object} mainConfig  Full config object (config, director, layers)
 * @param {object} filesData   Pre-built { layerName: { validFiles, playCounts, lastPlayedFiles, durations } }
 * @returns {object[]} Sorted timeline events
 */
export function runSchedulerOnly(mainConfig, filesData) {
  const { config, layers } = mainConfig

  const normalizedLayers = {}
  for (const [name, data] of Object.entries(layers)) {
    normalizedLayers[name] = { ...data, sets: normalizeSets(data.sets) }
  }

  const intensityLog = []
  let timeline = []
  const lastEventEndTimes = {}
  const layerLastScheduledEventStartTimes = {}
  const sharedPositions = {}
  const setIndices = Object.keys(normalizedLayers).reduce((acc, layer) => {
    acc[layer] = 0
    return acc
  }, {})
  const chunkCounts = Object.keys(normalizedLayers).reduce((acc, layer) => {
    acc[layer] = Array(Math.ceil(config.duration / config.chunkDuration)).fill(
      0,
    )
    return acc
  }, {})

  for (const layerName of Object.keys(normalizedLayers)) {
    const layerData = normalizedLayers[layerName]
    lastEventEndTimes[layerName] = {}
    if (layerData.bufferBetweenSounds) {
      for (const setName of Object.keys(layerData.sets)) {
        lastEventEndTimes[layerName][setName] = 0
      }
    }
    if (!layerData.bufferBetweenSounds) {
      layerLastScheduledEventStartTimes[layerName] = {}
      for (const setName of Object.keys(layerData.sets)) {
        layerLastScheduledEventStartTimes[layerName][setName] = 0.0
      }
    }
  }

  const director = initializeDirector(normalizedLayers, mainConfig)
  const { activeLayers, layerActivationQueue } = director
  const subBlocks = Math.floor(config.duration / config.scheduleGranularity)

  for (let i = 0; i < subBlocks; i++) {
    const subBlockStartTime = i * config.scheduleGranularity

    updateActiveLayers(
      normalizedLayers,
      mainConfig,
      activeLayers,
      layerActivationQueue,
      subBlockStartTime,
    )

    const activeLayerNames = getActiveLayers(activeLayers)

    for (const layerName of activeLayerNames) {
      const layerData = normalizedLayers[layerName]
      const intensity = getIntensity(
        normalizedLayers,
        activeLayers,
        layerName,
        subBlockStartTime,
      )

      const { frequencies, scaledFrequencies, counts } =
        calculateFrequenciesAndCounts(layerData, intensity, config)
      const { volume } = getInterpolatedLayerData(layerData, intensity)

      intensityLog.push({
        subBlock: i,
        time: subBlockStartTime,
        layer: layerName,
        intensity,
        ...frequencies,
        ...scaledFrequencies,
        ...counts,
        volume,
      })

      const { events, setToggled } = generateTimelineEvents(
        layerName,
        layerData,
        filesData[layerName].validFiles,
        filesData[layerName].playCounts,
        filesData[layerName].lastPlayedFiles,
        setIndices[layerName],
        subBlockStartTime,
        intensity,
        chunkCounts,
        filesData[layerName].durations,
        sharedPositions[layerName],
        layerLastScheduledEventStartTimes,
        lastEventEndTimes,
        config,
        intensityLog,
      )

      timeline.push(...events)

      if (setToggled) {
        switch (layerData.cycleMode) {
          case 'sets':
            setIndices[layerName] =
              (setIndices[layerName] + 1) % Object.keys(layerData.sets).length
            break
          case 'files': {
            const totalFiles = Object.values(
              filesData[layerName].validFiles,
            ).reduce((sum, files) => sum + files.length, 0)
            if (totalFiles > 0) {
              setIndices[layerName] = (setIndices[layerName] + 1) % totalFiles
            }
            break
          }
        }
      }
    }
  }

  timeline.sort((a, b) => a.start - b.start)
  return timeline
}
