/**
 * The live encoder: renders a soundscape chunk by chunk ahead of time and
 * feeds the audio into ONE long-running FFmpeg process, which adds the
 * picture and encodes the stream (RTMP to YouTube, or a file to review).
 *
 *   renderers (N workers) ──► buffer of rendered chunks ──► writer ──► FFmpeg stdin
 *                                                                      (limiter, AAC,
 *                                                                       still image, x264)
 *
 * - Rendering stays stateless: chunk i is (seed, start + i * chunkDuration),
 *   so a restarted stream picks up where the soundscape is "now".
 * - The master limiter runs inside the encoder, so its state carries across
 *   chunk boundaries exactly as it does over a joined file.
 * - Real-time mode paces the audio to the wall clock in small slices, a
 *   little ahead of the encoder, so the encoder never queues much and never
 *   starves. A slice whose chunk isn't rendered by its due time is an
 *   underrun (the stream would stall): counted and reported.
 * - A live stream whose connection drops (the encoder exits after it has been
 *   on air a while) reconnects in the same process: a new encoder within
 *   seconds, the audio that fell due meanwhile skipped, so it carries on in
 *   step with the clock. A stream that never got on air still fails at once.
 */
import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { ffmpegPath } from '../utils/ffmpeg.js'
import { masterFilterArgs } from '../processor/chunkJoiner.js'
import { resolveStartTime } from '../engine/soundscape.js'
import { renderChunk } from '../engine/renderChunk.js'
import { rtmpsTunnel } from './rtmpsTunnel.js'

export const SAMPLE_RATE = 44100
export const CHANNELS = 2
const BYTES_PER_FRAME = 4 * CHANNELS // f32le, stereo
const AUDIO_ONLY = new Set(['.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus'])

/** True for an RTMP(S) URL (a live ingest), false for a file path. */
export const isRtmp = (output) => /^rtmps?:\/\//i.test(output)

/** True for "null": a dry run, encoded and thrown away (FFmpeg's null output), so nothing fills the disk. */
export const isNull = (output) => output === 'null'

/** True for "pipe:<format>": the encoder writes to its stdout. */
export const isPipe = (output) => /^pipe:[a-z0-9]+$/i.test(output)

/** True when the output is audio only (no picture). */
export function isAudioOnly(output) {
  if (isPipe(output)) return true
  return !isRtmp(output) && AUDIO_ONLY.has(path.extname(output).toLowerCase())
}

/**
 * Raw PCM (f32le stereo 44.1 kHz) from a chunk WAV written by the chunk
 * processor. Throws on any other format rather than streaming noise.
 */
export function wavPcm(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV file')
  }
  let pos = 12
  let fmt = null
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4)
    const size = buf.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'fmt ') {
      fmt = {
        tag: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV data before fmt')
      // 3 = IEEE float, 0xFFFE = extensible (FFmpeg uses it for float too)
      const float = fmt.tag === 3 || fmt.tag === 0xfffe
      if (!float || fmt.bits !== 32 || fmt.channels !== CHANNELS || fmt.rate !== SAMPLE_RATE) {
        throw new Error(
          `chunk is ${fmt.bits}-bit tag ${fmt.tag}, ${fmt.channels} ch, ${fmt.rate} Hz; expected 32-bit float stereo 44100 Hz`,
        )
      }
      const end = Math.min(buf.length, body + size)
      return buf.subarray(body, end - ((end - body) % BYTES_PER_FRAME))
    }
    pos = body + size + (size % 2)
  }
  throw new Error('WAV has no data chunk')
}

/**
 * FFmpeg arguments for the encoder. Audio arrives on stdin as raw PCM; the
 * picture (if any) is a short pre-encoded video loop (see visuals.js),
 * repeated and stream-copied, so no video is encoded while streaming.
 */
