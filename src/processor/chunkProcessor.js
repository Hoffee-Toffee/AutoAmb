import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { getAudioDuration, getAudioChannels } from '../utils/audio.js'
import { distanceFilters } from './distance.js'
import { processAudioChunk as processAudioChunkCli } from '../utils/ffmpeg.js'
import { BYTES_PER_SAMPLE, MIN_SECONDS, build, cacheKey, entry, lookup } from './decodeCache.js'
import { SPEED_RATE } from '../scheduler/scheduler.js'
import { evictSometimes, gainFunction, mix, readFrames, renderSources, writeWav } from './nodeMixer.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const defaultOutputDir = path.join(__dirname, '../../out')

// Rendering runs at 44.1 kHz. Times are converted to exact sample counts:
// at absolute (UTC) timestamps, seconds-based filter options can round a
// sound a sample early or late, which breaks sample-exact resumes.
const SAMPLE_RATE = 44100
const samples = (seconds) => Math.max(0, Math.round(seconds * SAMPLE_RATE))
const FRAME = 441 // 10 ms: the volume envelope's step (see below)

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

/**
 * Sample-accurate fade filters for an event, placed on the source file's own
 * timeline (before any carry-over trim), so a fade lands correctly however
 * the event is split across chunks. Not done in the volume expression: FFmpeg
 * evaluates that once per audio frame (~23 ms), which turns short fades into
 * hard gain steps.
 */
export function fadeFilters(event, duration) {
  const parts = []
  const fadeIn = Math.min(event.fadeIn ?? 0, duration)
  const fadeOut = Math.min(event.fadeOut ?? 0, duration)
  if (fadeIn > 0) parts.push(`afade=t=in:start_sample=0:nb_samples=${samples(fadeIn)}`)
  if (fadeOut > 0) {
    parts.push(
      `afade=t=out:start_sample=${samples(duration - fadeOut)}:nb_samples=${samples(fadeOut)}`,
    )
  }
  return parts.join(',')
}

/**
 * FFmpeg volume expression for one event within a chunk (t = chunk time).
 *
 * With a volumeEnvelope ([{ time, volume }] in timeline seconds) the result
 * is piecewise linear: v0 + Σ (v[i+1] - v[i]) · clip((t - t[i]) / (t[i+1] - t[i]), 0, 1),
 * keeping only the segments that overlap this chunk. Without one, it is a
 * single ramp from startVolume to endVolume over the remaining length.
 */
export function volumeExpression(
  event,
  chunkStartTime,
  chunkDuration,
  t_start,
  remaining,
) {
  const n = (x) => x.toFixed(4)
  const env = event.volumeEnvelope
  if (!env || env.length < 2) {
    const span = Math.max(0.001, remaining)
    const vs = event.startVolume
    const ve = event.endVolume
    return `${n(vs)}+(${n(ve - vs)})*clip((t-${n(t_start)})/${n(span)},0,1)`
  }

  const pts = env.map((p) => ({ t: p.time - chunkStartTime, v: p.volume }))
  const segments = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    if (b.t > 0 && a.t < chunkDuration && b.t > a.t) segments.push([a, b])
  }
  if (segments.length === 0) {
    // Entirely before or after this chunk: hold the nearest end value.
    return n(pts[0].t >= chunkDuration ? pts[0].v : pts.at(-1).v)
  }
  const terms = segments
    .filter(([a, b]) => b.v !== a.v)
    .map(
      ([a, b]) =>
        // A step at least 0.1 ms long: two points closer than the 4 decimals written
        // (e.g. a cut's fade start and a stinger's duck) would divide by 0 (NaN samples).
        `(${n(b.v - a.v)})*clip((t-${n(a.t)})/${n(Math.max(1e-4, b.t - a.t))},0,1)`,
    )
  return [n(segments[0][0].v), ...terms].join('+')
}

