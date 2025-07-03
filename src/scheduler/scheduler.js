import { generatePosition, selectFile } from '../utils/audio.js'
import { randomNormal } from '../utils/math.js'
import path from 'path'
import config from '../config.js'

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

function determineSetsToProcess(layerData, currentSetIndex) {
  const allSetKeys = Object.keys(layerData.sets)
  if (!allSetKeys || allSetKeys.length === 0) return []

  if (layerData.cycleThrough === 'sets') {
    if (allSetKeys.length > 0) {
      return [allSetKeys[currentSetIndex % allSetKeys.length]]
    }
    return []
  }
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
  layerNextEventTimes
) {
  const events = []
  let setToggled = false

  const setsToProcess = determineSetsToProcess(layerData, setIndex)
  const subBlockEnd = subBlockStartTime + config.scheduleGranularity

  for (const setName of setsToProcess) {
    if (
      !validFiles[setName] ||
      validFiles[setName].length === 0 ||
      !durations[setName]
    ) {
      continue
    }

    const position =
      layerData.directionality === 'unique'
        ? generatePosition()
        : sharedPosition ?? {}

    let currentFileCycleGlobalIndex = 0
    if (layerData.cycleThrough === 'files') {
      currentFileCycleGlobalIndex = setIndex
    }

    const bufferTrackerKey =
      layerData.cycleThrough === 'sets' || layerData.cycleThrough === 'files'
        ? '_layerCycle'
        : setName
    if (!layerNextEventTimes[layerName]) layerNextEventTimes[layerName] = {}
    if (layerNextEventTimes[layerName][bufferTrackerKey] === undefined) {
      layerNextEventTimes[layerName][bufferTrackerKey] = 0
    }
    let referenceTime = layerNextEventTimes[layerName][bufferTrackerKey]

    const freqRate = directSetFrequencies ? directSetFrequencies[setName] : 0
    if (freqRate <= 0) continue

    const frequencyValue = 1.0 / freqRate
    const varianceValue = layerData.variance || 0
    let jitter = randomNormal() * varianceValue * frequencyValue
    let interval = frequencyValue + jitter
    interval = Math.max(0.001, interval)

    let nextTime = referenceTime
    while (nextTime < subBlockEnd && nextTime < config.duration) {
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

      if (selectedFileDetails && nextTime < config.duration) {
        const eventPosition =
          layerData.directionality === 'unique' && !layerData.bufferBetweenSounds
            ? generatePosition()
            : position
        const event = createAudioEvent(
          selectedFileDetails.path,
          selectedFileDetails.name,
          nextTime,
          selectedFileDetails.duration,
          volume,
          layerName,
          setName,
          eventPosition,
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

        if (!layerLastScheduledEventStartTimes[layerName]) {
          layerLastScheduledEventStartTimes[layerName] = {}
        }
        layerLastScheduledEventStartTimes[layerName][setName] = nextTime

        referenceTime = layerData.bufferBetweenSounds
          ? nextTime + selectedFileDetails.duration + interval
          : nextTime + interval
        layerNextEventTimes[layerName][bufferTrackerKey] = referenceTime

        if (layerData.cycleThrough === 'sets') {
          setToggled = true
          break
        }
      }

      jitter = randomNormal() * varianceValue * frequencyValue
      interval = frequencyValue + jitter
      interval = Math.max(0.001, interval)
      nextTime += interval
    }

    layerNextEventTimes[layerName][bufferTrackerKey] = referenceTime
  }

  return { events, setToggled }
}