export function encoderArgs({ output, videoLoop = null, realtime = false, audioBitrate = '192k', limiter, seconds = Infinity, tcUrl = null }) {
  const rtmp = isRtmp(output)
  // "pipe:flac" / "pipe:mp3": write that format to the encoder's stdout
  // (e.g. to serve it over HTTP); audio only.
  const pipeFormat = isPipe(output) ? output.slice(5) : null
  const ext = pipeFormat ? `.${pipeFormat}` : path.extname(output).toLowerCase()
  const video = videoLoop && !isAudioOnly(output)
  const args = ['-hide_banner', '-nostats', '-loglevel', 'warning', '-y']
  args.push('-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', String(CHANNELS), '-i', 'pipe:0')
  if (video) {
    // -re paces the picture to the wall clock; the muxer interleaves audio
    // against it, so the output leaves at real time.
    if (realtime) args.push('-re')
    args.push('-stream_loop', '-1', '-i', videoLoop)
    args.push('-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-shortest', '-max_muxing_queue_size', '4096')
  }
  args.push(...masterFilterArgs({ limiter }))
  if (ext === '.wav') args.push('-c:a', 'pcm_s16le')
  else if (ext === '.flac') args.push('-c:a', 'flac')
  else if (ext === '.mp3') args.push('-c:a', 'libmp3lame', '-b:a', '320k')
  else args.push('-c:a', 'aac', '-b:a', audioBitrate)
  args.push('-ar', String(SAMPLE_RATE), '-ac', String(CHANNELS))
  // -shortest can't cut stream-copied video exactly (it overran by ~7 s), so
  // a finite output gets its exact length too.
  if (Number.isFinite(seconds)) args.push('-t', String(seconds))
  if (pipeFormat) {
    args.push('-f', pipeFormat, 'pipe:1')
    return args
  }
  if (isNull(output)) {
    args.push('-f', 'null', '-')
    return args
  }
  // No -rw_timeout: RTMP also waits on reads from the ingest, which can be quiet for longer than
  // a short limit; it ended a healthy stream after ~45 s (2026-12-09). A dropped connection still
  // ends the encoder (the tunnel closes its side), and the writer then fails with its error.
  if (rtmp) args.push(...(tcUrl ? ['-rtmp_tcurl', tcUrl] : []), '-f', 'flv')
  else if (ext === '.mp4' || ext === '.m4a') args.push('-movflags', '+faststart')
  args.push(output)
  return args
}

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))
/** An encoder up this long (s) had a working connection: if it drops, reconnect rather than fail. */
const ONAIR_S = Number(process.env.AUTOAMB_ONAIR_S ?? 10)
/** A new encoder still running this long (ms) after it starts has connected. */
const RECONNECT_CHECK_MS = 2000

