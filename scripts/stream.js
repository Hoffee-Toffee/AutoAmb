/**
 * Run a project's stream (STREAM-SPEC.md): the soundscape rendered ahead in
 * chunks, encoded by one FFmpeg process with the picture, a cached seamless
 * loop (src/stream/loop.js) entered at phase T mod L and stream-copied.
 *
 *   npm run stream -- [--project projects/deadspace] [--stream main]
 *       no key: a dry run in real time to FFmpeg's null output (forever, or --minutes n:
 *       then it writes out/stream/<project>/<stream>/dry-run.mkv)
 *   npm run stream -- --out out/stream/test.mp4 --minutes 10 [--realtime]
 *   npm run stream -- --record [--minutes 10]     writes out/stream/<project>/<stream>/test.mkv
 *   npm run stream -- --preview 30                30 s at full speed into …/preview.mp4
 *   npm run stream -- --build-only                build (or find) the loop and stop
 *
 *   --project <dir>   the project (default: AUTOAMB_PROJECT, autoamb.local.json, projects/deadspace)
 *   --stream <name>   a stream in <project>/stream.json (default main)
 *   --out <file>      write a file (pace with --realtime)
 *   --minutes <n>     stop after n minutes
 *   --buffer <n>      chunks rendered ahead (default stream.json render.bufferChunks)
 *   --workers <n>     chunks rendered at once (default stream.json render.workers)
 *   --phase0          start the loop at its beginning, not at T mod L
 *
 * Going live: AUTOAMB_STREAM_URL=rtmp://a.rtmp.youtube.com/live2/<key> (the
 * key stays in the environment; reading it from %USERPROFILE%\.autoamb\keys.json
 * is STREAM-SPEC step 4, not built). Every line printed is masked.
 *
 * While running it writes out/stream/<project>/<stream>/status.json every 5 s
 * and stops cleanly when a file named `stop` appears there (or on Ctrl+C).
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const flag = (name) => process.argv.includes(`--${name}`)
// The project is chosen before the config loads (src/config.js reads it at import).
if (arg('project')) process.env.AUTOAMB_PROJECT = path.resolve(ROOT, arg('project'))

const { default: mainConfig } = await import('../src/config.js')
const { loadAudioFiles, normalizeSets } = await import('../src/utils/audio.js')
const { createSoundscape, resolveStartTime } = await import('../src/engine/soundscape.js')
const { runStream, isRtmp } = await import('../src/stream/streamer.js')
const { readStreamConfig, streamSettings, visualsFor, checkStreamConfig, streamOutDir } = await import('../src/stream/config.js')
const { ensureLoop, startPhase, rotateLoop } = await import('../src/stream/loop.js')
const { maskSecrets } = await import('../src/stream/secrets.js')
const { formatNz, nzClock, nzZone } = await import('./nz-time.js')

const say = (...a) => console.log(maskSecrets(a.join(' ')))
const fail = (msg) => {
  console.error(maskSecrets(msg))
  process.exit(1)
}

const dir = mainConfig.project.dir
const projectName = mainConfig.project.name
const name = arg('stream', 'main')
const read = readStreamConfig(dir)
for (const p of read.problems) say(`${p.level}: ${p.where}: ${p.message}`)
if (read.problems.some((p) => p.level === 'error')) fail('stream.json has problems')
let stream
try {
  stream = streamSettings(read.config, name)
} catch (err) {
  fail(err.message)
}
// The checks that concern this stream: the shared visuals and its own settings.
const mine = (p) => p.where.startsWith('visuals') || p.where === `streams.${name}` || p.where.startsWith(`streams.${name}.`)
const checks = checkStreamConfig(read.config, { dir, project: projectName }).filter(mine)
for (const p of checks) say(`${p.level}: ${p.where}: ${p.message}`)
if (checks.some((p) => p.level === 'error')) fail('fix stream.json first')
if (stream.mode === 'segments') fail(`${path.basename(dir)}/${name} uses segment mode, which is not built yet (STREAM-SPEC step 7). Use "mode": "loop".`)

const outDir = streamOutDir(dir, name)
mkdirSync(outDir, { recursive: true })
// A preview keeps its own control files, so it never touches a running stream's.
const runDir = arg('preview') ? path.join(outDir, 'preview') : outDir
mkdirSync(runDir, { recursive: true })
const render = read.config.render ?? {}

// ── where it goes ──
const preview = arg('preview')
let output
let minutes = parseFloat(arg('minutes', 'Infinity'))
let realtime = flag('realtime')
let what
if (preview) {
  output = path.join(outDir, 'preview.mp4')
  minutes = parseFloat(preview) / 60
  realtime = false
  what = `preview (${preview} s at full speed)`
} else if (arg('out')) {
  output = path.resolve(ROOT, arg('out'))
  if (!Number.isFinite(minutes)) minutes = 10
  what = `file ${path.relative(ROOT, output)}`
} else if (flag('record')) {
  output = path.join(outDir, 'test.mkv') // mkv survives a hard stop; mp4 doesn't
  if (!Number.isFinite(minutes)) minutes = 10
  realtime = true
  what = `recording to ${path.relative(ROOT, output)}`
} else if (process.env.AUTOAMB_STREAM_URL) {
  output = process.env.AUTOAMB_STREAM_URL
  if (!isRtmp(output)) fail('AUTOAMB_STREAM_URL is not an rtmp(s):// URL')
  realtime = true
  what = 'live (RTMP)'
} else {
  // No key: a dry run. Forever → null output (nothing fills the disk); a set length → a file to check.
  realtime = true
  output = Number.isFinite(minutes) ? path.join(outDir, 'dry-run.mkv') : 'null'
  what = Number.isFinite(minutes) ? `dry run (no stream key) to ${path.relative(ROOT, output)}` : 'dry run (no stream key; encoded, then discarded)'
}

// ── the picture ──
const visuals = visualsFor(read.config, stream)
say(`Visuals: ${visuals.layers.length} layer(s), ${visuals.loop} s loop, ${stream.size.join('×')} ${stream.fps} fps, ${stream.videoBitrate}`)
const loop = await ensureLoop({
  visuals,
  dir,
  project: projectName,
  size: stream.size,
  fps: stream.fps,
  videoBitrate: stream.videoBitrate,
  onBuild: ({ file }) => say(`Building the loop (once; cached as ${path.relative(ROOT, file)})…`),
})
say(loop.cached ? `Loop cached: ${path.relative(ROOT, loop.file)}` : `Loop built in ${loop.seconds.toFixed(0)} s`)
if (flag('build-only')) process.exit(0)

const config = { ...mainConfig.config, startTime: 'now', outDir: path.join(ROOT, 'out/stream/_chunks') }
const cfg = { ...mainConfig, config }
const start = resolveStartTime(config)
config.startTime = start // one T for the audio and the picture's phase
const phase = flag('phase0') ? { exact: 0, offset: 0 } : startPhase(start, visuals.loop)
// The rotated copy is this run's own (another start or a preview can't rewrite it under a running stream).
const phaseFile = path.join(runDir, `loop-phase-${process.pid}.mp4`)
process.on('exit', () => rmSync(phaseFile, { force: true }))
const videoLoop = await rotateLoop(loop.file, phase.offset, phaseFile)
say(`Start phase ${phase.exact.toFixed(1)} s of ${visuals.loop} (keyframe at ${phase.offset} s)`)

const files = {}
for (const [layerName, layer] of Object.entries(cfg.layers)) {
  layer.sets = normalizeSets(layer.sets)
  files[layerName] = await loadAudioFiles(layerName, layer, config)
}

say(
  `Streaming ${path.basename(dir)}/${name} '${config.seed ?? 'autoamb'}' from ${formatNz(start)}: ${what}` +
    `${Number.isFinite(minutes) ? ` for ${+minutes.toFixed(2)} min` : ''}${realtime ? ' (real time)' : ' (as fast as possible)'}`,
)

// ── control: Ctrl+C or a `stop` file; status.json every 5 s ──
const stop = new AbortController()
const stopFile = path.join(runDir, 'stop')
rmSync(stopFile, { force: true })
process.on('SIGINT', () => {
  say('\nStopping after the current chunk...')
  stop.abort()
})
let last = null
const status = (state) => {
  const s = { pid: process.pid, stream: `${path.basename(dir)}/${name}`, state, destination: what, updated: Date.now() / 1000, ...(last ?? {}) }
  try {
    writeFileSync(path.join(runDir, 'status.json'), JSON.stringify(s, null, 2))
  } catch {
    /* a status file is best effort */
  }
}
status('buffering')
const ticker = setInterval(() => {
  if (existsSync(stopFile) && !stop.signal.aborted) {
    say('Stop file found: stopping after the current chunk...')
    stop.abort()
  }
}, 1000)
const statusTimer = setInterval(() => status(stop.signal.aborted ? 'stopping' : 'live'), 5000)

