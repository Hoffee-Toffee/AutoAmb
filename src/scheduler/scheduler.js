import { generatePosition, selectFile } from '../utils/audio.js'
import {
  getInterpolatedLayerData,
  getLayerProperty,
  interpolateIntensity,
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
  hold = false,
  order = 'weighted',
) {
  // holdFile: keep the file chosen first for the rest of this activation
  // (a room tone, an alarm), instead of picking a new one every time.
  const selectedFileName =
    hold && lastPlayedFileInSet && filesForSet.includes(lastPlayedFileInSet)
      ? lastPlayedFileInSet
      : selectFile(
          filesForSet,
          playCountsForSet,
          lastPlayedFileInSet,
          isFileCyclingMode,
          isFileCyclingMode ? currentFileCycleIndex : 0,
          order,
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

/**
 * A set's weight at an intensity: `<set>_weight` (or `weight`) from the
 * nearest intensity key at or below it, so keys act as thresholds (a set
 * switches on exactly at the key that turns it on); default 1. A set at
 * weight 0 is switched off, so a layer can move between sets as intensity
 * changes (e.g. calm breaths giving way to heavy ones, then asphyxiation).
 */
export function setWeight(layerData, setName, intensity) {
  if (!layerData.intensity) return layerData[`${setName}_weight`] ?? layerData.weight ?? 1
  const { lowerKey } = interpolateIntensity(layerData, intensity)
  const w = getLayerProperty(layerData, lowerKey, setName, 'weight')
  return typeof w === 'number' ? w : 1
}

/**
 * The sets to schedule now, and (when cycling) the index of the one chosen.
 * Cycling skips sets switched off by their weight, so the turn order is kept
 * among the sets that are on.
 */
/**
 * Phases (e.g. ['in', 'out']): sets are named `<tier>_<phase>`, and the
 * phases always follow each other in order, so an inhale is always followed
 * by its exhale. The tier is chosen when a cycle starts (the next tier, in
 * set order, whose first-phase set is on at this intensity) and kept for the
 * rest of the cycle, even if intensity switches that tier off meanwhile.
 * currentSetIndex is one past the set played last (see advanceSet).
 */
function phaseTurn(phases, allSetKeys, currentSetIndex, on) {
  const n = allSetKeys.length
  const split = (name) => {
    const p = phases.find((ph) => name.endsWith(`_${ph}`))
    return p ? { tier: name.slice(0, -(p.length + 1)), phase: phases.indexOf(p) } : { tier: name, phase: -1 }
  }
  const last = split(allSetKeys[(((currentSetIndex - 1) % n) + n) % n])
  // Mid-cycle: the same tier's next phase.
  if (last.phase >= 0 && last.phase < phases.length - 1) {
    const next = `${last.tier}_${phases[last.phase + 1]}`
    const i = allSetKeys.indexOf(next)
    if (i >= 0) return { sets: [next], index: i }
  }
  // A new cycle: the next tier (round robin) whose first phase is on.
  const tiers = [...new Set(allSetKeys.map((s) => split(s).tier))]
  const from = tiers.indexOf(last.tier)
  for (let k = 1; k <= tiers.length; k++) {
    const first = `${tiers[(from + k) % tiers.length]}_${phases[0]}`
    const i = allSetKeys.indexOf(first)
    if (i >= 0 && on(first)) return { sets: [first], index: i }
  }
  return { sets: [], index: currentSetIndex }
}

function determineSetsToProcess(layerData, currentSetIndex, intensity) {
  const allSetKeys = Object.keys(layerData.sets)
  if (!allSetKeys || allSetKeys.length === 0) return { sets: [], index: currentSetIndex }
  const on = (s) => setWeight(layerData, s, intensity) > 0

  if (
    layerData.cycleMode === 'sets' ||
    (layerData.bufferBetweenSounds && !layerData.cycleMode)
  ) {
    if (layerData.phases?.length) return phaseTurn(layerData.phases, allSetKeys, currentSetIndex, on)
    for (let k = 0; k < allSetKeys.length; k++) {
      const i = (currentSetIndex + k) % allSetKeys.length
      if (on(allSetKeys[i])) return { sets: [allSetKeys[i]], index: i }
    }
    return { sets: [], index: currentSetIndex }
  }
  return { sets: allSetKeys.filter(on), index: currentSetIndex }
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
  let setIndexUsed = setIndex

  // isConstant only keeps a layer always active (see director); it is
  // scheduled by the same frequency / buffer / cycleMode rules as any layer.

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
    // No history, or stale after the layer was inactive: start from now (not
    // from t = 0, which at absolute timestamps meant scheduling every event
    // since 1970 in one step).
    let nextEventTime = lastEventEndTimes[layerName].nextEventTime
    if (
      nextEventTime === undefined ||
      nextEventTime < subBlockStartTime - config.scheduleGranularity
    ) {
      nextEventTime = subBlockStartTime
    }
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
        layerData.holdFile,
        layerData.fileOrder ?? config.fileOrder,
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
    const chosen = determineSetsToProcess(layerData, setIndex, intensity)
    const setsToProcess = chosen.sets
    setIndexUsed = chosen.index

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
          layerData.holdFile,
          layerData.fileOrder ?? config.fileOrder,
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

      // burst: one trigger plays a quick run of sounds (count and
      // start-to-start gap rolled per run). Returns when the run's last sound ends.
      const burst = layerData[`${setName}_burst`] ?? layerData.burst
      const play = (startTime, first) => {
        emit(startTime, first)
        let end = startTime + first.duration
        if (!burst) return end
        const [c0, c1] = burst.count
        const [g0, g1] = burst.gap
        const n = Math.round(c0) + Math.floor(random() * (Math.round(c1) - Math.round(c0) + 1))
        let t = startTime
        for (let k = 1; k < n; k++) {
          t += g0 + random() * (g1 - g0)
          const next = selectFor()
          if (!next) break
          emit(t, next)
          end = Math.max(end, t + next.duration)
        }
        return end
      }

      if (layerData.bufferBetweenSounds) {
        // Buffered: `frequency` sets the silence after the previous sound
        // ends (1 / frequency seconds, 0 = gapless), plus 0..variance jitter.
        // cycleMode 'parallel': every set loops on its own at the same time
        // (e.g. distant and near versions of a bed, each with its own volume
        // curve, so intensity crossfades between them mid-loop).
        const bufferTrackerKey =
          layerData.cycleMode !== 'parallel' &&
          (layerData.cycleMode === 'sets' ||
            layerData.cycleMode === 'files' ||
            Object.keys(layerData.sets).length > 1)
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
          const stale = isStale(state[bufferTrackerKey])
          const lastEnd = stale ? subBlockStartTime : state[bufferTrackerKey]
          const gap = frequencyValue > 0 ? 1 / frequencyValue : 0
          // crossfade: overlap the previous sound's tail (only when there is
          // a previous sound still in this run of the layer).
          const overlap = stale
            ? 0
            : crossfadeFor(layerData, state[`${bufferTrackerKey}:lastDuration`])
          state[pendingKey] =
            lastEnd - overlap + Math.max(0, gap + random() * setVariance)
        }

        const startTime = state[pendingKey]
        if (startTime < subBlockEnd && startTime < config.duration) {
          const details = selectFor()
          if (details) {
            state[bufferTrackerKey] = play(startTime, details)
            state[`${bufferTrackerKey}:lastDuration`] = details.duration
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
            play(next, details)
          }
          next += roll()
        }
        state[setName] = next
      }
    }
  }
  return { events, setToggled, setIndex: setIndexUsed }
}

