import { generatePosition, selectFile } from '../utils/audio.js'
import {
  getInterpolatedLayerData,
} from '../utils/intensity.js'
import { random } from '../utils/rng.js'
import path from 'path'

function createAudioEvent(
  filePath,
  fileName,
  startTime,
  duration,
  startVolume,
  endVolume,
  layerName,
  setName,
  position,
  pitchSpeedRange,
) {
  const event = {
    file: filePath,
    filename: fileName,
    start: startTime,
    duration: duration,
    startVolume,
    endVolume,
    set: setName,
    layer: layerName,
    ...position,
  }
  if (pitchSpeedRange) {
    event.pitchSpeedFactor =
      random() * (pitchSpeedRange[1] - pitchSpeedRange[0]) + pitchSpeedRange[0]
  }
  return event
}

function selectAndPrepareFile(
  filesForSet,
  playCountsForSet,
  lastPlayedFileInSet,
  isFileCyclingMode,
  currentFileCycleIndex,
  durationsForSet,
  audioDir,
  categoryName,
) {
  const selectedFileName = selectFile(
    filesForSet,
    playCountsForSet,
    lastPlayedFileInSet,
    isFileCyclingMode,
    isFileCyclingMode ? currentFileCycleIndex : 0,
  )

  if (!selectedFileName) return null

  const fileIndexInSet = filesForSet.indexOf(selectedFileName)
  if (
    fileIndexInSet === -1 ||
    !durationsForSet ||
    durationsForSet[fileIndexInSet] === undefined
  ) {
    console.warn(
      `Selected file ${selectedFileName} not found in set's file list or duration missing.`,
    )
    return null
  }

  const eventDuration = durationsForSet[fileIndexInSet]

  playCountsForSet[fileIndexInSet] = (playCountsForSet[fileIndexInSet] || 0) + 1

  return {
    name: selectedFileName,
    path: path.join(audioDir, categoryName, selectedFileName),
    duration: eventDuration,
    indexInSet: fileIndexInSet,
  }
}

function determineSetsToProcess(layerData, currentSetIndex) {
  const allSetKeys = Object.keys(layerData.sets)
  if (!allSetKeys || allSetKeys.length === 0) return []

  if (
    layerData.cycleMode === 'sets' ||
    (layerData.bufferBetweenSounds && !layerData.cycleMode)
  ) {
    if (allSetKeys.length > 0) {
      return [allSetKeys[currentSetIndex % allSetKeys.length]]
    }
    return []
  }
  return allSetKeys
}

function calculateDynamicVolumes(
  startTime,
  duration,
  layerName,
  setName,
  layerData,
  config,
  intensityAt,
) {
  const endTime = startTime + duration
  const startIntensity = intensityAt(layerName, startTime)
  const endIntensity = intensityAt(layerName, endTime)
  const { volume: startVolume } = getInterpolatedLayerData(
    layerData,
    startIntensity,
    setName,
  )
  const { volume: endVolume } = getInterpolatedLayerData(
    layerData,
    endIntensity,
    setName,
  )
  return { startVolume, endVolume }
}

