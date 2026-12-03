/**
 * Run the soundscape as a stream: rendered ahead in chunks, encoded by one
 * FFmpeg process with the still picture (background + AutoAmb bar).
 *
 *   npm run stream                         stream to YouTube forever (needs AUTOAMB_STREAM_URL)
 *   npm run stream -- --out out/stream/test.mp4 --minutes 10
 *   npm run stream -- --out out/stream/test.mp4 --minutes 2 --realtime
 *
 *   --out <file|url>  where to send it (default: $AUTOAMB_STREAM_URL, else config.stream.output)
 *   --minutes <n>     stop after n minutes (default: forever for RTMP, 10 for files)
 *   --realtime        pace to the wall clock even for a file (RTMP always is)
 *   --buffer <n>      chunks rendered ahead (default config.stream.bufferChunks)
 *   --workers <n>     chunks rendered at once (default config.stream.workers)
 *
 * The stream URL contains your stream key: keep it in the environment
 * (AUTOAMB_STREAM_URL=rtmp://a.rtmp.youtube.com/live2/<key>), not in config.
 * Ctrl+C stops cleanly.
 */
import path from 'path'
import { fileURLToPath } from 'url'
import mainConfig from '../src/config.js'
import { loadAudioFiles, normalizeSets } from '../src/utils/audio.js'
import { createSoundscape, resolveStartTime } from '../src/engine/soundscape.js'
import { runStream } from '../src/stream/streamer.js'
import { buildFrame, buildVideoLoop } from '../src/stream/visuals.js'
import { formatNz, nzClock, nzZone } from './nz-time.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const s = mainConfig.stream ?? {}
const output = arg('out', process.env.AUTOAMB_STREAM_URL ?? path.resolve(ROOT, s.output ?? 'out/stream/stream.mp4'))
const rtmp = /^rtmps?:\/\//i.test(output)
const minutes = parseFloat(arg('minutes', rtmp ? 'Infinity' : '10'))
const realtime = rtmp || process.argv.includes('--realtime')

const config = { ...mainConfig.config, startTime: 'now', outDir: path.join(ROOT, 'out/stream/_chunks') }
const cfg = { ...mainConfig, config }
const files = {}
for (const [name, layer] of Object.entries(cfg.layers)) {
  layer.sets = normalizeSets(layer.sets)
  files[name] = await loadAudioFiles(name, layer, config)
}

const frame = await buildFrame({
  background: path.resolve(ROOT, s.background ?? 'assets/deadspace-background.jpg'),
  title: path.resolve(ROOT, s.title ?? 'assets/autoamb-title.png'),
  out: path.join(ROOT, 'out/stream/frame.png'),
})
const videoLoop = await buildVideoLoop({
  frame,
  gear: path.resolve(ROOT, s.gear ?? 'assets/autoamb-gear.png'),
  out: path.join(ROOT, 'out/stream/frame_loop.mp4'),
  fps: s.fps,
  videoBitrate: s.videoBitrate,
})

const where = rtmp ? output.replace(/\/[^/]+$/, '/<stream key>') : output
console.log(
  `Streaming '${config.seed ?? 'autoamb'}' from ${formatNz(resolveStartTime(config))} ` +
    `to ${where}${Number.isFinite(minutes) ? ` for ${minutes} min` : ''}${realtime ? ' (real time)' : ' (as fast as possible)'}`,
)

const stop = new AbortController()
process.on('SIGINT', () => {
  console.log('\nStopping after the current chunk...')
  stop.abort()
})

const clock = (t) => `${nzClock(t)} ${nzZone(t)}`
const result = await runStream({
  soundscape: createSoundscape(cfg, files),
  mainConfig: cfg,
  output,
  videoLoop,
  seconds: minutes * 60,
  realtime,
  bufferChunks: parseInt(arg('buffer', s.bufferChunks ?? 4), 10),
  workers: parseInt(arg('workers', s.workers ?? 2), 10),
  audioBitrate: s.audioBitrate,
  signal: stop.signal,
  onStatus: (st) =>
    console.log(
      `${clock(st.streamTime)} | chunk ${st.chunk} | ${st.buffered} chunk(s) ready ahead | ` +
        `render ${st.renderSpeed.toFixed(1)}x real time | underruns ${st.underruns}`,
    ),
})
console.log(
  `\nDone: ${(result.writtenSeconds / 60).toFixed(1)} min streamed in ${(result.wallSeconds / 60).toFixed(1)} min, ` +
    `startup ${result.startupSeconds.toFixed(1)}s, render ${result.renderSpeed.toFixed(1)}x real time, ` +
    `${result.underruns} underrun(s)${result.underruns ? ` (${result.stalledSeconds.toFixed(1)}s stalled)` : ''}`,
)