/** Whether a volume expression is a constant (no `t`), and its value. */
const constantOf = (expr) => (/^[0-9.]+$/.test(expr) ? Number(expr) : null)

/**
 * Whether an event is silent for the whole chunk (its volume expression is a
 * constant 0, as rendered): such a sound adds exactly nothing, so it's left out.
 */
export function silentInChunk(event, chunkStartTime, chunkDuration) {
  const duration = event.duration
  if (duration == null) return false
  const delay = event.isCarryOver ? 0 : event.start - chunkStartTime
  const remaining = Math.max(0, duration - (event.offset || 0))
  const t_start = event.isCarryOver ? 0 : delay
  return constantOf(volumeExpression(event, chunkStartTime, chunkDuration, t_start, remaining)) === 0
}

/**
 * A sound's source chain: everything before the resume trim, on input
 * `${index}:a`. It runs on the whole sound from its first sample, identically
 * in every chunk. That makes a sound resumed mid-way (stateless chunks,
 * restarts) sample-identical to a continuous render: resampling and
 * pitch/tempo processing depend on where they start. It is also what the
 * decode cache stores (decodeCache.js). Returns { parts, label }.
 */
export function sourceChain(event, duration, channels, index) {
  const parts = []
  let label = `${index}:a`
  let preprocessFilter = ''
  if (channels === 'quad') {
    preprocessFilter = `pan=stereo|c0=c0+c2|c1=c1+c3[a${index}_pre]`
  } else if (channels !== 'stereo') {
    preprocessFilter = `aformat=channel_layouts=stereo[a${index}_pre]`
  }
  // A known rate first (sources may be 48 kHz; asetrate assumes 44.1k).
  // Then shape: end at the event's duration (sounds can be cut short,
  // e.g. at a constant layer's epoch handover), then fades. A sound that
  // joins its file part-way (startAt 'anywhere') starts fileOffset
  // seconds in, and is shaped from there like any sound of its duration.
  // A distant sound (event.distance, see distance.js) is filtered before
  // the fades, so its echo ends inside the sound's own fade-out.
  // A stem slowed to end with the others (event.speed, see scheduler.js
  // stemSpeed) is slowed after the join point (in the file) and before the
  // cut (in the sound's own time).
  const far = distanceFilters(event.distance, `a${index}_cut`, `a${index}_far`, `a${index}_dist`)
  const cut = [
    'aresample=44100',
    event.fileOffset > 0 ? `atrim=start_sample=${samples(event.fileOffset)},asetpts=PTS-STARTPTS` : '',
    event.speed > 0 && event.speed !== 1 ? `aresample=${SPEED_RATE},asetrate=${Math.round(SPEED_RATE * event.speed)},aresample=44100` : '',
    `atrim=end_sample=${samples(duration)}`,
  ].filter(Boolean)
  const fades = fadeFilters(event, duration)
  if (far.length) {
    parts.push(`[${label}]${cut.join(',')}[a${index}_cut]`, ...far)
    parts.push(`[a${index}_far]${fades || 'anull'}[a${index}_fade]`)
  } else {
    parts.push(`[${label}]${[...cut, fades].filter(Boolean).join(',')}[a${index}_fade]`)
  }
  label = `a${index}_fade`
  if (preprocessFilter) {
    parts.push(`[${label}]${preprocessFilter}`)
    label = `a${index}_pre`
  }
  parts.push(`[${label}]aformat=channel_layouts=stereo[a${index}_fmt]`)
  label = `a${index}_fmt`
  // Pitch before the delay so the delay is not stretched.
  if (event.pitchSpeedFactor && event.pitchSpeedFactor !== 1) {
    const f = event.pitchSpeedFactor
    parts.push(`[${label}]asetrate=${Math.round(44100 * f)},aresample=44100,atempo=${(1 / f).toFixed(6)}[a${index}_pitch]`)
    label = `a${index}_pitch`
  }
  return { parts, label }
}

