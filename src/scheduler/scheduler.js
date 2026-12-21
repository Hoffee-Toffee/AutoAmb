import { generatePosition, selectFile } from '../utils/audio.js'
import { getInterpolatedLayerData, inStage, setSetting, stageIndex, weightAt } from '../utils/intensity.js'
import { random } from '../utils/rng.js'
import { autoCrossfade, crossfadeSeconds } from '../utils/quiet.js'
import path from 'path'
import { sourceFor } from '../utils/fixes.js'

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
  fileOffset = 0,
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
  // Seconds into the file where this sound starts (startAt 'anywhere');
  // duration is what plays from there.
  if (fileOffset > 0) event.fileOffset = fileOffset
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
  fileWeights = null,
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
          fileWeights,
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
 * nearest point at or below it that defines one, so points act as thresholds
 * (a set switches on exactly at the point that turns it on) and carry forward
 * (E1); default 1. A set at weight 0 is switched off, so a layer can move
 * between sets as intensity changes (e.g. calm breaths giving way to heavy
 * ones, then asphyxiation).
 */
export function setWeight(layerData, setName, intensity) {
  return weightAt(layerData, setName, intensity)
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

  if (layerData.cycleMode === 'sets') {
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

/**
 * The sound events for one layer and block (generateTimelineEventsInner), each playing a file's fixed copy when the
 * file has fixes (src/utils/fixes.js) and the copy is built.
 */
export function generateTimelineEvents(...args) {
  const r = generateTimelineEventsInner(...args)
  const config = args[13]
  if (config?.fixes && config.audioDir && r?.events) {
    for (const e of r.events) {
      const rel = path.relative(config.audioDir, e.file).split(path.sep).join('/')
      e.file = sourceFor(e.file, rel, config)
    }
  }
  return r
}

function generateTimelineEventsInner(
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
      intensityAt,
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
        warnOnce(`${layerName}/${currentSet}/empty`, `No valid files or duration data for set ${currentSet} in layer ${layerName}.`)
        break
      }

      const {
        variance: setVariance,
        pitchSpeedRange,
        directionality,
      } = getInterpolatedLayerData(layerData, intensity, currentSet)

      const selectedFileDetails = joinPart(
        selectAndPrepareFile(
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
          layerData.fileWeights?.[currentSet],
        ),
        layerData,
        currentSet,
        nextEventTime,
        config,
        lastEventEndTimes[layerName],
        'joined',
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

      const position = positionFor(directionality, sharedPosition, lastEventEndTimes[layerName])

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
        selectedFileDetails.fileOffset,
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

      // burst: the rest of the run (spacing to the next set still counts
      // from the run's start, as spacing from a sound's start does).
      const burst = layerData[`${currentSet}_burst`] ?? layerData.burst
      if (burst) {
        const [c0, c1] = burst.count
        const [g0, g1] = burst.gap
        const n = Math.round(c0) + Math.floor(random() * (Math.round(c1) - Math.round(c0) + 1))
        let t = nextEventTime
        for (let k = 1; k < n; k++) {
          t += g0 + random() * (g1 - g0)
          const next = selectAndPrepareFile(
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
            layerData.fileWeights?.[currentSet],
          )
          if (!next || t + next.duration > config.duration) break
          const vols = calculateDynamicVolumes(t, next.duration, layerName, currentSet, layerData, config, intensityAt)
          events.push(
            createAudioEvent(next.path, next.name, t, next.duration, vols.startVolume, vols.endVolume, layerName, currentSet, PER_SOUND.has(directionality) ? positionFor(directionality, sharedPosition, lastEventEndTimes[layerName]) : position, pitchSpeedRange),
          )
          lastPlayedFiles[currentSet] = next.name
          const ci = Math.floor(t / config.chunkDuration)
          if (chunkCounts?.[layerName] && ci < chunkCounts[layerName].length) chunkCounts[layerName][ci]++
        }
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
        warnOnce(`${layerName}/${setName}/empty`, `No valid files or duration data for set ${setName} in layer ${layerName}. Skipping.`)
        continue
      }

      const {
        variance: setVariance,
        frequency: frequencyValue,
        pitchSpeedRange,
        directionality,
      } = getInterpolatedLayerData(layerData, intensity, setName)

      // Spots drawn per sound by the newer modes are drawn when a sound starts
      // (this runs every sub-block); the older modes keep their draws here.
      const position = PER_SOUND.has(directionality) ? undefined : positionFor(directionality, sharedPosition, lastEventEndTimes[layerName])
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
          layerData.fileWeights?.[setName],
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
            position ?? positionFor(directionality, sharedPosition, lastEventEndTimes[layerName]),
            pitchSpeedRange,
            details.fileOffset,
          ),
        )
        lastPlayedFiles[setName] = details.name
        const chunkIndex = Math.floor(startTime / config.chunkDuration)
        if (chunkCounts?.[layerName] && chunkIndex < chunkCounts[layerName].length) {
          chunkCounts[layerName][chunkIndex]++
        }
        if (layerData.cycleMode === 'sets' || layerData.cycleMode === 'files') {
          setToggled = true
        }
      }

      // burst: one trigger plays a quick run of sounds (count and
      // start-to-start gap rolled per run). Returns when the run's last sound
      // ends, so spacing from the end (buffered) counts the silence after the
      // whole run; spacing from the start counts from the run's first sound.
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

      if (setSetting(layerData, setName, 'bufferBetweenSounds')) {
        // Buffered: `frequency` sets the silence after the previous sound
        // ends (1 / frequency seconds, 0 = gapless), plus 0..variance jitter.
        // Together (the default): every set runs on its own clock at the same
        // time (e.g. distant and near versions of a bed, each with its own
        // volume curve, so intensity crossfades between them mid-loop). In
        // turn / files in turn: one shared clock.
        const bufferTrackerKey =
          layerData.cycleMode === 'sets' || layerData.cycleMode === 'files' ? '_layerCycle' : setName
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
            : crossfadeFor(layerData, state[`${bufferTrackerKey}:lastDuration`], setName, state[`${bufferTrackerKey}:lastAuto`])
          state[pendingKey] =
            lastEnd - overlap + Math.max(0, gap + random() * setVariance)
        }

        const startTime = state[pendingKey]
        if (startTime < subBlockEnd && startTime < config.duration) {
          const details = joinPart(selectFor(), layerData, setName, startTime, config, state, `${bufferTrackerKey}:joined`)
          if (details) {
            state[bufferTrackerKey] = play(startTime, details)
            state[`${bufferTrackerKey}:lastDuration`] = details.duration
            // crossfade "auto": the next sound overlaps this file by its own fades.
            if (layerData.fileFades) state[`${bufferTrackerKey}:lastAuto`] = autoCrossfade(layerData.fileFades[setName]?.[details.indexInSet])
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
          const details = joinPart(selectFor(), layerData, setName, next, config, state, `${setName}:joined`)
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
  name.slice(name.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '').replace(/^\d+\.\s*/, '').replace(/\d+(?=\D*$)/, '')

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
 *
 * A stem a little shorter than the longest (up to STEM_STRETCH of it) plays
 * that much slower (event.speed), so every stem ends together and each one's
 * loop point meets its own start. Uploads of one piece's stems often loop a
 * few tens of ms apart; restarting them together otherwise jumps the shorter
 * ones back by that much at every join. 0.5% slower is under 9 cents.
 */
export const STEM_STRETCH = 0.005
/** The rate a slowed stem is resampled at (chunkProcessor): its speed is a whole number of Hz of it, so a 4 min stem lands within 0.7 ms (inside the crossfade). */
export const SPEED_RATE = 176400
/**
 * The speed that makes `length` seconds last `target` (< 1: slower), on whole
 * Hz of SPEED_RATE (the nearest); 1 when it's not a little shorter.
 */
export function stemSpeed(length, target) {
  if (!(length < target - 0.001) || length < target * (1 - STEM_STRETCH)) return 1
  return Math.round((SPEED_RATE * length) / target) / SPEED_RATE
}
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
  intensityAt,
) {
  const events = []
  const allSets = Object.keys(layerData.sets).filter(
    (s) => validFiles[s]?.length > 0 && durations[s]?.length > 0,
  )
  if (allSets.length === 0) {
    warnOnce(`${layerName}/stems`, `No valid stem files for layer ${layerName}`)
    return { events, setToggled: false }
  }

  const subBlockEnd = subBlockStartTime + config.scheduleGranularity
  const isStale = (t) => t < subBlockStartTime - config.scheduleGranularity

  if (state.stemsNextStart === undefined || isStale(state.stemsNextStart)) {
    const fresh =
      state.stemsLastEnd !== undefined && !isStale(state.stemsLastEnd)
    const lastEnd = fresh ? state.stemsLastEnd : subBlockStartTime
    const overlap = fresh ? crossfadeFor(layerData, state.stemsLastDuration, undefined, state.stemsLastAuto) : 0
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
  // Stages: this round plays the stage the layer's intensity has reached as it starts (and the sets in no
  // stage). A round in a new stage starts where switchTo says (after a loop cut short at a split point, see below).
  const levelAt = (t) => (layerData.stageLevels && intensityAt ? intensityAt(layerName, t) : null)
  const level = levelAt(startTime)
  const stage = stageIndex(layerData, level)
  const switched = stage >= 0 && state.stemsStage !== undefined && state.stemsStage !== stage
  const switchedAt = state.stemsSwitchPos
  delete state.stemsSwitchPos
  state.stemsStage = stage
  const setNames = level == null ? allSets : allSets.filter((s) => inStage(layerData, s, level))
  if (setNames.length === 0) {
    state.stemsLastEnd = startTime + config.scheduleGranularity
    state.stemsLastDuration = 0
    delete state.stemsNextStart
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
      layerData.fileWeights?.[lead],
    )
    pieceIndex = Math.max(0, validFiles[lead].indexOf(leadFile))
    state.pieceIndex = pieceIndex
  }
  const piece = pieceKey(validFiles[lead][pieceIndex % validFiles[lead].length])

  // One spot for the whole piece; a stem set with its own position (set
  // value or point keys) gets its own spot. No pitch: it would break alignment.
  const { directionality } = getInterpolatedLayerData(layerData, intensity)
  const piecePosition = positionFor(directionality, sharedPosition, state)
  const ownPosition = (s) =>
    layerData[`${s}_directionality`] !== undefined ||
    Object.values(layerData.intensity ?? {}).some((lv) => lv?.[`${s}_directionality`] !== undefined)

  // startAt 'anywhere': the piece's first play joins part-way, every stem at
  // the same point (measured on the longest stem), so they stay aligned.
  // Stems of a piece share its name (bar a number). When every set holds just
  // one file, they are one piece whatever their names (e.g. "… Ambient Core 1"
  // and "… Chase Buildup").
  const single = setNames.every((s) => validFiles[s].length === 1)
  const stemsOf = setNames
    .map((s) => [s, single ? 0 : validFiles[s].findIndex((f) => pieceKey(f) === piece)])
    .filter(([, i]) => i >= 0)
  const pieceLength = Math.max(...stemsOf.map(([s, i]) => durations[s][i]))
  // A new stage starts from its start, its first split point, or (same) as far in as the last stage had got.
  // Split points: the first of the round's files that has them, a set of this stage before one in every stage.
  const pointsOf = ([s, i]) => layerData.filePoints?.[s]?.[i] ?? []
  const withPoints = stemsOf.filter((x) => pointsOf(x).length)
  const staged = withPoints.find(([s]) => Object.values(layerData.stageLevels ?? {}).some((lv) => lv[`${s}_volume`] !== undefined))
  const leadPoints = staged || withPoints[0] ? pointsOf(staged ?? withPoints[0]) : []
  const entry = () => {
    const to = layerData.switchTo ?? 'start'
    if (to === 'point') return leadPoints[0] ?? 0
    if (to === 'same' && switchedAt !== undefined) return Math.max(0, switchedAt - crossfadeFor(layerData, state.stemsLastDuration, undefined, state.stemsLastAuto))
    return 0
  }
  const skip = switched
    ? Math.min(entry(), Math.max(0, pieceLength - 1))
    : joinPart({ name: piece, duration: pieceLength }, layerData, undefined, startTime, config, state, 'stemsJoined').fileOffset ?? 0

  let longest = 0
  for (const [setName, i] of stemsOf) {
    if (durations[setName][i] - skip <= 0) continue
    const position = ownPosition(setName)
      ? positionFor(getInterpolatedLayerData(layerData, intensity, setName).directionality, sharedPosition, ((state.ownSides ??= {})[setName] ??= {}))
      : piecePosition
    const fileName = validFiles[setName][i]
    const speed = stemSpeed(durations[setName][i], pieceLength)
    const duration = durations[setName][i] / speed - skip
    playCounts[setName][i] = (playCounts[setName][i] || 0) + 1
    lastPlayedFiles[setName] = fileName
    if (duration > longest && layerData.fileFades) state.stemsLastAuto = autoCrossfade(layerData.fileFades[setName]?.[i])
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
        skip * speed, // in the file
      ),
    )
    if (speed !== 1) events.at(-1).speed = speed
  }

  // switchAt 'point': the loop ends at the first of the lead file's split points where the stage has
  // changed; the next round starts the new stage there (its start, first point, or the same place).
  if (layerData.switchAt === 'point' && stage >= 0) {
    for (const p of leadPoints) {
      if (p <= skip + 0.5 || p - skip >= longest) continue
      if (stageIndex(layerData, levelAt(startTime + (p - skip))) === stage) continue
      longest = p - skip
      for (const e of events) e.duration = Math.min(e.duration, longest)
      state.stemsSwitchPos = p
      break
    }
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
 * startAt 'anywhere': the first sound on a clock (each appearance, each
 * always-on epoch) joins its file part-way, at the point the file has reached
 * on the shared clock (config.joinAt); later sounds on that clock play from
 * the start, so loops still loop. `store[key]` marks the clock as joined.
 */
function joinPart(details, layerData, setName, startTime, config, store, key) {
  if (!details || store[key]) return details
  store[key] = true
  if (!config.joinAt || setSetting(layerData, setName, 'startAt') !== 'anywhere') return details
  // A looped file comes round every length − crossfade (back-to-back plays
  // overlap by the crossfade), so join on that period: an epoch that picks
  // the same file lands exactly where the last one's loop has got to.
  const looped = setSetting(layerData, setName, 'bufferBetweenSounds')
  const overlap = looped ? Math.min(crossfadeSeconds(layerData, setName, details.indexInSet) ?? 0, details.duration / 2) : 0
  const skip = config.joinAt(details.name, details.duration, startTime, details.duration - overlap)
  return skip > 0 ? { ...details, duration: details.duration - skip, fileOffset: skip } : details
}

/**
 * Where a sound sits: a new spot ('unique', per sound), the appearance's spot
 * ('shared'), the centre ('none'), a fixed pan (a number, -1 left to 1
 * right), a new spot near the middle ('near'), or alternating sides
 * ('alternate': a random side first each appearance, then the other side for
 * each sound; `store` is the clock's state, which keeps the side). A set or
 * point can differ from its layer.
 */
export const NEAR_CENTRE = 0.25
const PER_SOUND = new Set(['near', 'alternate'])
function positionFor(directionality, sharedPosition, store) {
  if (typeof directionality === 'number') return { pan: Math.max(-1, Math.min(1, directionality)) }
  if (directionality === 'unique') return generatePosition()
  if (directionality === 'shared') return sharedPosition ?? {}
  if (directionality === 'near') return { pan: (random() * 2 - 1) * NEAR_CENTRE }
  if (directionality === 'alternate') {
    const first = random() < 0.5 ? -1 : 1
    const side = store ? (store.side = store.side === undefined ? first : -store.side) : first
    return { pan: side * (0.3 + random() * 0.6) }
  }
  return {}
}

/**
 * Seconds the next sound overlaps the previous one (`crossfade` layer
 * option), capped at half the previous sound so overlaps never stack.
 * buildTimeline gives crossfading layers matching fade-in/out by default.
 * "auto": the previous file's own head + tail (`previousAuto`).
 */
function crossfadeFor(layerData, previousDuration, setName, previousAuto) {
  let crossfade = setSetting(layerData, setName, 'crossfade') ?? 0
  if (crossfade === 'auto') crossfade = previousAuto ?? 0
  if (!(crossfade > 0) || !(previousDuration > 0)) return 0
  return Math.min(crossfade, previousDuration / 2)
}