const warned = new Set()
function warnOnce(key, message) {
  if (warned.has(key)) return
  warned.add(key)
  console.warn(message)
}

/**
 * A stem file's piece: its name without the leading track number and the
 * stem number (the last number before the extension), e.g. "41. Ch03 Post Tentacle Attack 02.mp3"
 * and "...Attack 03.mp3" are both "Ch03 Post Tentacle Attack ".
 */
export const pieceKey = (name) =>
  name.replace(/\.[^.]+$/, '').replace(/^\d+\.\s*/, '').replace(/\d+(?=\D*$)/, '')

/**
 * cycleMode 'stems': every set is one part of the same piece (e.g. music
 * layers that build with tension). All sets start at the same instant so they
 * stay aligned; each set's volume follows its own `<set>_volume` keys. The
 * next cycle starts when the longest stem ends, plus the layer's gap
 * (1 / frequency, 0 = gapless) and 0..variance jitter.
 *
 * With several pieces per set, each stem is matched to the lead stem by its
 * piece name (see pieceKey), so stems of different pieces are never mixed: a
 * piece missing a stem plays without it.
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
    const fresh =
      state.stemsLastEnd !== undefined && !isStale(state.stemsLastEnd)
    const lastEnd = fresh ? state.stemsLastEnd : subBlockStartTime
    const overlap = fresh ? crossfadeFor(layerData, state.stemsLastDuration) : 0
    const { frequency = 0, variance = 0 } = getInterpolatedLayerData(
      layerData,
      intensity,
    )
    const gap = frequency > 0 ? 1 / frequency : 0
    state.stemsNextStart =
      lastEnd - overlap + Math.max(0, gap + random() * variance)
  }

  const startTime = state.stemsNextStart
  if (startTime >= subBlockEnd || startTime >= config.duration) {
    return { events, setToggled: false }
  }

  // Pick the piece from the first set, then take the same index in all.
  // With holdFile the piece is picked once and loops for the activation.
  const lead = setNames[0]
  let pieceIndex = layerData.holdFile ? state.pieceIndex : undefined
  if (pieceIndex === undefined) {
    const leadFile = selectFile(
      validFiles[lead],
      playCounts[lead],
      lastPlayedFiles[lead],
      false,
      0,
      layerData.fileOrder ?? config.fileOrder,
    )
    pieceIndex = Math.max(0, validFiles[lead].indexOf(leadFile))
    state.pieceIndex = pieceIndex
  }
  const piece = pieceKey(validFiles[lead][pieceIndex % validFiles[lead].length])

  const { directionality } = getInterpolatedLayerData(layerData, intensity)
  const position =
    directionality === 'unique' ? generatePosition() : (sharedPosition ?? {})

  let longest = 0
  for (const setName of setNames) {
    const i = validFiles[setName].findIndex((f) => pieceKey(f) === piece)
    if (i < 0) continue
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
  state.stemsLastDuration = longest
  delete state.stemsNextStart
  return { events, setToggled: false }
}

/**
 * Seconds the next sound overlaps the previous one (`crossfade` layer
 * option), capped at half the previous sound so overlaps never stack.
 * buildTimeline gives crossfading layers matching fade-in/out by default.
 */
function crossfadeFor(layerData, previousDuration) {
  const crossfade = layerData.crossfade ?? 0
  if (!(crossfade > 0) || !(previousDuration > 0)) return 0
  return Math.min(crossfade, previousDuration / 2)
}
