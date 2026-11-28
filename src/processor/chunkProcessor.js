import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getAudioDuration, getAudioChannels } from '../utils/audio.js'
import { processAudioChunk as processAudioChunkCli } from '../utils/ffmpeg.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const defaultOutputDir = path.join(__dirname, '../../out')

export function resolveOutputDir(config) {
  return config?.outDir ?? defaultOutputDir
}

export async function ensureOutputDir(outputDir = defaultOutputDir) {
  try {
    await fs.mkdir(outputDir, { recursive: true })
  } catch (err) {
    console.error(`Failed to create output directory: ${err.message}`)
    throw err
  }
}

export async function generateFilterComplex(
  allEvents,
  chunkStartTime,
  config,
  chunkIndex,
  actualChunkDuration,
) {
  const eventTimes = []
  const timelineLogEntries = []

  const filters = await Promise.all(
    allEvents.map(async (event, index) => {
      const duration = event.duration ?? (await getAudioDuration(event.file))
      const processingStartTime = Date.now()
      const delay = event.isCarryOver ? 0 : event.start - chunkStartTime

      // A carry-over event resumes `offset` seconds into its file, so only the
      // remainder plays (and ramps) from here.
      const remaining = Math.max(0, duration - (event.offset || 0))
      const t_start = event.isCarryOver ? 0 : delay

      const volume_start = event.startVolume
      const volume_end = event.endVolume

      eventTimes.push(t_start)
      timelineLogEntries.push({
        chunk: chunkIndex,
        startTime: event.start,
        volume: `${volume_start} to ${volume_end}`,
        filename: event.filename,
        playCount: event.playCount,
        delay: delay * 1000,
        set: event.set,
        layer: event.layer,
        pan: event.pan,
        dist: event.dist,
        offset: event.offset || 0,
        duration,
        processingTime: Date.now() - processingStartTime,
      })

      const channels = await getAudioChannels(event.file)
      // Balance law: centre (0) leaves both channels at unity, so panned and
      // unpanned events are equally loud; ±1 silences the opposite side.
      const leftGain = event.pan !== undefined ? Math.min(1, 1 - event.pan) : 1
      const rightGain = event.pan !== undefined ? Math.min(1, 1 + event.pan) : 1
      let preprocessFilter = ''

      if (channels === 'quad') {
        preprocessFilter = `pan=stereo|c0=c0+c2|c1=c1+c3[a${index}_pre]`
      } else if (channels === 'mono') {
        preprocessFilter = `aformat=channel_layouts=stereo[a${index}_pre]`
      } else if (channels !== 'stereo') {
        preprocessFilter = `aformat=channel_layouts=stereo[a${index}_pre]`
      }

      const formatFilter = `aformat=channel_layouts=stereo[a${index}_fmt]`
      const panFilter =
        event.pan !== undefined
          ? `pan=stereo|c0=${leftGain.toFixed(3)}*c0|c1=${rightGain.toFixed(
              3,
            )}*c1[a${index}_pan]`
          : ''
      // Linear ramp over the event's whole remaining length — not clipped to
      // the chunk, or a ramp would hit endVolume at every chunk boundary.
      // eval=frame is required: FFmpeg's default (once) evaluates at init
      // where t is NaN, which silently ignored every per-event volume.
      const ts = t_start.toFixed(3)
      const span = Math.max(0.001, remaining).toFixed(3)
      const vs = volume_start.toFixed(4)
      const ve = volume_end.toFixed(4)
      const volumeFilter = `volume='${vs}+(${ve}-${vs})*clip((t-${ts})/${span},0,1)':eval=frame[a${index}]`
      const formattedDelay = (delay * 1000).toFixed(6)
      const delayFilter = `adelay=${formattedDelay}|${formattedDelay}[a${index}_delay]`
      const padFilter = `apad=whole_dur=${actualChunkDuration.toFixed(6)}[a${index}_pad]`

      let currentInputLabel
      const chainParts = []

      if (preprocessFilter) {
        chainParts.push(`[${index}:a]${preprocessFilter}`)
        currentInputLabel = `a${index}_pre`
      } else {
        currentInputLabel = `${index}:a`
      }

      chainParts.push(`[${currentInputLabel}]${formatFilter}`)
      currentInputLabel = `a${index}_fmt`

      // Pitch before the delay so the delay is not stretched. Resample to a
      // known rate first: asetrate assumes it, and sources may be 48 kHz.
      if (event.pitchSpeedFactor && event.pitchSpeedFactor !== 1) {
        const f = event.pitchSpeedFactor
        chainParts.push(
          `[${currentInputLabel}]aresample=44100,asetrate=${Math.round(44100 * f)},aresample=44100,atempo=${(1 / f).toFixed(6)}[a${index}_pitch]`,
        )
        currentInputLabel = `a${index}_pitch`
      }

      chainParts.push(`[${currentInputLabel}]${delayFilter}`)
      currentInputLabel = `a${index}_delay`

      chainParts.push(`[${currentInputLabel}]${padFilter}`)
      currentInputLabel = `a${index}_pad`

      if (panFilter) {
        chainParts.push(`[${currentInputLabel}]${panFilter}`)
        currentInputLabel = `a${index}_pan`
      }

      chainParts.push(`[${currentInputLabel}]${volumeFilter}`)

      return chainParts.filter(Boolean).join(';')
    }),
  )

  const filterChainString = filters.join(';')
  const mixInputs = eventTimes.map((_, index) => `[a${index}]`).join('')
  const mixFilter = `${mixInputs}amix=inputs=${eventTimes.length}:duration=longest:normalize=0[amixed]`
  const finalVolumeFilter = `[amixed]volume=${config.config.volume}[a]`

  const fullFilterComplex = [filterChainString, mixFilter, finalVolumeFilter]
    .filter(Boolean)
    .join(';')
  return {
    filterComplexString: fullFilterComplex,
    eventTimes,
    timelineLogEntries,
  }
}