/**
 * Run the stream.
 *
 * @param {object} o
 * @param {object} o.soundscape     from createSoundscape(mainConfig, filesData)
 * @param {object} o.mainConfig     { config, director, layers }
 * @param {string} o.output         rtmp(s):// URL, a file path (.mp4/.mkv/.flv, or audio-only .wav/.mp3/.m4a/.flac),
 *                                  or "null" (a dry run: encoded, then discarded)
 * @param {string} [o.videoLoop]    pre-encoded picture loop (visuals.js buildVideoLoop) (omit for audio only)
 * @param {number} [o.seconds]      how much to stream (default: forever)
 * @param {boolean} [o.realtime]    pace to the wall clock (default: true for RTMP)
 * @param {number} [o.bufferChunks] chunks rendered ahead; also the startup buffer
 * @param {number} [o.workers]      chunks rendered at once
 * @param {number} [o.leadSeconds]  how far ahead of the clock audio is handed to the encoder
 * @param {number[]} [o.leadIn]     lengths (s) of short first chunks, e.g. [2, 4, 8], so the
 *                                  start-up buffer renders fast; then regular chunks on the grid
 * @param {(s: object) => void} [o.onStatus]  called after each chunk is written
 * @param {(c: object) => void} [o.onChunk]   called as each chunk is taken for writing: its
 *                                  window, render time and wall times (epoch s), and in real
 *                                  time when it was due and its margin (due − rendered; < 0 late)
 * @param {AbortSignal} [o.signal]  stop cleanly (finish the current slice, close the encoder)
 * @param {(stdout: import('stream').Readable) => void} [o.onOutput]
 *                                  for a "pipe:<format>" output: receives the encoded stream
 * @param {() => Promise<void>} [o.beforeEncode]
 *                                  awaited once the start-up buffer is rendered, before the
 *                                  encoder starts (e.g. wait for a listener to connect, so
 *                                  audio flows the moment it does)
 * @param {number} [o.encodeAt]      wall-clock time (epoch seconds) to start the encoder, so a
 *                                  stream scheduled to start in the future plays in step with
 *                                  the real clock (waits after the start-up buffer if early,
 *                                  before beforeEncode)
 * @param {(streamStart: number) => void} [o.onLive]
 *                                  called when audio starts flowing, with the stream's start time
 * @param {() => void} [o.onReady]  called once the start-up buffer is rendered (before waiting
 *                                  for encodeAt): a handover's new process says it can take over
 * @param {() => (number|null)} [o.endAt]
 *                                  a handover's old process: a stream time (epoch s, on the chunk
 *                                  grid) to stop at. Checked before each chunk; the stream ends
 *                                  with the chunk before it, and the encoder is closed right after
 *                                  that audio has gone out (result: handedOver); onHandedOver()
 *                                  is called as soon as the encoder has closed
 * @param {Function} [o.render]     renders one chunk, as renderChunk (the default); a handover's
 *                                  crossfade passes one that mixes in the old config (crossfade.js)
 * @param {number} [o.reconnectFor]  a live stream (RTMP) whose encoder drops after being on air
 *                                  at least onAirSeconds (default 10): seconds to keep trying a new connection
 *                                  before failing (default 90; 0: fail at once, as before)
 * @param {(r: object) => void} [o.onReconnect]  on a drop ({ lost: true, error }), then after each
 *                                  attempt: { attempt, error, ok, offAir } (messages may hold the
 *                                  ingest URL: mask before logging)
 * @param {{ acquire: () => Promise<() => void> }} [o.slots]
 *                                  render slots shared by the host's streams (renderSlots.js): each
 *                                  chunk waits for one, so streams in step don't pile up on the cores
 * @returns {Promise<object>} final stats
 */