const clock = (t) => `${nzClock(t)} ${nzZone(t)}`
try {
  const result = await runStream({
    soundscape: createSoundscape(cfg, files),
    mainConfig: cfg,
    output,
    videoLoop,
    seconds: minutes * 60,
    realtime,
    bufferChunks: parseInt(arg('buffer', render.bufferChunks ?? 4), 10),
    workers: parseInt(arg('workers', render.workers ?? 2), 10),
    audioBitrate: stream.audioBitrate,
    leadIn: realtime ? [2, 4, 8] : null,
    signal: stop.signal,
    onLive: () => status('live'),
    onStatus: (st) => {
      last = { chunk: st.chunk, streamTime: st.streamTime, buffered: st.buffered, renderSpeed: st.renderSpeed, underruns: st.underruns }
      say(
        `${clock(st.streamTime)} | chunk ${st.chunk} | ${st.buffered} chunk(s) ready ahead | ` +
          `render ${st.renderSpeed.toFixed(1)}x real time | underruns ${st.underruns}`,
      )
    },
  })
  status('stopped')
  say(
    `\nDone: ${(result.writtenSeconds / 60).toFixed(1)} min streamed in ${(result.wallSeconds / 60).toFixed(1)} min, ` +
      `startup ${result.startupSeconds.toFixed(1)}s, render ${result.renderSpeed.toFixed(1)}x real time, ` +
      `${result.underruns} underrun(s)${result.underruns ? ` (${result.stalledSeconds.toFixed(1)}s stalled)` : ''}` +
      (output !== 'null' && !isRtmp(output) ? `\nWrote ${path.relative(ROOT, output)}` : ''),
  )
} catch (err) {
  status('error')
  fail(`Stream failed: ${err.message}`)
} finally {
  clearInterval(ticker)
  clearInterval(statusTimer)
}
