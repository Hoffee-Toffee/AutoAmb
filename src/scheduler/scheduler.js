import { generatePosition, selectFile } from '../utils/audio.js'
import { randomNormal } from '../utils/math.js'
import path from 'path'

function createAudioEvent(
  filePath,
  fileName,
  startTime,
  duration,
  volume,
  layerName,
  setName,
  position,
  pitchSpeedRange
) {
  const event = {
    file: filePath,
    filename: fileName,
    start: startTime,
    duration: duration,
    volume,
    set: setName,
    layer: layerName,
    ...position,
  }
  if (pitchSpeedRange) {
    event.pitchSpeedFactor =
      Math.random() * (pitchSpeedRange[1] - pitchSpeedRange[0]) +
      pitchSpeedRange[0]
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
  categoryName
) {
  const selectedFileName = selectFile(
    filesForSet,
    playCountsForSet,
    lastPlayedFileInSet,
    isFileCyclingMode,
    isFileCyclingMode ? currentFileCycleIndex : 0
  )

  if (!selectedFileName) return null

  const fileIndexInSet = filesForSet.indexOf(selectedFileName)
  if (
    fileIndexInSet === -1 ||
    !durationsForSet ||
    durationsForSet[fileIndexInSet] === undefined
  ) {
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

function determineSetsToProcess(layerData) {
  const allSetKeys = Object.keys(layerData.sets)
  if (!allSetKeys || allSetKeys.length === 0) return []
  return allSetKeys
}

export function generateTimelineEvents(
  layerName,
  layerData,
  validFiles,
  playCounts,
  lastPlayedFiles,
  setIndex,
  subBlockStartTime,
  volume,
  chunkCounts,
  durations,
  sharedPosition,
  directSetFrequencies,
  layerLastScheduledEventStartTimes,
  lastEventEndTimes,
  config
) {
  const events = []
  let setToggled = false

  // Initialize tracking objects
  if (!layerLastScheduledEventStartTimes[layerName]) {
    layerLastScheduledEventStartTimes[layerName] = {}
  }
  if (!lastEventEndTimes[layerName]) {
    lastEventEndTimes[layerName] = { nextEventTime: 0, nextSet: null }
  }

  // Get sets to process
  const setsToProcess = determineSetsToProcess(layerData)
  if (setsToProcess.length === 0) {
    console.warn(`No sets to process for layer ${layerName}`)
    return { events, setToggled }
  }

  // Determine file cycling index
  let currentFileCycleGlobalIndex =
    layerData.cycleThrough === 'files' ? setIndex : 0

  // Initialize sequence state for set cycling
  let currentSet = lastEventEndTimes[layerName].nextSet || setsToProcess[0]
  let nextEventTime = lastEventEndTimes[layerName].nextEventTime || 0
  const subBlockEnd = subBlockStartTime + config.scheduleGranularity

  if (layerData.cycleThrough === 'sets') {
    // Schedule events within the sub-block, respecting the next set's frequency
    while (nextEventTime < subBlockEnd && nextEventTime < config.duration) {
      if (
        !validFiles[currentSet] ||
        validFiles[currentSet].length === 0 ||
        !durations[currentSet]
      ) {
        console.warn(`No valid files or duration data for set ${currentSet}`)
        break
      }

      // Select and prepare file
      const selectedFileDetails = selectAndPrepareFile(
        validFiles[currentSet],
        playCounts[currentSet],
        lastPlayedFiles[currentSet],
        layerData.cycleThrough === 'files',
        currentFileCycleGlobalIndex,
        durations[currentSet],
        config.audioDir,
        layerData.category
      )

      if (
        !selectedFileDetails ||
        nextEventTime + selectedFileDetails.duration > config.duration
      ) {
        break
      }

      // Generate position based on directionality
      const position =
        layerData.directionality === 'unique'
          ? generatePosition()
          : sharedPosition ?? {}

      // Create audio event
      const event = createAudioEvent(
        selectedFileDetails.path,
        selectedFileDetails.name,
        nextEventTime,
        selectedFileDetails.duration,
        volume,
        layerName,
        currentSet,
        position,
        layerData.pitchSpeedRange
      )
      events.push(event)
      lastPlayedFiles[currentSet] = selectedFileDetails.name

      // Update chunk counts
      const chunkIndex = Math.floor(nextEventTime / config.chunkDuration)
      if (
        chunkCounts &&
        chunkCounts[layerName] &&
        chunkIndex < chunkCounts[layerName].length
      ) {
        chunkCounts[layerName][chunkIndex]++
      }

      // Update tracking for the current set
      layerLastScheduledEventStartTimes[layerName][currentSet] = nextEventTime

      // Determine the next set and its frequency
      const currentIndex = setsToProcess.indexOf(currentSet)
      const nextIndex = (currentIndex + 1) % setsToProcess.length
      const nextSet = setsToProcess[nextIndex]
      const freqRate =
        directSetFrequencies && directSetFrequencies[nextSet]
          ? directSetFrequencies[nextSet]
          : 0
      let interval = freqRate > 0 ? config.frequencyUnit / freqRate : 0
      const varianceValue = layerData.variance || 0
      const jitter = randomNormal() * varianceValue * (interval || 1.0)
      interval = Math.max(0.001, interval + jitter)

      // Advance to the next event time and set
      nextEventTime += interval
      currentSet = nextSet
      setToggled = true
    }

    // Persist state for the next sub-block
    lastEventEndTimes[layerName].nextEventTime = nextEventTime
    lastEventEndTimes[layerName].nextSet = currentSet
  } else {
    // Handle non-set cycling (e.g., cycleThrough: 'files')
    const setName = setsToProcess[setIndex % setsToProcess.length]
    if (
      !validFiles[setName] ||
      validFiles[setName].length === 0 ||
      !durations[setName]
    ) {
      console.warn(`No valid files or duration data for set ${setName}`)
      return { events, setToggled }
    }

    const freqRate =
      directSetFrequencies && directSetFrequencies[setName]
        ? directSetFrequencies[setName]
        : 0
    let interval = freqRate > 0 ? config.frequencyUnit / freqRate : 0
    const varianceValue = layerData.variance || 0
    const jitter = randomNormal() * varianceValue * (interval || 1.0)
    interval = Math.max(0.001, interval + jitter)

    let referenceTime =
      layerLastScheduledEventStartTimes[layerName][setName] || 0
    let nextTime = Math.max(referenceTime + interval, subBlockStartTime)

    if (nextTime < subBlockEnd && nextTime < config.duration) {
      const selectedFileDetails = selectAndPrepareFile(
        validFiles[setName],
        playCounts[setName],
        lastPlayedFiles[setName],
        layerData.cycleThrough === 'files',
        currentFileCycleGlobalIndex,
        durations[setName],
        config.audioDir,
        layerData.category
      )

      if (
        selectedFileDetails &&
        nextTime + selectedFileDetails.duration <= config.duration
      ) {
        const position =
          layerData.directionality === 'unique'
            ? generatePosition()
            : sharedPosition ?? {}
        const event = createAudioEvent(
          selectedFileDetails.path,
          selectedFileDetails.name,
          nextTime,
          selectedFileDetails.duration,
          volume,
          layerName,
          setName,
          position,
          layerData.pitchSpeedRange
        )
        events.push(event)
        lastPlayedFiles[setName] = selectedFileDetails.name

        const chunkIndex = Math.floor(nextTime / config.chunkDuration)
        if (
          chunkCounts &&
          chunkCounts[layerName] &&
          chunkIndex < chunkCounts[layerName].length
        ) {
          chunkCounts[layerName][chunkIndex]++
        }

        layerLastScheduledEventStartTimes[layerName][setName] = nextTime
        lastEventEndTimes[layerName].nextEventTime = nextTime
        lastEventEndTimes[layerName].nextSet = setName
        setToggled = true
      }
    }
  }

  return { events, setToggled }
}
