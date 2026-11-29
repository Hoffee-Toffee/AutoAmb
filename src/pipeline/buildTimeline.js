import { normalizeSets } from '../utils/audio.js'
import {
  buildVolumeEnvelope,
  calculateFrequenciesAndCounts,
  getInterpolatedLayerData,
} from '../utils/intensity.js'
import { generateTimelineEvents } from '../scheduler/scheduler.js'
import {
  initializeDirector,
  updateActiveLayers,
  getIntensity,
  getActiveLayers,
} from '../director/director.js'
import { generatePosition } from '../utils/audio.js'

/**
 * Runs the director + scheduler over the whole duration and returns the
 * planned timeline. Pure apart from the RNG: no file or FFmpeg access, so it
 * is the single entry point used by both src/index.js and the tests.
 *
 * @param {object} mainConfig { config, director, layers }
 * @param {object} filesData  { [layer]: { validFiles, playCounts, lastPlayedFiles, durations } }
 * @returns {{ timeline: object[], intensityLog: object[], chunkCounts: object }}
 */
export function buildTimeline(mainConfig, filesData) {
  const { config } = mainConfig
  const layers = {}
  for (const [name, data] of Object.entries(mainConfig.layers)) {
    const sets = normalizeSets(data.sets)
    // A buffered layer plays one sound at a time, so with several sets and
    // no explicit cycleMode its sets take turns in order.
    const cycleMode =
      data.cycleMode ??
      (data.bufferBetweenSounds && Object.keys(sets).length > 1
        ? 'sets'
        : undefined)
    layers[name] = { ...data, sets, cycleMode }
  }

  const intensityLog = []
  const timeline = []
  const lastEventEndTimes = {}
  const layerLastScheduledEventStartTimes = {}
  const sharedPositions = {}
  const setIndices = {}
  const chunkCounts = {}
  const totalChunks = Math.ceil(config.duration / config.chunkDuration)

  for (const [name, layerData] of Object.entries(layers)) {
    setIndices[name] = 0
    chunkCounts[name] = Array(totalChunks).fill(0)
    lastEventEndTimes[name] = {}
    layerLastScheduledEventStartTimes[name] = {}
    if (layerData.directionality === 'shared') {
      sharedPositions[name] = generatePosition()
    }
  }

  const { activeLayers, layerActivationQueue } = initializeDirector(
    layers,
    mainConfig,
  )
  const intensityAt = (layerName, time) =>
    getIntensity(layers, activeLayers, layerName, time)

  const subBlocks = Math.floor(config.duration / config.scheduleGranularity)
  for (let i = 0; i < subBlocks; i++) {
    const subBlockStartTime = i * config.scheduleGranularity
    updateActiveLayers(
      layers,
      mainConfig,
      activeLayers,
      layerActivationQueue,
      subBlockStartTime,
    )

    for (const layerName of getActiveLayers(activeLayers)) {
      const layerData = layers[layerName]
      const intensity = intensityAt(layerName, subBlockStartTime)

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
        intensityAt,
      )
      // Automate each event's volume along its whole length while the
      // director state for this activation is current.
      for (const event of events) {
        event.volumeEnvelope = buildVolumeEnvelope(
          layerData,
          event.set,
          event.start,
          event.duration,
          (t) => intensityAt(layerName, t),
          config.volumeAutomationStep ?? 1,
        )
        event.startVolume = event.volumeEnvelope[0].volume
        event.endVolume = event.volumeEnvelope.at(-1).volume
        // Per-file fades in seconds: `<set>_fadeIn` overrides `fadeIn`, and
        // a `crossfade` layer fades both ends by that length unless set.
        const fadeIn =
          layerData[`${event.set}_fadeIn`] ??
          layerData.fadeIn ??
          layerData.crossfade
        const fadeOut =
          layerData[`${event.set}_fadeOut`] ??
          layerData.fadeOut ??
          layerData.crossfade
        if (fadeIn > 0) event.fadeIn = Math.min(fadeIn, event.duration)
        if (fadeOut > 0) event.fadeOut = Math.min(fadeOut, event.duration)
      }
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
  return { timeline, intensityLog, chunkCounts }
}