export function generateTimelineEvents(
  layerName,
  layerData,
  validFiles,
  playCounts,
  lastPlayedFiles,
  setIndex,
  subBlockStartTime,
  intensity,
  chunkCounts,
  durations,
  sharedPosition,
  layerLastScheduledEventStartTimes,
  lastEventEndTimes,
  config,
  intensityAt,
) {
  const events = []
  let setToggled = false

  if (layerData.isConstant) {
    for (const setName of Object.keys(layerData.sets)) {
      if (!lastEventEndTimes[layerName]) {
        lastEventEndTimes[layerName] = {}
      }
      if (!lastEventEndTimes[layerName][setName]) {
        lastEventEndTimes[layerName][setName] = 0
      }

      // Loop seamlessly: the next file starts exactly when the previous ends,
      // not at the next sub-block boundary.
      const startTime = Math.max(
        lastEventEndTimes[layerName][setName],
        subBlockStartTime,
      )
      if (
        startTime < subBlockStartTime + config.scheduleGranularity &&
        startTime < config.duration
      ) {
        const { pitchSpeedRange, directionality } = getInterpolatedLayerData(
          layerData,
          intensity,
          setName,
        )

        const selectedFileDetails = selectAndPrepareFile(
          validFiles[setName],
          playCounts[setName],
          lastPlayedFiles[setName],
          false,
          0,
          durations[setName],
          config.audioDir,
          layerData.category,
        )

        if (selectedFileDetails) {
          const { startVolume, endVolume } = calculateDynamicVolumes(
            startTime,
            selectedFileDetails.duration,
            layerName,
            setName,
            layerData,
            config,
            intensityAt,
          )

          const position =
            directionality === 'unique'
              ? generatePosition()
              : (sharedPosition ?? {})
          const event = createAudioEvent(
            selectedFileDetails.path,
            selectedFileDetails.name,
            startTime,
            selectedFileDetails.duration,
            startVolume,
            endVolume,
            layerName,
            setName,
            position,
            pitchSpeedRange,
          )
          events.push(event)
          lastEventEndTimes[layerName][setName] =
            startTime + selectedFileDetails.duration

          const startChunk = Math.floor(
            startTime / config.chunkDuration,
          )
          const endChunk = Math.floor(
            (startTime + selectedFileDetails.duration) /
              config.chunkDuration,
          )
          for (let i = startChunk; i <= endChunk; i++) {
            if (
              chunkCounts &&
              chunkCounts[layerName] &&
              i < chunkCounts[layerName].length
            ) {
              chunkCounts[layerName][i]++
            }
          }
        }
      }
    }
    return { events, setToggled: false }
  }

  if (!layerLastScheduledEventStartTimes[layerName]) {
    layerLastScheduledEventStartTimes[layerName] = {}
  }
  if (!lastEventEndTimes[layerName]) {
    lastEventEndTimes[layerName] = {}
  }

  if (layerData.cycleMode === 'stems') {
    return scheduleStems(
      layerName,
      layerData,
      validFiles,
      playCounts,
      lastPlayedFiles,
      subBlockStartTime,
      intensity,
      chunkCounts,
      durations,
      sharedPosition,
      lastEventEndTimes[layerName],
      config,
    )
  }

  if (layerData.cycleMode === 'sets' && !layerData.bufferBetweenSounds) {
    const allSetKeys = Object.keys(layerData.sets)
    if (allSetKeys.length === 0) {
      console.warn(`No sets to process for layer ${layerName}`)
      return { events, setToggled }
    }

    let currentSet = lastEventEndTimes[layerName].nextSet || allSetKeys[0]
    let nextEventTime = lastEventEndTimes[layerName].nextEventTime || 0
    const subBlockEnd = subBlockStartTime + config.scheduleGranularity

    while (nextEventTime < subBlockEnd && nextEventTime < config.duration) {
      if (
        !validFiles[currentSet] ||
        validFiles[currentSet].length === 0 ||
        !durations[currentSet]
      ) {
        console.warn(`No valid files or duration data for set ${currentSet}`)
        break
      }

      const {
        variance: setVariance,
        pitchSpeedRange,
        directionality,
      } = getInterpolatedLayerData(layerData, intensity, currentSet)

      const selectedFileDetails = selectAndPrepareFile(
        validFiles[currentSet],
        playCounts[currentSet],
        lastPlayedFiles[currentSet],
        false,
        0,
        durations[currentSet],
        config.audioDir,
        layerData.category,
      )

      if (
        !selectedFileDetails ||
        nextEventTime + selectedFileDetails.duration > config.duration
      ) {
        break
      }

      const { startVolume, endVolume } = calculateDynamicVolumes(
        nextEventTime,
        selectedFileDetails.duration,
        layerName,
        currentSet,
        layerData,
        config,
        intensityAt,
      )

      const position =
        directionality === 'unique'
          ? generatePosition()
          : (sharedPosition ?? {})

      const event = createAudioEvent(
        selectedFileDetails.path,
        selectedFileDetails.name,
        nextEventTime,
        selectedFileDetails.duration,
        startVolume,
        endVolume,
        layerName,
        currentSet,
        position,
        pitchSpeedRange,
      )
      events.push(event)
      lastPlayedFiles[currentSet] = selectedFileDetails.name

      const chunkIndex = Math.floor(nextEventTime / config.chunkDuration)
      if (
        chunkCounts &&
        chunkCounts[layerName] &&
        chunkIndex < chunkCounts[layerName].length
      ) {
        chunkCounts[layerName][chunkIndex]++
      }

      layerLastScheduledEventStartTimes[layerName][currentSet] = nextEventTime

      const currentIndex = allSetKeys.indexOf(currentSet)
      const nextIndex = (currentIndex + 1) % allSetKeys.length
      const nextSet = allSetKeys[nextIndex]
      const { frequency: freqRate } = getInterpolatedLayerData(
        layerData,
        intensity,
        nextSet,
      )
      let interval = freqRate > 0 ? config.frequencyUnit / freqRate : 0
      const jitter = random() * setVariance
      interval = Math.max(0.001, interval + jitter)

      nextEventTime += interval
      currentSet = nextSet
      setToggled = true
    }

    lastEventEndTimes[layerName].nextEventTime = nextEventTime
    lastEventEndTimes[layerName].nextSet = currentSet
  } else {
    const setsToProcess = determineSetsToProcess(layerData, setIndex)

    for (const setName of setsToProcess) {
      if (
        !validFiles[setName] ||
        validFiles[setName].length === 0 ||
        !durations[setName]
      ) {
        console.warn(
          `No valid files or duration data for set ${setName} in layer ${layerName}. Skipping.`,
        )
        continue
      }

      const {
        variance: setVariance,
        frequency: frequencyValue,
        pitchSpeedRange,
        directionality,
      } = getInterpolatedLayerData(layerData, intensity, setName)

      const position =
        directionality === 'unique'
          ? generatePosition()
          : (sharedPosition ?? {})
      let currentFileCycleGlobalIndex = 0
      if (layerData.cycleMode === 'files') {
        currentFileCycleGlobalIndex = setIndex
      }

      const subBlockEnd = subBlockStartTime + config.scheduleGranularity
      // A pending time older than one sub-block means the layer was inactive
      // (retired) in between, so restart from now instead of the past.
      const isStale = (t) => t < subBlockStartTime - config.scheduleGranularity

      const selectFor = () =>
        selectAndPrepareFile(
          validFiles[setName],
          playCounts[setName],
          lastPlayedFiles[setName],
          layerData.cycleMode === 'files',
          currentFileCycleGlobalIndex,
          durations[setName],
          config.audioDir,
          layerData.category,
        )

      const emit = (startTime, details) => {
        const { startVolume, endVolume } = calculateDynamicVolumes(
          startTime,
          details.duration,
          layerName,
          setName,
          layerData,
          config,
          intensityAt,
        )
        events.push(
          createAudioEvent(
            details.path,
            details.name,
            startTime,
            details.duration,
            startVolume,
            endVolume,
            layerName,
            setName,
            position,
            pitchSpeedRange,
          ),
        )
        lastPlayedFiles[setName] = details.name
        const chunkIndex = Math.floor(startTime / config.chunkDuration)
        if (chunkCounts?.[layerName] && chunkIndex < chunkCounts[layerName].length) {
          chunkCounts[layerName][chunkIndex]++
        }
        if (
          layerData.cycleMode === 'sets' ||
          layerData.cycleMode === 'files' ||
          (layerData.bufferBetweenSounds && !layerData.cycleMode)
        ) {
          setToggled = true
        }
      }

      if (layerData.bufferBetweenSounds) {
        // Buffered: `frequency` sets the silence after the previous sound
        // ends (1 / frequency seconds, 0 = gapless), plus 0..variance jitter.
        const bufferTrackerKey =
          layerData.cycleMode === 'sets' ||
          layerData.cycleMode === 'files' ||
          Object.keys(layerData.sets).length > 1
            ? '_layerCycle'
            : setName
        const state = lastEventEndTimes[layerName]
        const pendingKey = `${bufferTrackerKey}:nextStart`
        if (state[bufferTrackerKey] === undefined) state[bufferTrackerKey] = 0

        if (frequencyValue < 0) {
          warnOnce(
            `${layerName}/${setName}/negative`,
            `Negative frequency rate (${frequencyValue}) for set ${setName} in layer ${layerName} (buffered mode). Skipping set.`,
          )
          continue
        }

        // Roll the gap once per sound. Re-rolling every sub-block would keep
        // taking the first small roll, collapsing the variance.
        if (state[pendingKey] === undefined || isStale(state[pendingKey])) {
          const lastEnd = isStale(state[bufferTrackerKey])
            ? subBlockStartTime
            : state[bufferTrackerKey]
          const gap = frequencyValue > 0 ? 1 / frequencyValue : 0
          state[pendingKey] = lastEnd + Math.max(0, gap + random() * setVariance)
        }

        const startTime = state[pendingKey]
        if (startTime < subBlockEnd && startTime < config.duration) {
          const details = selectFor()
          if (details) {
            emit(startTime, details)
            state[bufferTrackerKey] = startTime + details.duration
            delete state[pendingKey]
          }
        }
      } else {
        // Non-buffered: an event starts every frequencyUnit / frequency
        // seconds (start to start), plus 0..variance jitter.
        if (frequencyValue <= 0) {
          warnOnce(
            `${layerName}/${setName}/zero`,
            `Invalid or zero base rate (${frequencyValue}) for set ${setName} in layer ${layerName} (non-buffered). Skipping set.`,
          )
          continue
        }
        const roll = () =>
          Math.max(
            0.001,
            config.frequencyUnit / frequencyValue + random() * setVariance,
          )
        const state = layerLastScheduledEventStartTimes[layerName]
        let next = state[setName]
        if (next === undefined || isStale(next)) next = subBlockStartTime + roll()

        // Loop so rates above one event per sub-block are not dropped.
        while (next < subBlockEnd && next < config.duration) {
          const details = selectFor()
          if (details && next + details.duration <= config.duration) {
            emit(next, details)
          }
          next += roll()
        }
        state[setName] = next
      }
    }
  }
  return { events, setToggled }
}