export async function runStream({
  soundscape,
  mainConfig,
  output,
  videoLoop = null,
  seconds = Infinity,
  realtime = isRtmp(output),
  bufferChunks = 4,
  workers = 2,
  leadSeconds = 1,
  leadIn = null,
  audioBitrate,
  onStatus = () => {},
  onChunk = () => {},
  onOutput = () => {},
  beforeEncode = async () => {},
  encodeAt = null,
  onLive = () => {},
  onReady = () => {},
  endAt = () => null,
  onHandedOver = () => {},
  render = renderChunk,
  slots = null,
  reconnectFor = 90,
  onAirSeconds = ONAIR_S,
  onReconnect = () => {},
  signal,
}) {
  const { config } = mainConfig
  const chunk = config.chunkDuration
  const start = resolveStartTime(config)
  const endTime = start + seconds
  bufferChunks = Math.max(1, bufferChunks)
  // Chunk windows: the lead-in chunks (short, so the first audio is ready
  // fast), then regular chunks on the absolute chunk grid. Without a lead-in,
  // regular chunks from the start time, as before. (Chunk lengths don't change
  // the audio: the engine is stateless.)
  const heads = []
  if (leadIn?.length) {
    const grid = Math.ceil(start / chunk - 1e-9) * chunk
    let s = start
    for (const len of leadIn) {
      if (s >= grid - 1e-6) break
      heads.push([s, Math.min(s + len, grid)])
      s = heads.at(-1)[1]
    }
    // Up to the grid: fold a sliver into the last lead-in chunk.
    if (grid - s > 1e-6) {
      if (heads.length && grid - s < 2) heads.at(-1)[1] = grid
      else heads.push([s, grid])
    }
  }
  const gridFrom = heads.length ? heads.at(-1)[1] : start
  const windowOf = (i) => {
    const [s, e] = i < heads.length ? heads[i] : [gridFrom + (i - heads.length) * chunk, gridFrom + (i - heads.length + 1) * chunk]
    return [s, Math.min(e, endTime)]
  }
  let total = Infinity
  if (Number.isFinite(seconds)) {
    total = 0
    while (windowOf(total)[0] < endTime - 1e-9) total++
  }

  // ── renderers ──
  const ready = new Map() // chunk index → Promise<{ file, took, audio }>
  const done = new Set() // indices fully rendered
  let nextRender = 0
  let inFlight = 0
  let writeIndex = 0
  let renderSeconds = 0
  let renderedAudio = 0 // seconds of audio rendered
  let tempIndex = 0
  // Unique per run: two streams in one process must not share chunk files.
  const runId = Math.random().toString(36).slice(2, 8)
  let failure = null
  const pump = () => {
    while (inFlight < workers && nextRender < total && nextRender < writeIndex + bufferChunks + 1) {
      const i = nextRender++
      const [s, e] = windowOf(i)
      inFlight++
      const name = `stream_${process.pid}_${runId}_${tempIndex++}`
      let t0, renderStart
      // A host slot first (if shared), then the render; the times count from the slot.
      const p = (slots ? slots.acquire() : Promise.resolve(null)).then((release) => {
        t0 = performance.now()
        renderStart = Date.now() / 1000
        return Promise.resolve(render(soundscape, mainConfig, name, s, e)).finally(() => release?.())
      }).then(
        (r) => {
          const took = (performance.now() - t0) / 1000
          renderSeconds += took
          renderedAudio += e - s
          done.add(i)
          inFlight--
          pump()
          return { file: r.tempFile, took, audio: e - s, renderStart, renderEnd: Date.now() / 1000 }
        },
        (err) => {
          inFlight--
          failure ??= err
          throw err
        },
      )
      p.catch(() => {}) // surfaced when the writer awaits it
      ready.set(i, p)
    }
  }
  // Chunks fully rendered and waiting to be written.
  const bufferedChunks = () => [...done].filter((i) => i >= writeIndex).length

  // ── encoder ──
  const quiet = console.log
  // rtmps://: FFmpeg's own TLS fails YouTube's handshake on this machine, so it sends
  // plain RTMP to a local tunnel that Node encrypts (src/stream/rtmpsTunnel.js).
  let tunnel = null
  if (/^rtmps:\/\//i.test(output)) tunnel = await rtmpsTunnel(output)
  const args = encoderArgs({ output: tunnel ? tunnel.url : output, videoLoop, realtime, audioBitrate, limiter: config.limiter, seconds, tcUrl: tunnel?.tcUrl })
  if (!isRtmp(output) && !isPipe(output) && !isNull(output)) await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true })

  // Startup: fill the buffer before the encoder starts, so the stream begins
  // with headroom (the startup wait vs headroom trade-off).
  const began = performance.now()
  console.log = () => {} // the chunk processor logs every chunk
  try {
    pump()
    for (let i = 0; i < Math.min(bufferChunks, total); i++) await ready.get(i)
  } finally {
    console.log = quiet
  }
  const startupSeconds = (performance.now() - began) / 1000
  onReady()
  // Wait for the scheduled start first, then for the listener: a listener
  // left connected with no audio for long gives up (players time out ~8 s).
  const SPAWN_EARLY = 0.5 // s: the encoder takes ~0.3 s to start
  if (encodeAt != null) await sleep((encodeAt - SPAWN_EARLY) * 1000 - Date.now())
  await beforeEncode()

  const startEncoder = (encArgs) => {
    const enc = spawn(ffmpegPath, encArgs, { windowsHide: true, stdio: ['pipe', isPipe(output) ? 'pipe' : 'ignore', 'pipe'] })
    const e = { enc, err: '', started: performance.now() }
    enc.stderr.on('data', (d) => {
      e.err += d
      if (e.err.length > 20000) e.err = e.err.slice(-10000)
    })
    e.exit = new Promise((resolve) => enc.on('exit', (code) => resolve(code)))
    enc.stdin.on('error', () => {}) // reported through the exit code
    e.died = () => new Error(`encoder exited early (code ${enc.exitCode}): ${e.err.trim().split(/\r?\n/).slice(-4).join(' | ')}`)
    e.write = (buf) =>
      new Promise((resolve, reject) => {
        if (enc.exitCode !== null) return reject(e.died())
        if (enc.stdin.write(buf)) return resolve()
        // Wait for the encoder to take more, unless it dies first (a refused stream key, a dropped connection).
        const onDrain = () => {
          enc.off('exit', onExit)
          resolve()
        }
        const onExit = () => {
          enc.stdin.off('drain', onDrain)
          reject(e.died())
        }
        enc.stdin.once('drain', onDrain)
        enc.once('exit', onExit)
      })
    return e
  }
  let e = startEncoder(args)
  if (isPipe(output)) onOutput(e.enc.stdout)
  onLive(start)

  // ── writer ──
  // A scheduled start: audio for T flows from T exactly (the encoder is already up).
  if (encodeAt != null) await sleep(encodeAt * 1000 - Date.now())
  const liveAt = performance.now() // wall-clock moment stream time 0 is due
  const liveAtEpoch = Date.now() / 1000
  const sliceFrames = Math.round(SAMPLE_RATE * 0.5)
  let written = 0 // seconds of audio handed to the encoder
  let underruns = 0
  let stalledSeconds = 0
  let stopped = false
  let handedOver = null // the stream time this run handed over at
  // Reconnects: a live stream (real time, RTMP) whose encoder drops after it has been on air.
  const canReconnect = realtime && isRtmp(output) && reconnectFor > 0
  let reconnects = 0
  let offAirSeconds = 0
  let skipUntil = 0 // stream seconds (as `written`) before which audio is dropped: it fell due while off air
  const reconnect = async (err) => {
    if (!canReconnect || signal?.aborted || (performance.now() - e.started) / 1000 < onAirSeconds) throw err
    const lost = performance.now()
    onReconnect({ attempt: 0, error: err.message, ok: false, offAir: 0, lost: true })
    e.enc.stdin.destroy()
    await e.exit
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw err
      await sleep(Math.min(1000 * 2 ** (attempt - 1), 8000)) // 1, 2, 4, 8, 8… s
      if (tunnel) {
        tunnel.close()
        tunnel = await rtmpsTunnel(output)
      }
      const next = startEncoder(encoderArgs({ output: tunnel ? tunnel.url : output, videoLoop, realtime, audioBitrate, limiter: config.limiter, seconds, tcUrl: tunnel?.tcUrl }))
      // Up: still running a moment later (a refused or failed connection exits at once).
      const up = await Promise.race([next.exit.then(() => false), sleep(RECONNECT_CHECK_MS).then(() => true)])
      const gone = (performance.now() - lost) / 1000
      if (up) {
        e = next
        reconnects++
        offAirSeconds += gone
        // Back in step with the clock: what fell due while off air is skipped.
        skipUntil = (performance.now() - liveAt) / 1000
        onReconnect({ attempt, error: err.message, ok: true, offAir: gone })
        return
      }
      onReconnect({ attempt, error: next.died().message, ok: false, offAir: gone })
      if (gone >= reconnectFor) throw new Error(`${err.message} (no reconnect in ${gone.toFixed(0)} s, ${attempt} attempt(s): ${next.died().message})`)
    }
  }
  const stats = () => ({
    chunk: writeIndex,
    streamTime: start + written,
    writtenSeconds: written,
    renderSpeed: renderSeconds ? renderedAudio / renderSeconds : 0,
    underruns,
    stalledSeconds,
    reconnects,
    offAirSeconds,
    startupSeconds,
    realtime,
    // When audio began to flow (epoch s), and how far after a scheduled start (encodeAt) that was.
    liveAt: liveAtEpoch,
    lateStart: encodeAt != null ? Math.max(0, liveAtEpoch - encodeAt) : null,
    // Seconds the stream trails the wall clock (real time): grows when sending can't keep up (a slow upload).
    behind: realtime ? Math.max(0, (performance.now() - liveAt) / 1000 - written - leadSeconds) : null,
  })

  console.log = () => {}
  try {
    for (writeIndex = 0; writeIndex < total; writeIndex++) {
      if (signal?.aborted) {
        stopped = true
        break
      }
      const end = endAt()
      if (end != null && windowOf(writeIndex)[0] >= end - 1e-6) {
        stopped = true
        handedOver = end
        break
      }
      pump()
      const due = liveAt + (written - leadSeconds) * 1000
      const waitStart = performance.now()
      const { file, took, renderStart, renderEnd } = await ready.get(writeIndex)
      // An underrun: the writer had to wait for rendering past the moment the
      // audio was due, so the encoder (and the stream) ran dry meanwhile.
      // Measured before the chunk's record is handed on (that is not rendering).
      const late = performance.now() - Math.max(due, waitStart)
      // The chunk's own record: when it rendered, and (real time) when it was due.
      const [from, to] = windowOf(writeIndex)
      const dueAt = liveAtEpoch + (due - liveAt) / 1000
      onChunk({ index: writeIndex, from, to, took, renderStart, renderEnd, dueAt: realtime ? dueAt : null, margin: realtime ? dueAt - renderEnd : null })
      // Skipped audio (fell due while reconnecting) isn't late, it's gone: no underrun.
      if (realtime && late > leadSeconds * 1000 && written >= skipUntil) {
        underruns++
        stalledSeconds += (late - leadSeconds * 1000) / 1000
      }
      ready.delete(writeIndex)
      done.delete(writeIndex)
      const pcm = wavPcm(await fs.readFile(file))
      await fs.unlink(file).catch(() => {})
      for (let off = 0; off < pcm.length; off += sliceFrames * BYTES_PER_FRAME) {
        const slice = pcm.subarray(off, off + sliceFrames * BYTES_PER_FRAME)
        const secs = slice.length / BYTES_PER_FRAME / SAMPLE_RATE
        if (written + secs <= skipUntil) {
          written += secs // fell due while off air
          continue
        }
        if (realtime) await sleep(liveAt + (written - leadSeconds) * 1000 - performance.now())
        try {
          await e.write(slice)
        } catch (err) {
          await reconnect(err) // throws if it can't
          written += secs // this slice was lost with the connection
          continue
        }
        written += secs
      }
      if (failure) throw failure
      console.log = quiet
      onStatus({ ...stats(), buffered: bufferedChunks() })
      console.log = () => {}
    }
  } catch (err) {
    console.log = quiet
    e.enc.stdin.destroy()
    await e.exit
    throw err
  } finally {
    console.log = quiet
    if (tunnel) setTimeout(() => tunnel.close(), 2000).unref?.()
    // Clean up anything rendered ahead but never written.
    for (const p of ready.values()) p.then((r) => fs.unlink(r.file).catch(() => {}), () => {})
  }
  const { enc, exit: encExit } = e
  enc.stdin.end()
  let interrupted = false
  if (handedOver != null && realtime) {
    // The next process connects as soon as this one lets go, so don't wait for FFmpeg to wind
    // down by itself (a stream-copied picture can run on for seconds): once the last audio is
    // due out (the clock reaches the handover time), a moment to flush, then SIGINT, which
    // FFmpeg takes as "finish the file and close the connection".
    const flushed = liveAt + (written + 0.7) * 1000 - performance.now()
    const ended = await Promise.race([encExit.then(() => true), sleep(flushed).then(() => false)])
    if (!ended) {
      interrupted = true
      enc.kill('SIGINT')
      const gone = await Promise.race([encExit.then(() => true), sleep(3000).then(() => false)])
      if (!gone) enc.kill('SIGKILL')
    }
  }
  const code = await encExit
  if (handedOver != null) onHandedOver()
  if (code !== 0 && !interrupted) throw new Error(`encoder exited with code ${code}: ${e.err.trim()}`)
  return { ...stats(), stopped, handedOver, wallSeconds: (performance.now() - began) / 1000 }
}
