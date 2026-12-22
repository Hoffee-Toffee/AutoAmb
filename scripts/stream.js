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
 *   --tag <name>      keep this run's control files in …/<stream>/tag-<name>/ and add the tag to its
 *                     run id, so several runs of one stream can go at once (host-bench does this)
 *
 *   --lead <s>        real time: start this far ahead (default stream.json render.lead, 60). The
 *                     run starts at the next T on the chunk and keyframe grid after now + lead,
 *                     so what plays at wall time T is what was generated for T
 *   Handover: a real-time run that finds this stream already running (another process, same run
 *   folder) takes it over instead of competing: it renders ahead while the old one keeps
 *   streaming, the old one stops exactly at the handover time and this one carries on from it
 *   (src/stream/handover.js). Exit 3: too late to be ready (try again); 4: the running one can't
 *   hand over (an older version); 5: audio the config lists isn't in the library (the running
 *   one carries on). The library path is resolved once (a host's `current` release link), so a
 *   run keeps reading the release it started with; status.json says which (`library`).
 *   --stream <name>:<slot>  a systemd slot (autoamb-stream@debug:b): the slot is ignored here
 *   --handover-now    a takeover at the next grid time, not at a quiet moment
 *   --handover-ingest same|alternate   a takeover on YouTube's other ingest (alternate) or after the old
 *                     connection closes (same); default $AUTOAMB_HANDOVER_INGEST, then stream.json
 *                     render.handoverIngest, else same
 *
 *   --now             real time the old way: from the chunk boundary before now (behind the clock)
 *   --discard         a timed dry run to FFmpeg's null output instead of dry-run.mkv
 *
 *   npm run stream -- --capacity [--minutes 20] [--workers 2]
 *       as fast as possible, nothing kept: how far ahead a real-time run must start
 *   npm run stream -- --live
 *       go live: the key for <project>/<stream> from %USERPROFILE%\.autoamb\keys.json (or
 *       AUTOAMB_STREAM_URL). Without --live nothing goes out, whatever the environment holds.
 *
 * Every run but a preview logs each chunk's render and due times to
 * out/stream/<project>/<stream>/runs/<id>.json (the Studio reads them). Every line printed is masked.
 *
 * While running it writes out/stream/<project>/<stream>/status.json every 5 s
 * and stops cleanly when a file named `stop` appears there (or on Ctrl+C).
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { rename, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const flag = (name) => process.argv.includes(`--${name}`)
// The project is chosen before the config loads (src/config.js reads it at import): --project, else a
// slot that names one ("new-zealand.main": its content release on a host, src/stream/slot.js).
const { parseSlot, projectDirFor, projectId, contentRelease } = await import('../src/stream/slot.js')
const slot = parseSlot(arg('stream', 'main'))
if (!slot) {
  console.error(`--stream ${arg('stream')}: a stream name, or <project>.<stream>`)
  process.exit(1)
}
if (arg('project')) process.env.AUTOAMB_PROJECT = path.resolve(ROOT, arg('project'))
else if (slot.project) {
  const d = projectDirFor(slot.project, ROOT)
  if (!d) {
    console.error(`no project ${slot.project} here (no content release, no projects/${slot.project})`)
    process.exit(1)
  }
  process.env.AUTOAMB_PROJECT = d
}

const { default: mainConfig } = await import('../src/config.js')
const { loadAudioFiles, normalizeSets } = await import('../src/utils/audio.js')
const { createSoundscape, resolveStartTime } = await import('../src/engine/soundscape.js')
const { runStream, isRtmp } = await import('../src/stream/streamer.js')
const { readStreamConfig, streamSettings, visualsFor, checkStreamConfig, streamOutDir, KEYFRAME_SECONDS } = await import('../src/stream/config.js')
const { ensureLoop, startPhase, rotateLoop } = await import('../src/stream/loop.js')
const { maskSecrets, secretPaths, YOUTUBE_INGEST, YOUTUBE_BACKUP_INGEST } = await import('../src/stream/secrets.js')
const { recommend, summarize } = await import('../src/stream/capacity.js')
const { formatNz, nzClock, nzZone } = await import('./nz-time.js')
const { HANDOVER_LEAD, READY_NOTICE, RELEASE_WAIT, alive, liveRun, otherIngest, writeHandover, handoverAt, waitForRelease, readHandover, pickHandoverTime, quietPlan } = await import('../src/stream/handover.js')
const { saveSnapshot, loadSnapshot, crossfadeRenderer } = await import('../src/stream/crossfade.js')
const { renderSlots } = await import('../src/stream/renderSlots.js')

// Kept: the streamer mutes console.log while it writes (the chunk processor is chatty).
const log = console.log.bind(console)
const say = (...a) => log(maskSecrets(a.join(' ')))
const fail = (msg) => {
  console.error(maskSecrets(msg))
  process.exit(1)
}

const dir = mainConfig.project.dir
const projectName = mainConfig.project.name
// "debug:b" is the second systemd slot of stream "debug" (a handover starts the other slot).
const name = slot.stream
const projectKey = projectId(dir) // keys.json, out/stream/<projectKey>/ and the Studio know the project by this
const content = contentRelease(dir)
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
if (stream.mode === 'segments') fail(`${projectKey}/${name} uses segment mode, which is not built yet (STREAM-SPEC step 7). Use "mode": "loop".`)

const outDir = streamOutDir(dir, name)
mkdirSync(outDir, { recursive: true })
// A preview or capacity run keeps its own control files, so it never touches a running stream's.
const capacity = flag('capacity')
const tag = arg('tag')
if (tag && !/^[a-z0-9_-]+$/i.test(tag)) fail('--tag: letters, digits, _ and -')
const runDir = arg('preview') ? path.join(outDir, 'preview') : capacity ? path.join(outDir, 'capacity') : tag ? path.join(outDir, `tag-${tag}`) : outDir
mkdirSync(runDir, { recursive: true })
const render = read.config.render ?? {}

// ── where it goes ──
const preview = arg('preview')
let output
// The stream key, when going live (an ingest is put in front of it).
let liveKey = null
let minutes = parseFloat(arg('minutes', 'Infinity'))
let realtime = flag('realtime')
let what
let kind = 'file'
if (capacity) {
  // As fast as possible, workers always busy, nothing kept: the render times say how far ahead a
  // real-time stream must start (src/stream/capacity.js).
  output = 'null'
  if (!Number.isFinite(minutes)) minutes = 20
  realtime = false
  kind = 'capacity'
  what = `capacity run (${minutes} min of audio, as fast as possible)`
} else if (preview) {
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
} else if (flag('live')) {
  // Going live needs this flag: the key comes from the secrets folder (keys.json, "<project>/<stream>").
  const id = `${projectKey}/${name}` // as keys.json and the Studio know it
  const { keys } = secretPaths()
  let key = null
  try {
    key = JSON.parse(readFileSync(keys, 'utf8'))[id] ?? null
  } catch {
    /* no keys file */
  }
  liveKey = key
  output = key ? `${YOUTUBE_INGEST}${key}` : process.env.AUTOAMB_STREAM_URL
  if (!output) fail(`no stream key for ${id} in ${keys} (or AUTOAMB_STREAM_URL)`)
  if (!isRtmp(output)) fail('the stream URL is not an rtmp(s):// URL')
  realtime = true
  kind = 'live'
  what = 'live (RTMP)'
} else {
  // No key: a dry run. Forever → null output (nothing fills the disk); a set length → a file to check.
  realtime = true
  kind = 'rehearsal'
  output = Number.isFinite(minutes) && !flag('discard') ? path.join(outDir, 'dry-run.mkv') : 'null'
  what = output !== 'null' ? `dry run (no stream key) to ${path.relative(ROOT, output)}` : 'dry run (no stream key; encoded, then discarded)'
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
// The library as it is now: on a host, <root>/current/audio is a link to a release
// (scripts/host-release.js). This run keeps reading that release, whatever `current` becomes.
const libraryPath = config.audioDir
let library = libraryPath
try {
  library = realpathSync(libraryPath)
} catch {
  /* not on this machine: the files report missing */
}
config.audioDir = library
// Sounds resumed in a later chunk are read from decoded copies (src/processor/decodeCache.js), shared
// by every stream here and kept under render.decodeCacheMB (MB; 0 turns it off). The default, "auto",
// sizes it to the free memory and, on Linux, keeps it in memory (/dev/shm): it grows on a quiet box and
// shrinks as more streams start.
const decodeCacheMB = render.decodeCacheMB ?? 'auto'
if (decodeCacheMB !== 0) {
  const inMemory = decodeCacheMB === 'auto' && process.platform === 'linux' && existsSync('/dev/shm')
  const dir = inMemory ? '/dev/shm/autoamb-decoded' : path.join(ROOT, 'out', 'decoded')
  config.decodeCache = { dir, mb: decodeCacheMB, inMemory }
  // The copies an older version kept on disk are no longer read: free the disk.
  if (inMemory) rmSync(path.join(ROOT, 'out', 'decoded'), { recursive: true, force: true })
  // Kept to size from the start: a restart doesn't wait for the first eviction (a full /dev/shm fails every write).
  const { evict, limitOf } = await import('../src/processor/decodeCache.js')
  await evict(dir, limitOf(config.decodeCache)).catch(() => {})
}
// Chunks are mixed in Node (src/processor/nodeMixer.js); render.mixer "ffmpeg" mixes in one FFmpeg graph instead.
if (render.mixer) config.mixer = render.mixer
const cfg = { ...mainConfig, config }
const files = {}
const missing = []
for (const [layerName, layer] of Object.entries(cfg.layers)) {
  layer.sets = normalizeSets(layer.sets)
  files[layerName] = await loadAudioFiles(layerName, layer, config)
  for (const p of files[layerName].missing ?? []) missing.push(p)
}

// ── when: what plays at wall time T is what was generated for T ──
// A real-time run starts at a future T on the grid of both the chunks and the
// picture's keyframes (so the loop's phase T mod L is exact), renders from
// `lead` seconds before T, and starts the encoder at T. --now: the old way
// (the chunk boundary before now, short lead-in chunks, so it plays behind the clock).
const chunk = config.chunkDuration
const gcd = (a, b) => (b ? gcd(b, a % b) : a)
const grid = Number.isInteger(chunk) && Number.isInteger(KEYFRAME_SECONDS) ? (chunk * KEYFRAME_SECONDS) / gcd(chunk, KEYFRAME_SECONDS) : chunk * KEYFRAME_SECONDS
const aligned = realtime && !flag('now')
// Someone streaming this already? Then take over from them (handover.js), planned further ahead:
// they stay on air while this renders, so a longer lead costs nothing.
const previous = aligned && !preview && !capacity ? liveRun(runDir) : null
if (previous && !previous.handover) {
  console.error(`${projectKey}/${name} is already streaming (pid ${previous.pid}) from a version that can't hand over: restart it instead.`)
  process.exit(4)
}
// A takeover that would lose sounds doesn't happen: the running stream carries on (exit 5, no retry).
if (previous && missing.length) {
  const reason = `${missing.length} audio file(s) the config lists aren't in ${library}: ${[...new Set(missing)].slice(0, 8).join(', ')}${missing.length > 8 ? ', …' : ''}`
  writeHandover(runDir, { from: previous.pid, to: process.pid, state: 'failed', reason })
  console.error(`Not taking over: ${reason}. Send them with npm run host-sync; pid ${previous.pid} streams on.`)
  process.exit(5)
}
// Which of YouTube's two ingests this sends to. Both take the same key. With stream.json render.handoverIngest
// "alternate", a takeover comes in on the one the running stream isn't on, so it connects at T without waiting for
// the old connection to close, and YouTube moves over as the old one stops. The next handover goes back.
let ingest = 'primary'
// --handover-ingest same|alternate wins (to try it on one stream), then the host's AUTOAMB_HANDOVER_INGEST (the
// stream unit sets it for every stream on the box), then stream.json.
if (liveKey && previous && arg('handover-ingest', process.env.AUTOAMB_HANDOVER_INGEST || render.handoverIngest || 'same') === 'alternate') {
  ingest = otherIngest(previous.ingest)
  output = `${ingest === 'backup' ? YOUTUBE_BACKUP_INGEST : YOUTUBE_INGEST}${liveKey}`
  say(`Taking over on YouTube's ${ingest} ingest (the running stream is on its ${previous.ingest})`)
}
const workers = parseInt(arg('workers', render.workers ?? 2), 10)
const bufferChunks = capacity ? Math.max(4, workers * 3) : parseInt(arg('buffer', render.bufferChunks ?? 4), 10)
const soundscape = createSoundscape(cfg, files)
// Chunk renders shared by every stream on this machine: at most hostSlots at once (default: one per core),
// so streams that render at the same moment queue instead of fighting for the cores. Not for capacity runs.
const slots = capacity ? null : renderSlots({ dir: path.join(ROOT, 'out', 'render-slots'), slots: render.hostSlots ?? os.availableParallelism?.() ?? os.cpus().length })
// What this run plays from, for a process that later takes over from it (crossfade.js).
const ownHash = aligned && !preview && !capacity ? saveSnapshot(runDir, { mainConfig: cfg, files, library }) : null
// A takeover crossfades from the running config over the first handoverFade s, if they differ.
let fade = null
const fadeSeconds = Number(render.handoverFade ?? 20)
if (previous && fadeSeconds > 0) {
  const old = loadSnapshot(runDir, previous.pid)
  if (!old) say(`pid ${previous.pid} left no config snapshot (an older version): no crossfade`)
  else if (old.hash === ownHash) say('Same config and audio as the running stream: no crossfade needed')
  else if (!existsSync(old.library)) say(`The running stream's library ${old.library} is gone: no crossfade`)
  else {
    const oldCfg = { ...old.mainConfig, config: { ...old.mainConfig.config, outDir: config.outDir } }
    fade = { soundscape: createSoundscape(oldCfg, old.files), mainConfig: oldCfg, seconds: fadeSeconds }
  }
}
const lead = aligned ? Number(arg('lead', render.lead ?? 60)) : 0
// A takeover plans at least HANDOVER_LEAD ahead, unless --lead says otherwise, and starts its
// start-up render that long before T, longer with a crossfade (its chunks are rendered twice).
const ahead = previous && arg('lead') == null ? Math.max(lead, HANDOVER_LEAD) : lead
const prepare = fade ? ahead * (1 + Math.min(Math.ceil(fade.seconds / chunk), bufferChunks) / bufferChunks) : ahead
let start = aligned ? Math.ceil((Date.now() / 1000 + ahead) / grid) * grid : resolveStartTime(config)
if (previous) {
  // At a quiet moment in the next handoverWindow s (as the new config plans it, and the old one
  // if it can), unless it's urgent: a commit with [now] (deploy.sh), --handover-now, or AUTOAMB_HANDOVER_NOW=1.
  const urgent = flag('handover-now') || process.env.AUTOAMB_HANDOVER_NOW === '1' || existsSync(path.join(os.homedir(), '.autoamb', 'handover-now'))
  const pick = pickHandoverTime({
    earliest: Date.now() / 1000 + prepare,
    grid,
    window: urgent ? 0 : Number(render.handoverWindow ?? 1200),
    span: Math.max(fade?.seconds ?? 0, chunk),
    plans: [quietPlan(soundscape, cfg), ...(fade ? [quietPlan(fade.soundscape, fade.mainConfig)] : [])],
    threshold: render.handoverQuiet ?? null,
  })
  start = pick.at
  say(`Handover time: ${formatNz(start)}, ${pick.why}`)
  writeHandover(runDir, { from: previous.pid, to: process.pid, at: start, state: 'preparing' })
}
config.startTime = start // one T for the audio and the picture's phase
const phase = flag('phase0') ? { exact: 0, offset: 0 } : startPhase(start, visuals.loop)
// The rotated copy is this run's own (another start or a preview can't rewrite it under a running stream).
const phaseFile = path.join(runDir, `loop-phase-${process.pid}.mp4`)
process.on('exit', () => rmSync(phaseFile, { force: true }))
const videoLoop = await rotateLoop(loop.file, phase.offset, phaseFile)
say(`Start phase ${phase.exact.toFixed(1)} s of ${visuals.loop} (keyframe at ${phase.offset} s)`)
if (previous) say(`Taking over from pid ${previous.pid} at ${formatNz(start)} (in ${(start - Date.now() / 1000).toFixed(0)} s); it streams until then`)
else if (aligned) say(`Starts at ${formatNz(start)} (in ${(start - Date.now() / 1000).toFixed(0)} s; lead ${lead} s, on the ${grid} s grid)`)

// ── the run's log: every chunk's render and due times, for the Studio (runs/<id>.json) ──
const runsDir = path.join(outDir, 'runs')
mkdirSync(runsDir, { recursive: true })
const newRunId = () => `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${kind}${tag ? `-${tag}` : ''}`
const runId = newRunId()
const cpus = os.cpus()
// A run that goes on past NZ midnight starts a new file each day (state 'continued', next / continues
// link them), so no file grows without end; host-tidy.js zips and deletes the old ones.
let runLog = {
  id: runId,
  kind,
  stream: `${projectKey}/${name}`,
  created: Date.now() / 1000,
  machine: { host: os.hostname(), cpu: cpus[0]?.model?.trim(), threads: cpus.length, memoryGb: +(os.totalmem() / 2 ** 30).toFixed(1) },
  settings: { chunk, workers, buffer: capacity ? null : bufferChunks, lead: aligned ? lead : null, aligned, realtime, minutes: Number.isFinite(minutes) ? minutes : null },
  start,
  state: 'running',
  chunks: [],
  result: null,
}
let synced = 0 // sync writes so far: an async one started before the latest isn't put in place
const writeRunLog = () => {
  if (preview) return // a preview's render times say nothing about keeping up
  synced++
  try {
    writeFileSync(path.join(runsDir, `${runLog.id}.json`), JSON.stringify(runLog))
  } catch {
    /* best effort */
  }
}
writeRunLog()
// Each chunk's record, written without holding up the stream (a slow disk once paused the writer long
// enough to count an underrun). Written aside and renamed into place, so a run cut short never leaves half
// a file, and not put in place if a sync write (a new day, the end) came after it started. Writes don't
// overlap; one asked for meanwhile follows with the latest.
let writing = null
let again = false
const writeRunLogSoon = () => {
  if (preview) return
  if (writing) return void (again = true)
  const file = path.join(runsDir, `${runLog.id}.json`)
  const at = synced
  writing = writeFile(`${file}.tmp`, JSON.stringify(runLog))
    .then(() => (at === synced ? rename(`${file}.tmp`, file) : rm(`${file}.tmp`, { force: true })))
    .catch(() => {})
    .finally(() => {
      writing = null
      if (again) {
        again = false
        writeRunLogSoon()
      }
    })
}

say(
  `Streaming ${projectKey}/${name} '${config.seed ?? 'autoamb'}' from ${formatNz(start)}: ${what}` +
    `${Number.isFinite(minutes) ? ` for ${+minutes.toFixed(2)} min` : ''}${realtime ? ' (real time)' : ' (as fast as possible)'}`,
)

// ── control: Ctrl+C or a `stop` file; status.json every 5 s ──
const stop = new AbortController()
const stopFile = path.join(runDir, 'stop')
rmSync(stopFile, { force: true })
// SIGTERM is how systemd (and `kill`) stop a host's stream: the same clean stop as Ctrl+C.
// Stopped before going live: nothing to finish, just go (a stopped takeover must never go on air).
let onAir = false
const abandon = () => {
  if (previous) writeHandover(runDir, { from: previous.pid, to: process.pid, at: start, state: 'abandoned' })
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (!onAir) {
      abandon()
      say('\nStopped before going live.')
      process.exit(0)
    }
    say('\nStopping after the current chunk...')
    stop.abort()
  })
}
let last = null
const status = (state) => {
  if (previous && !onAir) return // the stream's status is still the old process's
  const s = { handover: true, pid: process.pid, stream: `${projectKey}/${name}`, kind, state, destination: what, updated: Date.now() / 1000, project: dir, ...(content ? { content: content.root, release: content.release } : {}), ...(liveKey ? { ingest } : {}), library, libraryPath, start, lead: aligned ? lead : null, loop: path.basename(loop.file), ...(last ?? {}) }
  try {
    writeFileSync(path.join(runDir, 'status.json'), JSON.stringify(s, null, 2))
  } catch {
    /* a status file is best effort */
  }
}
status('buffering')
// A handover from this process: the time to stop at, once the new one is ready.
let handingAt = null
const ticker = setInterval(() => {
  if (existsSync(stopFile) && !stop.signal.aborted) {
    if (!onAir) {
      abandon()
      say('Stop file found before going live: stopped.')
      process.exit(0)
    }
    say('Stop file found: stopping after the current chunk...')
    stop.abort()
  }
  if (onAir && handingAt == null) {
    handingAt = handoverAt(runDir)
    if (handingAt != null) say(`Handing over at ${formatNz(handingAt)} (in ${(handingAt - Date.now() / 1000).toFixed(0)} s)`)
  }
}, 1000)
const statusTimer = setInterval(() => status(stop.signal.aborted ? 'stopping' : 'live'), 5000)

const clock = (t) => `${nzClock(t)} ${nzZone(t)}`
// A takeover planned further ahead (a quiet moment) waits, so it renders only shortly before T and
// says it's ready only then: if it fails meanwhile, the old one never stops.
if (previous && start - prepare > Date.now() / 1000 + 1) {
  say(`Waiting until ${formatNz(start - prepare)} to render; pid ${previous.pid} streams until ${formatNz(start)}`)
  while (Date.now() / 1000 < start - prepare) {
    if (!alive(previous.pid)) {
      abandon()
      console.error(`pid ${previous.pid} stopped before the handover: starting again.`)
      process.exit(3)
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
}
if (fade) say(`Crossfading from the running config over ${fade.seconds} s from ${formatNz(start)}`)
try {
  const result = await runStream({
    soundscape,
    render: fade ? crossfadeRenderer({ old: fade, from: start, to: start + fade.seconds }) : undefined,
    mainConfig: cfg,
    output,
    videoLoop,
    seconds: minutes * 60,
    realtime,
    bufferChunks,
    workers,
    slots,
    audioBitrate: stream.audioBitrate,
    leadIn: realtime && !aligned ? [2, 4, 8] : null,
    encodeAt: aligned ? start : null,
    signal: stop.signal,
    endAt: () => handingAt,
    onHandedOver: () => {
      // The encoder has closed: the new process may connect now.
      const h = readHandover(runDir)
      if (h?.from === process.pid) writeHandover(runDir, { ...h, state: 'released' })
    },
    onReady: () => {
      if (!previous) return
      if (Date.now() / 1000 > start - READY_NOTICE) {
        abandon()
        console.error(`Not ready in time to take over at ${formatNz(start)}; pid ${previous.pid} streams on.`)
        process.exit(3)
      }
      writeHandover(runDir, { from: previous.pid, to: process.pid, at: start, state: 'ready' })
      say(`Ready to take over at ${formatNz(start)}`)
    },
    // A takeover connects once the old process has let go (one connection per stream key).
    beforeEncode: async () => {
      if (!previous) return
      // on the other ingest: no need to wait, the two connections don't clash
      if (liveKey && ingest !== previous.ingest) return
      if (!(await waitForRelease(previous.pid, RELEASE_WAIT + Math.max(0, start - Date.now() / 1000), { runDir }))) {
        say(`pid ${previous.pid} still running ${RELEASE_WAIT} s after the handover: stopping it`)
        try {
          process.kill(previous.pid, 'SIGTERM')
        } catch {
          /* gone */
        }
        await waitForRelease(previous.pid, 5)
      }
    },
    onLive: () => {
      onAir = true
      if (previous) writeHandover(runDir, { from: previous.pid, to: process.pid, at: start, state: 'done' })
      status('live')
    },
    onChunk: (c) => {
      const day = formatNz(c.from).slice(0, 10)
      if (runLog.chunks.length && day !== (runLog.day ??= formatNz(runLog.chunks[0].from).slice(0, 10))) {
        const next = newRunId()
        Object.assign(runLog, { state: 'continued', next })
        writeRunLog()
        runLog = { ...runLog, id: next, created: Date.now() / 1000, continues: runLog.id, next: undefined, day, state: 'running', chunks: [], result: null }
      }
      runLog.chunks.push({ i: c.index, from: c.from, to: c.to, took: +c.took.toFixed(3), r0: +c.renderStart.toFixed(3), r1: +c.renderEnd.toFixed(3), due: c.dueAt == null ? null : +c.dueAt.toFixed(3) })
      writeRunLogSoon()
    },
    onReconnect: (r) => {
      if (r.lost) say(`Connection lost (${maskSecrets(r.error).slice(0, 200)}); reconnecting`)
      else if (r.ok) say(`Reconnected after ${r.offAir.toFixed(1)} s (attempt ${r.attempt})`)
      else say(`Reconnect attempt ${r.attempt} failed (${r.offAir.toFixed(0)} s off air): ${maskSecrets(r.error).slice(0, 200)}`)
      runLog.reconnects ??= []
      if (r.ok) runLog.reconnects.push({ at: Date.now() / 1000, offAir: +r.offAir.toFixed(1), attempts: r.attempt, error: maskSecrets(r.error).slice(0, 300) })
      writeRunLogSoon()
    },
    onStatus: (st) => {
      last = { chunk: st.chunk, streamTime: st.streamTime, buffered: st.buffered, renderSpeed: st.renderSpeed, underruns: st.underruns, reconnects: st.reconnects, offAirSeconds: st.offAirSeconds, start, lead: aligned ? lead : null, loop: path.basename(loop.file), lateStart: st.lateStart, behind: st.behind }
      say(
        `${clock(st.streamTime)} | chunk ${st.chunk} | ${st.buffered} chunk(s) ready ahead | ` +
          `render ${st.renderSpeed.toFixed(1)}x real time | underruns ${st.underruns}` +
          (st.reconnects ? ` | reconnects ${st.reconnects} (${st.offAirSeconds.toFixed(0)} s off air)` : '') +
          (st.behind > 5 ? ` | ${st.behind.toFixed(0)} s behind the clock: sending can't keep up (upload too slow for the bitrate?)` : ''),
      )
    },
  })
  // Handed over: the status is the new process's now.
  if (result.handedOver == null) status('stopped')
  else say(`Handed over at ${formatNz(result.handedOver)}.`)
  const took = runLog.chunks.map((c) => c.took)
  runLog.result = {
    writtenSeconds: result.writtenSeconds,
    wallSeconds: result.wallSeconds,
    startupSeconds: result.startupSeconds,
    renderSpeed: result.renderSpeed,
    underruns: result.underruns,
    stalledSeconds: result.stalledSeconds,
    reconnects: result.reconnects,
    offAirSeconds: result.offAirSeconds,
    lateStart: result.lateStart,
    stopped: result.stopped,
    summary: summarize(took, { chunk, workers }),
    recommend: recommend(took, { chunk, workers }),
  }
  runLog.state = 'done'
  writeRunLog()
  say(
    `\nDone: ${(result.writtenSeconds / 60).toFixed(1)} min streamed in ${(result.wallSeconds / 60).toFixed(1)} min, ` +
      `startup ${result.startupSeconds.toFixed(1)}s, render ${result.renderSpeed.toFixed(1)}x real time, ` +
      `${result.underruns} underrun(s)${result.underruns ? ` (${result.stalledSeconds.toFixed(1)}s stalled)` : ''}` +
      (result.lateStart ? `, started ${result.lateStart.toFixed(1)} s late` : '') +
      (output !== 'null' && !isRtmp(output) ? `\nWrote ${path.relative(ROOT, output)}` : ''),
  )
  const rec = runLog.result.recommend
  say(rec ? `To stay on the clock with ${workers} worker(s): buffer ${rec.buffer} chunk(s) (${rec.buffer * chunk} s), lead ${rec.lead} s` : 'No buffer up to 40 chunks keeps up on these render times.')
} catch (err) {
  runLog.state = 'error'
  runLog.error = maskSecrets(err.message)
  writeRunLog()
  status('error')
  fail(`Stream failed: ${err.message}`)
} finally {
  clearInterval(ticker)
  clearInterval(statusTimer)
}