export async function generateFilterComplex(
  allEvents,
  chunkStartTime,
  config,
  chunkIndex,
  actualChunkDuration,
  cached = null,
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
        distance: event.distance,
        offset: event.offset || 0,
        duration,
        processingTime: Date.now() - processingStartTime,
      })

      const channels = await getAudioChannels(event.file)
      // Balance law: centre (0) leaves both channels at unity, so panned and
      // unpanned events are equally loud; ±1 silences the opposite side.
      const leftGain = event.pan !== undefined ? Math.min(1, 1 - event.pan) : 1
      const rightGain = event.pan !== undefined ? Math.min(1, 1 + event.pan) : 1
      const panFilter =
        event.pan !== undefined
          ? `pan=stereo|c0=${leftGain.toFixed(3)}*c0|c1=${rightGain.toFixed(
              3,
            )}*c1[a${index}_pan]`
          : ''
      // The whole delay goes before the volume. (Splitting it so the volume
      // skips the leading silence, frames kept on the grid, broke chunked ==
      // continuous in tests/render: left out.)
      const delaySamples = samples(delay)
      // eval=frame is required: FFmpeg's default (once) evaluates at init
      // where t is NaN, which silently ignored every per-event volume.
      const expr = volumeExpression(event, chunkStartTime, actualChunkDuration, t_start, remaining)
      // A constant volume needs no framing (the same gain on every sample).
      // Timestamps restamped from the sample count first: after resampling
      // (a 24 kHz source, say) a frame's pts can be a sample off, and the
      // envelope would be read at the wrong moment (nodeMixer.js reads it
      // at the exact one).
      const volumeFilter = constantOf(expr) !== null ? `volume=${expr}` : `asetpts=N/SR/TB,asetnsamples=n=${FRAME}:p=0,volume='${expr}':eval=frame`

      const chainParts = []
      let currentInputLabel = `${index}:a`
      const fromCache = cached?.get(event)
      if (!fromCache) {
        const src = sourceChain(event, duration, channels, index)
        chainParts.push(...src.parts)
        currentInputLabel = src.label
        // Resume by decoding and trimming, not input seeking: `-ss` can land
        // off by a frame or more on MP3/OGG, which would pull aligned stems
        // apart. (A cached sound is read from the exact sample instead.)
        if (event.offset) {
          chainParts.push(
            `[${currentInputLabel}]atrim=start_sample=${samples(event.offset)},asetpts=PTS-STARTPTS[a${index}_trim]`,
          )
          currentInputLabel = `a${index}_trim`
        }
      }

      chainParts.push(`[${currentInputLabel}]adelay=${delaySamples}S|${delaySamples}S[a${index}_delay]`)
      currentInputLabel = `a${index}_delay`

      if (panFilter) {
        chainParts.push(`[${currentInputLabel}]${panFilter}`)
        currentInputLabel = `a${index}_pan`
      }

      // 10 ms frames: the volume expression updates once per frame, and with
      // chunk starts on a 10 ms grid every render steps the gain at the same
      // absolute moments (and more smoothly than the default ~23 ms).
      // No padding per sound: the mix is padded once (an input that has ended
      // adds nothing, as its padding did).
      chainParts.push(`[${currentInputLabel}]${volumeFilter}[a${index}]`)

      return chainParts.filter(Boolean).join(';')
    }),
  )

  const filterChainString = filters.join(';')
  const mixInputs = eventTimes.map((_, index) => `[a${index}]`).join('')
  const mixFilter = `${mixInputs}amix=inputs=${eventTimes.length}:duration=longest:normalize=0[amixed]`
  // Padded to the chunk, and cut there to the sample (the inputs no longer all come in 10 ms frames).
  const finalVolumeFilter = `[amixed]volume=${config.config.volume},apad=whole_len=${samples(actualChunkDuration)},atrim=end_sample=${samples(actualChunkDuration)}[a]`

  const fullFilterComplex = [filterChainString, mixFilter, finalVolumeFilter]
    .filter(Boolean)
    .join(';')
  return {
    filterComplexString: fullFilterComplex,
    eventTimes,
    timelineLogEntries,
  }
}