export async function processChunk(
  chunkIndex,
  chunkEvents,
  chunkStartTime,
  chunkEndTime,
  carryOverEvents = [],
  config,
) {
  const outputDir = resolveOutputDir(config.config)
  await ensureOutputDir(outputDir)
  const tempFile = path.join(outputDir, `temp_chunk_${chunkIndex}.wav`)
  const actualChunkDuration = chunkEndTime - chunkStartTime
  const nextChunkEvents = []
  const allEvents = [...carryOverEvents, ...chunkEvents]

  try {
    if (allEvents.length > 0) {
      const inputs = []
      let finalTimelineLog = []

      for (const event of allEvents) {
        const duration = event.duration ?? (await getAudioDuration(event.file))
        const offset = event.offset || 0
        const remaining = duration - offset
        const eventEndTime = event.start + remaining

        if (eventEndTime > chunkEndTime) {
          // Seconds of this event played in the current chunk. `start` is the
          // chunk start for carry-overs, so this never re-adds the old offset.
          const playedHere = chunkEndTime - event.start
          // startVolume → endVolume spans the remaining part, so the handoff
          // point is measured against that, not the whole file.
          const progressAtHandoff = remaining > 0 ? playedHere / remaining : 0
          const volumeAtHandoff =
            event.startVolume +
            (event.endVolume - event.startVolume) *
              Math.max(0, Math.min(1, progressAtHandoff))
          nextChunkEvents.push({
            ...event,
            startVolume: volumeAtHandoff,
            offset: offset + playedHere,
            start: chunkEndTime,
            isCarryOver: true,
          })
        }

        const inputEntry = { path: event.file, options: [] }
        if (event.offset) {
          inputEntry.options.push('-ss', event.offset.toFixed(3))
        }
        inputs.push(inputEntry)
      }

      const { filterComplexString, eventTimes, timelineLogEntries } =
        await generateFilterComplex(
          allEvents,
          chunkStartTime,
          config,
          chunkIndex,
          actualChunkDuration,
        )
      finalTimelineLog = timelineLogEntries

      if (!filterComplexString || eventTimes.length === 0) {
        console.log(
          `Generating empty chunk ${chunkIndex} (no valid filterable events)`,
        )
        const silentInput = [
          { path: 'anullsrc=r=44100:cl=stereo', options: ['-f', 'lavfi'] },
        ]
        await processAudioChunkCli(
          silentInput,
          tempFile,
          null,
          actualChunkDuration,
          [],
          ['-ar', '44100', '-ac', '2'],
        )
      } else {
        await processAudioChunkCli(
          inputs,
          tempFile,
          filterComplexString,
          actualChunkDuration,
          ['-guess_layout_max', '0'],
          ['-map', '[a]', '-ar', '44100', '-ac', '2'],
        )
      }

      const stats = await fs.stat(tempFile)
      console.log(
        `Chunk ${chunkIndex} processed: ${tempFile}, size: ${stats.size} bytes`,
      )
      return { tempFile, timelineLog: finalTimelineLog, nextChunkEvents }
    } else {
      console.log(`Generating empty chunk ${chunkIndex} (no initial events)`)
      const silentInput = [
        { path: 'anullsrc=r=44100:cl=stereo', options: ['-f', 'lavfi'] },
      ]
      await processAudioChunkCli(
        silentInput,
        tempFile,
        null,
        actualChunkDuration,
        [],
        ['-ar', '44100', '-ac', '2'],
      )
      const stats = await fs.stat(tempFile)
      console.log(
        `Empty chunk ${chunkIndex} generated: ${tempFile}, size: ${stats.size} bytes`,
      )
      return { tempFile, timelineLog: [], nextChunkEvents: [] }
    }
  } catch (error) {
    console.error(`Error processing chunk ${chunkIndex}: ${error.message}`)
    throw error
  }
}