const warned = new Set()
function warnOnce(key, message) {
  if (warned.has(key)) return
  warned.add(key)
  console.warn(message)
}

/**
 * cycleMode 'stems': every set is one part of the same piece (e.g. music
 * layers that build with tension). All sets start at the same instant so they
 * stay aligned; each set's volume follows its own `<set>_volume` keys. The
 * next cycle starts when the longest stem ends, plus the layer's gap
 * (1 / frequency, 0 = gapless) and 0..variance jitter.
 *
 * With several files per set, the same file index is used in every set, so
 * stems of different pieces are never mixed.
 */
function scheduleStems(
  layerName,
  layerData,
  validFiles,
  playCounts,
  lastPlayedFiles,
  subBlockStartTime,
  intensity,
  chunkCounts,
  durations,
  sharedPosition,
  state,
  config,
) {
  const events = []
  const setNames = Object.keys(layerData.sets).filter(
    (s) => validFiles[s]?.length > 0 && durations[s]?.length > 0,
  )
  if (setNames.length === 0) {
    warnOnce(`${layerName}/stems`, `No valid stem files for layer ${layerName}`)
    return { events, setToggled: false }
  }

  const subBlockEnd = subBlockStartTime + config.scheduleGranularity
  const isStale = (t) => t < subBlockStartTime - config.scheduleGranularity

  if (state.stemsNextStart === undefined || isStale(state.stemsNextStart)) {
    const lastEnd =
      state.stemsLastEnd === undefined || isStale(state.stemsLastEnd)
        ? subBlockStartTime
        : state.stemsLastEnd
    const { frequency = 0, variance = 0 } = getInterpolatedLayerData(
      layerData,
      intensity,
    )
    const gap = frequency > 0 ? 1 / frequency : 0
    state.stemsNextStart = lastEnd + Math.max(0, gap + random() * variance)
  }

  const startTime = state.stemsNextStart
  if (startTime >= subBlockEnd || startTime >= config.duration) {
    return { events, setToggled: false }
  }

  // Pick the piece once, from the first set, then take the same index in all.
  const lead = setNames[0]
  const leadFile = selectFile(
    validFiles[lead],
    playCounts[lead],
    lastPlayedFiles[lead],
    false,
    0,
  )
  const pieceIndex = Math.max(0, validFiles[lead].indexOf(leadFile))

  const { directionality } = getInterpolatedLayerData(layerData, intensity)
  const position =
    directionality === 'unique' ? generatePosition() : (sharedPosition ?? {})

  let longest = 0
  for (const setName of setNames) {
    const i = pieceIndex % validFiles[setName].length
    const fileName = validFiles[setName][i]
    const duration = durations[setName][i]
    playCounts[setName][i] = (playCounts[setName][i] || 0) + 1
    lastPlayedFiles[setName] = fileName
    longest = Math.max(longest, duration)
    // Volumes are filled in from the intensity envelope by buildTimeline.
    events.push(
      createAudioEvent(
        path.join(config.audioDir, layerData.category, fileName),
        fileName,
        startTime,
        duration,
        0,
        0,
        layerName,
        setName,
        position,
        undefined, // no per-stem pitch shift: it would break alignment
      ),
    )
  }

  const chunkIndex = Math.floor(startTime / config.chunkDuration)
  if (chunkCounts?.[layerName] && chunkIndex < chunkCounts[layerName].length) {
    chunkCounts[layerName][chunkIndex] += events.length
  }

  state.stemsLastEnd = startTime + longest
  delete state.stemsNextStart
  return { events, setToggled: false }
}