/**
 * The chunk mixed in Node (nodeMixer.js): each sound's source comes from the
 * decode cache (rendered into it in one FFmpeg run when missing; without a
 * cache, just the slice this chunk needs), then delay, pan, volume and the sum
 * are done here. Writes the same WAV the FFmpeg graph would.
 */
async function mixInNode(events, chunkStartTime, chunkDuration, config, tempFile, chunkIndex) {
  const frames = samples(chunkDuration)
  const cache = config.config?.decodeCache
  const cacheDir = cache?.dir ?? null
  const sounds = await Promise.all(
    events.map(async (event) => {
      const duration = event.duration ?? (await getAudioDuration(event.file))
      const channels = await getAudioChannels(event.file)
      const delay = event.isCarryOver ? 0 : event.start - chunkStartTime
      const remaining = Math.max(0, duration - (event.offset || 0))
      const t_start = event.isCarryOver ? 0 : delay
      const expr = volumeExpression(event, chunkStartTime, chunkDuration, t_start, remaining)
      const pan = event.pan !== undefined
        ? [Number(Math.min(1, 1 - event.pan).toFixed(3)), Number(Math.min(1, 1 + event.pan).toFixed(3))]
        : null
      const delayFrames = samples(delay)
      const from = samples(event.offset || 0)
      const need = Math.max(0, frames - delayFrames)
      const key = cacheKey(event.file, sourceChain(event, duration, channels, 0).parts.join(';'))
      return { event, duration, channels, gain: gainFunction(expr), pan, delay: delayFrames, from, need, key }
    }),
  )
  const jobs = []
  const temps = []
  for (const [i, s] of sounds.entries()) {
    if (s.need === 0) continue
    const job = (out, trim) =>
      jobs.push({ file: s.event.file, chainAt: (k) => sourceChain(s.event, s.duration, s.channels, k), out, trim })
    if (cacheDir && (!cache.background || lookup(cacheDir, s.key))) {
      s.src = entry(cacheDir, s.key)
      if (!lookup(cacheDir, s.key) && !jobs.some((j) => j.out === s.src)) job(s.src, null)
    } else {
      // Not cached, and someone is waiting (the Studio, cache.background): just the slice this chunk
      // needs now; the whole decoded copy is made in the background for the chunks after.
      if (cacheDir) {
        const { parts, label } = sourceChain(s.event, s.duration, s.channels, 0)
        build(cacheDir, s.key, s.event.file, parts.join(';'), label, { maxBytes: (cache.mb ?? 4096) * 2 ** 20 })
      }
      s.src = path.join(path.dirname(tempFile), `src_${process.pid}_${chunkIndex}_${i}.f32`)
      s.at = 0
      temps.push(s.src)
      job(s.src, [s.from, s.from + s.need])
    }
  }
  if (cacheDir) await fs.mkdir(cacheDir, { recursive: true })
  try {
    await renderSources(jobs)
    const read = (s) => (s.need ? readFrames(s.src, s.at ?? s.from, s.need) : new Float32Array(0))
    const gone = []
    for (const s of sounds) {
      try {
        s.pcm = await read(s)
      } catch (err) {
        // The decode cache evicted it (another chunk or stream keeping it under its size) between the
        // lookup and this read: render it again.
        if (err.code !== 'ENOENT' || !cacheDir) throw err
        gone.push(s)
      }
    }
    if (gone.length) {
      await renderSources(gone.map((s) => ({ file: s.event.file, chainAt: (k) => sourceChain(s.event, s.duration, s.channels, k), out: s.src, trim: null })))
      for (const s of gone) s.pcm = await read(s)
    }
  } finally {
    await Promise.all(temps.map((f) => fs.rm(f, { force: true })))
  }
  await writeWav(tempFile, mix(sounds, frames, config.config.volume ?? 1))
  if (cacheDir && jobs.length) await evictSometimes(cacheDir, (cache.mb ?? 4096) * 2 ** 20)
  // The timeline log (src/cli.js), as generateFilterComplex gives it.
  return sounds.map(({ event, duration, delay }) => ({
    chunk: chunkIndex, startTime: event.start, volume: `${event.startVolume} to ${event.endVolume}`, filename: event.filename,
    playCount: event.playCount, delay: (delay / SAMPLE_RATE) * 1000, set: event.set, layer: event.layer, pan: event.pan,
    dist: event.dist, distance: event.distance, offset: event.offset || 0, duration, processingTime: 0,
  }))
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
      }
      // Sounds silent for the whole chunk add nothing: left out of the render.
      const audible = allEvents.filter((e) => !silentInChunk(e, chunkStartTime, actualChunkDuration))
      if ((config.config?.mixer ?? 'node') === 'node') {
        const timelineLog = await mixInNode(audible, chunkStartTime, actualChunkDuration, config, tempFile, chunkIndex)
        return { tempFile, timelineLog, nextChunkEvents }
      }
      // Resumed sounds read from the decode cache when it has them; sounds
      // that carry on into the next chunk are put in it, in the background.
      const cache = config.config?.decodeCache
      const cached = new Map()
      if (cache?.dir) {
        const keyOf = async (e) => {
          const duration = e.duration ?? (await getAudioDuration(e.file))
          const { parts, label } = sourceChain(e, duration, await getAudioChannels(e.file), 0)
          const chain = parts.join(';')
          return { key: cacheKey(e.file, chain), chain, label, duration }
        }
        for (const e of audible) {
          if (!(e.offset > 0)) continue
          const { key } = await keyOf(e)
          const f = lookup(cache.dir, key)
          if (f) cached.set(e, f)
        }
        for (const e of nextChunkEvents) {
          const k = await keyOf(e)
          if (k.duration < (cache.minSeconds ?? MIN_SECONDS)) continue
          build(cache.dir, k.key, e.file, k.chain, k.label, { maxBytes: (cache.mb ?? 4096) * 2 ** 20 })
        }
      }
      for (const event of audible) {
        const f = cached.get(event)
        inputs.push(f
          ? { path: f, options: ['-f', 'f32le', '-ar', '44100', '-ch_layout', 'stereo', '-skip_initial_bytes', String(samples(event.offset) * BYTES_PER_SAMPLE)] }
          : { path: event.file, options: [] })
      }

      const { filterComplexString, eventTimes, timelineLogEntries } =
        await generateFilterComplex(
          audible,
          chunkStartTime,
          config,
          chunkIndex,
          actualChunkDuration,
          cached,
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
          ['-ar', '44100', '-ac', '2', '-c:a', 'pcm_f32le'],
        )
      } else {
        await processAudioChunkCli(
          inputs,
          tempFile,
          filterComplexString,
          actualChunkDuration,
          ['-guess_layout_max', '0'],
          ['-map', '[a]', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_f32le'],
        )
      }

      return { tempFile, timelineLog: finalTimelineLog, nextChunkEvents }
    } else {
      const silentInput = [
        { path: 'anullsrc=r=44100:cl=stereo', options: ['-f', 'lavfi'] },
      ]
      await processAudioChunkCli(
        silentInput,
        tempFile,
        null,
        actualChunkDuration,
        [],
        ['-ar', '44100', '-ac', '2', '-c:a', 'pcm_f32le'],
      )
      return { tempFile, timelineLog: [], nextChunkEvents: [] }
    }
  } catch (error) {
    console.error(`Error processing chunk ${chunkIndex}: ${error.message}`)
    throw error
  }
}
