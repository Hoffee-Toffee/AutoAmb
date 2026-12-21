/**
 * AutoAmb Studio: a local web UI over a project folder.
 *
 *   node src/studio/server.js [--port 5177] [--project projects/deadspace]
 *
 * Usually started through its launcher (npm run studio, src/studio/main.js),
 * which can start it again on another project when the Studio switches.
 *
 * Reads the project's JSON on every request (so edits in an editor show up
 * at once), and writes layer files back in the canonical format, after
 * checking them against the schema. Binds to 127.0.0.1 only.
 */
import http from 'http'
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createHash } from 'crypto'
import { spawn } from 'child_process'
import { decodeMono as decodeMonoAt } from '../utils/ffmpeg.js'
import { envelopeOf } from '../utils/envelopes.js'
import { quietRegions, builtInFades, quietLevel, autoCrossfade } from '../utils/quiet.js'
import { renderSeam } from '../utils/seam.js'
import { createReels, soloLayer } from './reels.js'
import os from 'os'
import { readProject, checkLayer, checkProject, defaultProjectDir, resolveLibrary, REPO } from '../project/load.js'
import { compileProject, compileLayer } from '../project/compile.js'
import { formatJson } from '../project/format.js'
import { AUDIT_KINDS, KIND_IDS, layerAudits, auditGaps, recordAudit } from '../project/audits.js'
import { createDirector } from '../director/stateless.js'
import { beatsOf } from '../utils/beats.js'
import { findLoop } from '../utils/autoloop.js'
import { createSoundscape, normalizeLayers, directorKeyOf } from '../engine/soundscape.js'
import { loadAudioFiles, normalizeSets, measurementStore, fileOptions } from '../utils/audio.js'
import { libraryIndex, indexOfRoot, dropIndex, searchLibrary, libraryFolders, resolveListed, fingerprint, toLibPath, isHidden, HIDDEN_FOLDERS, AUDIO_EXT } from '../utils/library.js'
import { runStream } from '../stream/streamer.js'
import { boxHost, setBoxHost, boxStatus, boxStream, boxRemove, boxYoutube, boxYoutubeState, boxLog, deployLog, deployNow, localGit } from './box.js'
import { renderChunk } from '../engine/renderChunk.js'
import { weightAt, getInterpolatedLayerData } from '../utils/intensity.js'
import { readFile, unlink } from 'fs/promises'
import { checkFixes, decode, fixedPath, listenWindow as fixedWindow, loopWindow, seamWindow, parseWav, renderFixed, wavOf } from '../utils/fixes.js'
import { resolveFile, shapeOf } from '../utils/fileOptions.js'
import { ffmpegPath } from '../utils/ffmpeg.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WEB = path.join(HERE, '..', '..', 'studio', 'dist')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const PORT = Number(arg('port', process.env.AUTOAMB_STUDIO_PORT ?? 5177))
const DIR = path.resolve(REPO, arg('project', defaultProjectDir()))
/** The project's name as the page carries it (meta autoamb-project, header X-AutoAmb-Project). */
const PROJECT_TAG = path.basename(DIR).replace(/[^\w.-]/g, '')
const RENDERS = path.join(REPO, 'out/studio')
// Decoded copies of the sounds the transport plays (src/processor/decodeCache.js), shared with local stream runs
// (scripts/stream.js), so a chunk reads where a sound is instead of decoding the file up to there again.
// A file not decoded yet plays from just the slice needed while its copy is made in the background (background).
/** Recent listen renders by address, so seeking in one doesn't render it again (see the request handler). */
const recentBinary = new Map()
const KEEP_BINARY = new Set(['/api/fixes/listen', '/api/seam', '/api/listen/file'])
const DECODE_CACHE = { dir: path.join(REPO, 'out', 'decoded'), mb: 4096, background: true }
const schemas = Object.fromEntries(
  ['project', 'tags', 'layer'].map((n) => [n, JSON.parse(readFileSync(path.join(HERE, '../project/schema', `${n}.schema.json`), 'utf8'))]),
)

/** A compiled layer, published or not (unpublished ones can be edited and played alone, never in the mix). */
const layerIn = (compiled, name) => compiled?.layers[name] ?? compiled?.unpublished?.[name]

function httpError(status, message) {
  return Object.assign(new Error(message), { status })
}
/** Join under a root, refusing anything that escapes it. */
function under(root, rel) {
  const p = path.resolve(root, rel)
  return p.startsWith(path.resolve(root) + path.sep) ? p : null
}

// ── project state (rebuilt whenever the files change) ──
let state = null
const LOOPS_VERSION = 1
const loopMemo = new Map()
async function loopSuggestions(paths, overlap, bed) {
  const s = current()
  const rels = paths.split('|').filter(Boolean)
  if (!rels.length) throw httpError(400, 'paths: a file, or stems joined by |')
  const abs = rels.map((rel) => {
    const a = s.audioDir && under(s.audioDir, rel)
    if (!a || !existsSync(a)) throw httpError(404, `no file ${rel}`)
    return a
  })
  const ov = Math.min(8, Math.max(0.01, Number.isFinite(overlap) ? overlap : 0.05))
  const ids = await Promise.all(abs.map((a) => fingerprint(a, statSync(a).size)))
  const key = createHash('sha1').update(JSON.stringify([LOOPS_VERSION, ids, ov, bed])).digest('hex').slice(0, 20)
  if (loopMemo.has(key)) return loopMemo.get(key)
  const store = path.join(DIR, 'cache', 'loops', `${key}.json`)
  if (existsSync(store)) {
    const kept = JSON.parse(readFileSync(store, 'utf8'))
    loopMemo.set(key, kept)
    return kept
  }
  const decoded = []
  for (const a of abs) decoded.push(await decode(a))
  const rate = decoded[0].rate
  let channels = decoded[0].channels
  if (decoded.length > 1) {
    if (decoded.some((d) => d.rate !== rate)) throw httpError(400, 'stems at different sample rates')
    const n = Math.min(...decoded.map((d) => d.channels[0].length))
    const mix = new Float32Array(n)
    for (const d of decoded) for (const c of d.channels) for (let i = 0; i < n; i++) mix[i] += c[i] / d.channels.length
    channels = [mix]
  }
  const how = bed ? { smooth: 1.5, tolerance: 0.03, maxJump: 1.5 } : {}
  const loop = findLoop(channels, rate, { overlap: ov, ...how, count: 6 })
  const r3 = (x) => Math.round(x * 1000) / 1000
  const out = {
    duration: r3(channels[0].length / rate),
    overlap: ov,
    loops: loop ? [loop, ...(loop.others ?? [])].map((l) => ({ start: r3(l.start), end: r3(l.end), period: r3(l.period), score: r3(l.score), corr: r3(l.corr), jump: Math.round(l.jump * 10) / 10 })) : [],
  }
  mkdirSync(path.dirname(store), { recursive: true })
  writeFileSync(store, JSON.stringify(out))
  loopMemo.set(key, out)
  return out
}

function current() {
  const read = readProject(DIR)
  const key = createHash('sha1').update(JSON.stringify([read.project, read.tags, read.layers, read.fileIds, read.fixes, read.fileSettings])).digest('hex')
  if (state?.key === key) return state
  const audioDir = resolveLibrary(DIR, read.project.library)
  let compiled = null
  let error = null
  try {
    compiled = compileProject(read, { audioDir, cacheDir: path.join(DIR, 'cache') })
  } catch (err) {
    error = err.message
  }
  state = { key, read, compiled, error, audioDir, files: new Map() }
  return state
}
const quietly = async (fn) => {
  const log = console.log
  const warn = console.warn
  console.log = () => {}
  console.warn = () => {}
  try {
    return await fn()
  } finally {
    console.log = log
    console.warn = warn
  }
}
async function filesOf(s, name) {
  if (!s.files.has(name)) {
    const layer = layerIn(s.compiled, name)
    s.files.set(name, quietly(() => loadAudioFiles(name, { ...layer, sets: normalizeSets(layer.sets) }, s.compiled.config)))
  }
  return s.files.get(name)
}
async function allFiles(s) {
  const out = {}
  for (const name of Object.keys(s.compiled.layers)) out[name] = await filesOf(s, name)
  return out
}
/** A seed given by the page (e.g. to hear another run), else the project's own. */
const seedOf = (s, seed) => (seed ? String(seed) : (s.compiled.config.seed ?? 'autoamb'))
function directorOf(s, seed) {
  const key = seedOf(s, seed)
  s.directors ??= new Map()
  if (!s.directors.has(key)) s.directors.set(key, createDirector(normalizeLayers(s.compiled.layers), s.compiled.director, key))
  return s.directors.get(key)
}

// ── drafts: check, save, history (stage 3) ──
// A draft is { "project.json" | "tags.json" | "fileSettings.json" | "layers/<name>.json": json | null }
// (null: delete the layer; no file settings).
const DRAFT_PATH = /^(project\.json|tags\.json|fileSettings\.json|layers\/[a-z0-9_-]+\.json)$/i
const HISTORY = path.join(DIR, 'history')
function mergeRead(read, files) {
  const out = { ...read, layers: { ...read.layers } }
  for (const [p, json] of Object.entries(files ?? {})) {
    if (!DRAFT_PATH.test(p)) throw httpError(400, `not a project file: ${p}`)
    if (p === 'project.json') out.project = json
    else if (p === 'tags.json') out.tags = json ?? {}
    else if (p === 'fileSettings.json') out.fileSettings = json ?? {}
    else if (json == null) delete out.layers[p.slice(7, -5)]
    else out.layers[p.slice(7, -5)] = json
  }
  return out
}
const onDisk = (p) => {
  const f = path.join(DIR, p)
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null
}
const sameJson = (a, b) => (a == null && b == null) || (a != null && b != null && formatJson(a) === formatJson(b))
/** fileSettings.json with nothing in it is the same as no file (the page may hold either). */
const noneIfEmpty = (p, json) => (p === 'fileSettings.json' && json && typeof json === 'object' && !Object.keys(json).length ? null : json ?? null)
/** Problems a draft has that the disk doesn't (so old problems never block a save). */
function draftProblems(s, files) {
  const merged = mergeRead(s.read, files)
  const before = new Set(s.read.problems.map((p) => `${p.file}\n${p.message}`))
  const problems = checkProject(merged).filter((p) => !before.has(`${p.file}\n${p.message}`))
  let error = null
  if (!problems.length) {
    try {
      compileProject(merged, { audioDir: s.audioDir, cacheDir: path.join(DIR, 'cache') })
    } catch (err) {
      error = err.message
    }
  }
  return { problems, error }
}
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '-').slice(0, 19)

// ── library (stage 3): waveforms, measuring, copies ──
const RATE = 8000
const FRAME = 400 // 50 ms at 8 kHz
const waveforms = new Map() // "folder/file:mtime" → result
const decodeMono = (file) => decodeMonoAt(file, RATE)
// The last few files decoded for the editor's zoom (8 kHz mono), by path and time.
const monos = new Map()
async function monoFor(rel) {
  const s = current()
  const file = s.audioDir && rel && under(s.audioDir, rel)
  if (!file || !existsSync(file)) throw httpError(404, `no file ${rel}`)
  const key = `${rel}:${statSync(file).mtimeMs}`
  if (!monos.has(key)) {
    monos.set(key, await decodeMono(file))
    if (monos.size > 4) monos.delete(monos.keys().next().value)
  }
  return monos.get(key)
}
/**
 * A file's waveform (min/max per bucket) and how its ends sound: `head` /
 * `tail` are the seconds at each end quieter than the file's body (more than
 * 12 dB under its median 50 ms level), `silentHead` / `silentTail` the
 * seconds under -60 dBFS. A looping layer dips by head + tail at each join.
 */
async function waveformOf(rel, buckets = 600) {
  const s = current()
  const file = s.audioDir && rel && under(s.audioDir, rel)
  if (!file || !existsSync(file)) throw httpError(404, `no file ${rel}`)
  const key = `${rel}:${statSync(file).mtimeMs}:${buckets}`
  if (waveforms.has(key)) return waveforms.get(key)
  const x = await decodeMono(file)
  const n = x.length
  const peaks = []
  for (let b = 0; b < buckets; b++) {
    const lo = Math.floor((b * n) / buckets)
    const hi = Math.max(lo + 1, Math.floor(((b + 1) * n) / buckets))
    let mn = 0
    let mx = 0
    for (let i = lo; i < hi && i < n; i++) {
      if (x[i] < mn) mn = x[i]
      if (x[i] > mx) mx = x[i]
    }
    peaks.push([Math.round(mn * 1000) / 1000, Math.round(mx * 1000) / 1000])
  }
  const levels = []
  for (let i = 0; i + FRAME <= n; i += FRAME) {
    let sum = 0
    for (let j = i; j < i + FRAME; j++) sum += x[j] * x[j]
    levels.push(sum > 0 ? 10 * Math.log10(sum / FRAME) : -120)
  }
  const sorted = [...levels].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)] ?? -120
  const run = (list, quiet) => {
    let k = 0
    while (k < list.length && quiet(list[k])) k++
    return Math.round(((k * FRAME) / RATE) * 100) / 100
  }
  const body = (l) => l < median - 12
  const silent = (l) => l < -60
  const out = {
    duration: n / RATE,
    peaks,
    head: run(levels, body),
    tail: run([...levels].reverse(), body),
    silentHead: run(levels, silent),
    silentTail: run([...levels].reverse(), silent),
  }
  waveforms.set(key, out)
  if (waveforms.size > 500) waveforms.delete(waveforms.keys().next().value)
  return out
}
/** A library file's level envelope (cached by fingerprint in the project's cache/envelopes). */
async function envelopeFor(rel) {
  const s = current()
  const file = s.audioDir && rel && under(s.audioDir, rel)
  if (!file || !existsSync(file)) throw httpError(404, `no file ${rel}`)
  return envelopeOf(file, path.join(DIR, 'cache'))
}
// The copies scan (scripts/duplicates.js) runs as its own process.
let copiesScan = null // { started, done, error }
function rescanCopies() {
  if (copiesScan && !copiesScan.done) return copiesScan
  copiesScan = { started: Date.now(), done: false, error: null }
  const p = spawn(process.execPath, [path.join(REPO, 'scripts/duplicates.js')], { cwd: REPO, env: { ...process.env, AUTOAMB_PROJECT: DIR }, stdio: 'ignore' })
  p.on('close', (code) => {
    copiesScan.done = true
    if (code !== 0) copiesScan.error = `the scan exited with code ${code}`
  })
  p.on('error', (err) => {
    copiesScan.done = true
    copiesScan.error = err.message
  })
  return copiesScan
}

// ── jobs: long tasks in their own process (pack builds, pushes, As-heard renders) ──
const jobs = new Map() // id → { id, kind, label, started, done, error, log, result }
let jobCounter = 0
function runJob(kind, label, args, { result = null, onDone = () => {}, keep = () => true } = {}) {
  const id = `${kind}-${++jobCounter}`
  const job = { id, kind, label, started: Date.now(), done: false, error: null, log: [], result }
  jobs.set(id, job)
  const p = spawn(process.execPath, args, { cwd: REPO, env: { ...process.env, AUTOAMB_PROJECT: DIR } })
  const take = (b) => {
    for (const line of String(b).split(/\r?\n/)) if (line.trim() && keep(line)) job.log.push(line.slice(0, 300))
    if (job.log.length > 200) job.log.splice(0, job.log.length - 200)
  }
  p.stdout.on('data', take)
  p.stderr.on('data', take)
  p.on('error', (err) => Object.assign(job, { done: true, error: err.message }))
  p.on('close', (code) => {
    job.done = true
    if (code !== 0) job.error = job.log.filter((l) => /error/i.test(l)).at(-1) ?? `exited with code ${code}`
    else onDone(job)
  })
  while (jobs.size > 50) jobs.delete(jobs.keys().next().value)
  return job
}

// ── marks (E5): stored in the project, with state and the pack they were heard on ──
const MARKS = path.join(DIR, 'marks.json')
const MARK_STATES = ['open', 'fixed', 'file-problem', 'wont-fix']
const markId = (m) => `${Math.round(Number(m.streamTime) * 1000)}`
function readMarks() {
  return existsSync(MARKS) ? JSON.parse(readFileSync(MARKS, 'utf8')).marks : []
}
function writeMarks(marks) {
  writeFileSync(MARKS, formatJson({ marks: marks.sort((a, b) => a.streamTime - b.streamTime) }))
}
/** Bring in marks pulled from the phone (out/marks/*.json) that the project doesn't have yet. */
function importMarks() {
  const dir = path.join(REPO, 'out/marks')
  const marks = readMarks()
  const have = new Set(marks.map((m) => m.id))
  let added = 0
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      for (const m of JSON.parse(readFileSync(path.join(dir, f), 'utf8'))) {
        const id = markId(m)
        if (have.has(id)) continue
        have.add(id)
        added++
        marks.push({ id, streamTime: m.streamTime, wallTime: m.wallTimeIso, pack: m.pack, seed: m.seed, engine: m.engine, note: m.note ?? '', state: 'open', comment: '', fixedIn: null })
      }
    }
  }
  if (added || !existsSync(MARKS)) writeMarks(marks)
  return added
}

// ── packs ──
const PACKS = path.join(REPO, 'out/packs')
function listPacks() {
  if (!existsSync(PACKS)) return []
  return readdirSync(PACKS)
    .filter((n) => existsSync(path.join(PACKS, n, 'manifest.json')))
    .map((n) => JSON.parse(readFileSync(path.join(PACKS, n, 'manifest.json'), 'utf8')))
    .sort((a, b) => Date.parse(a.created) - Date.parse(b.created))
}
/**
 * The pack a mark was heard on: its own if it is on this PC, else the last
 * pack built before the mark with the same engine commit, else the first one
 * after (said: it may not be what played).
 */
function packFor(mark) {
  const packs = listPacks()
  const own = packs.find((p) => p.name === mark.pack)
  if (own) return { pack: own.name, exact: true, why: `the pack it was heard on (${own.name})` }
  const t = Number(mark.streamTime) * 1000
  const same = packs.filter((p) => p.autoamb?.commit === mark.engine)
  const before = same.filter((p) => Date.parse(p.created) <= t).at(-1)
  if (before) return { pack: before.name, exact: false, why: `${mark.pack} isn't on this PC; ${before.name} was the last pack built before the mark with the same engine` }
  const after = (same.length ? same : packs).find((p) => Date.parse(p.created) > t)
  if (after) return { pack: after.name, exact: false, why: `${mark.pack} isn't on this PC, and no pack was built before the mark; ${after.name} (built after it) may differ from what played` }
  return null
}
const asHeard = new Map() // "pack|start|seconds" → job id

// ── the Listen window ──
const thin = (env, n = 12) => {
  if (!env?.length) return []
  if (env.length <= n) return env.map((p) => [Math.round(p.time * 100) / 100, Math.round(p.volume * 1e4) / 1e4])
  return Array.from({ length: n }, (_, i) => env[Math.round((i * (env.length - 1)) / (n - 1))]).map((p) => [Math.round(p.time * 100) / 100, Math.round(p.volume * 1e4) / 1e4])
}
async function listenWindow(v, seed, from, to) {
  const { sc, cfg } = await scapeFor(v, { mode: 'mix' }, seed)
  const d = sc.director
  const c = v.compiled
  const events = sc.eventsInWindow(from, to)
  const lanes = {}
  for (const e of events) {
    const lane = (lanes[e.layer] ??= { events: [] })
    lane.events.push({
      start: Math.round(e.start * 1000) / 1000,
      duration: Math.round(e.duration * 1000) / 1000,
      set: e.set,
      file: e.filename,
      peak: Math.round(Math.max(0, ...(e.volumeEnvelope ?? []).map((p) => p.volume)) * 1e4) / 1e4,
      env: thin(e.volumeEnvelope),
      fadeIn: e.fadeIn ?? 0,
      fadeOut: e.fadeOut ?? 0,
      pan: e.pan ?? null,
      pitch: e.pitchSpeedFactor ?? null,
    })
  }
  const step = Math.max(1, Math.round((to - from) / 200))
  const times = []
  for (let t = from; t <= to; t += step) times.push(t)
  const activations = d.activationsInRange(from, to).map((a) => ({ layer: a.layer, lane: a.lane, start: a.activationTime, end: a.retirement, ...(a.companion ? { partner: a.partner.layer } : {}) }))
  const shown = new Set([...Object.keys(lanes), ...activations.map((a) => a.layer), ...Object.keys(c.layers).filter((n) => c.layers[n].isConstant)])
  for (const n of shown) {
    const lane = (lanes[n] ??= { events: [] })
    lane.constant = Boolean(c.layers[n].isConstant)
    lane.intensity = times.map((t) => (d.presenceAt(n, t) > 0 ? Math.round(d.intensityAt(n, t) * 1000) / 1000 : null))
    lane.presence = times.map((t) => Math.round(d.presenceAt(n, t) * 1000) / 1000)
  }
  const epoch = cfg.config.constantEpoch ?? 300
  const joins = []
  for (let t = Math.ceil(from / epoch) * epoch; t < to; t += epoch) joins.push(t)
  const marks = readMarks().filter((m) => m.streamTime >= from && m.streamTime <= to)
  return { from, to, times, global: times.map((t) => Math.round(d.globalAt(t) * 1000) / 1000), highs: d.highsInRange(from, to), cuts: d.cutsInRange(from, to), activations, lanes, joins, epoch, marks }
}
/** When something next happens, from `t`: a cut, a high, an epoch join, or a layer's next turn. */
async function nextOf(v, seed, what, t, layer) {
  const { sc, cfg } = await scapeFor(v, { mode: 'mix' }, seed)
  const d = sc.director
  const horizon = t + 24 * 3600
  if (what === 'cut') return d.cutsInRange(t + 1, horizon)[0]?.time ?? null
  if (what === 'high') return d.highsInRange(t + 1, horizon).map((h) => h.start).filter((s) => s > t)[0] ?? null
  if (what === 'join') {
    const e = cfg.config.constantEpoch ?? 300
    return Math.floor(t / e + 1) * e
  }
  if (what === 'layer') {
    for (let a = t; a < horizon; a += 3600) {
      const hit = d.activationsInRange(a, a + 3600).find((x) => x.layer === layer && x.activationTime > t)
      if (hit) return hit.activationTime
    }
    return null
  }
  throw httpError(400, `next what? ${what}`)
}

// ── forecasts and "why / when it plays" (stage 5, E3) ──
const directorOfVersion = (v, seed) => {
  v.directors ??= new Map()
  if (!v.directors.has(seed)) v.directors.set(seed, createDirector(normalizeLayers(v.compiled.layers), v.compiled.director, seed))
  return v.directors.get(seed)
}
/** Seconds of [t0, t1) each layer is on (activations; constants all of it). */
function sharesOf(v, d, t0, t1) {
  const span = t1 - t0
  const on = {}
  for (const [n, l] of Object.entries(v.compiled.layers)) if (l.isConstant) on[n] = span
  for (const a of d.activationsInRange(t0, t1)) on[a.layer] = (on[a.layer] ?? 0) + Math.min(t1, a.retirement) - Math.max(t0, a.activationTime)
  return Object.fromEntries(Object.entries(on).map(([n, s]) => [n, Math.round((s / span) * 1e4) / 1e4]))
}
/** What the director would do over the next hours: the global curve, highs, cuts, stingers and shares of time. */
function forecast(v, seed, from, hours) {
  const d = directorOfVersion(v, seed)
  const c = v.compiled
  const to = from + hours * 3600
  const step = Math.max(10, Math.round((hours * 3600) / 720))
  const times = []
  for (let t = from; t <= to; t += step) times.push(t)
  const fine = []
  for (let t = from; t < to; t += 10) fine.push(d.globalAt(t))
  const highs = d.highsInRange(from, to).filter((h) => h.start >= from)
  const cuts = d.cutsInRange(from, to)
  const triggered = Object.keys(c.layers).filter((n) => c.layers[n].trigger)
  const shares = sharesOf(v, d, from, to)
  const tags = {}
  for (const [n, l] of Object.entries(c.layers)) for (const t of l.tags ?? []) (tags[t] ??= []).push({ layer: n, share: shares[n] ?? 0 })
  const dynamic = Object.keys(c.layers).filter((n) => !c.layers[n].isConstant && !c.layers[n].trigger)
  const W = dynamic.reduce((s, n) => s + (c.layers[n].pickWeight ?? 1), 0)
  const lanes = d.lanes // base lanes (high lanes open only during highs; see the density curve)
  const expected = Object.fromEntries(dynamic.map((n) => [n, Math.round(Math.min(1, (lanes * (c.layers[n].pickWeight ?? 1)) / W) * 1e4) / 1e4]))
  return {
    from, to, hours, times,
    global: times.map((t) => Math.round(d.globalAt(t) * 1000) / 1000),
    highs: highs.map((h) => ({ start: h.start, end: h.end, level: h.level, cut: Boolean(h.cut) })),
    cuts: cuts.map((x) => ({ time: x.time, level: x.level })),
    stats: {
      highsPerHour: Math.round((highs.length / hours) * 10) / 10,
      above15: Math.round((fine.filter((g) => g > 1.5).length / fine.length) * 1000) / 1000,
      cutsPerHour: Math.round((cuts.length / hours) * 10) / 10,
      stingersPerHour: Math.round(((cuts.length * triggered.length) / hours) * 10) / 10,
      lanes,
    },
    shares,
    expected,
    tags,
  }
}
/**
 * Why and when a layer plays over the next hours (E3): share of time
 * (expected vs forecast), its turns, the turns it lost and why, and spans
 * where it was on but silent, with a likely reason.
 */
async function whyWhen(v, seed, name, from, hours, part) {
  const c = v.compiled
  const layer = c.layers[name]
  if (!layer && c.unpublished?.[name]) throw httpError(409, `${name} is unpublished: unpublished layers are left out of the mix, so the director never picks it. Publish it to see when it would play.`)
  if (!layer) throw httpError(404, `no layer ${name}`)
  const d = directorOfVersion(v, seed)
  const to = from + hours * 3600
  const f = forecast(v, seed, from, hours)
  const out = { layer: name, from, to, hours, share: f.shares[name] ?? 0, expected: f.expected[name] ?? null, kind: layer.isConstant ? 'always' : layer.trigger ? 'cut' : 'director' }

  if (layer.trigger) {
    // A stinger: which highs could cut, which did, and whether it had a set for the cut's size.
    const cut = c.director.global?.highs?.cut ?? {}
    const highs = d.highsInRange(from, to).filter((h) => h.holdEnd >= from && h.holdEnd < to)
    const raw = d.rawCutsInRange(from, to)
    const fired = d.cutsInRange(from, to)
    const firedAt = new Set(fired.map((x) => x.time))
    const rawAt = new Set(raw.map((x) => x.time))
    const sets = Object.keys(layer.sets ?? {})
    out.cuts = highs.map((h) => {
      let reason = null
      if (h.level < (cut.minPeak ?? Infinity)) reason = `below minPeak (${h.level.toFixed(2)} < ${cut.minPeak})`
      else if (!h.cut) reason = `no cut this time (chance ${cut.chance})`
      else if (!rawAt.has(h.holdEnd)) reason = 'inside a bigger high (no audible drop)'
      else if (!firedAt.has(h.holdEnd)) reason = `the music wasn't clearly playing (cut.audible ${cut.audible ?? 0.6})`
      else if (!sets.some((s) => weightAt(layer, s, h.level) > 0)) reason = `no set on at this size (${h.level.toFixed(2)})`
      return { time: h.holdEnd, level: h.level, played: reason === null, reason }
    })
    out.next = out.cuts.find((x) => x.played)?.time ?? null
    return out
  }

  if (!layer.isConstant) {
    const acts = d.activationsInRange(from, to).filter((a) => a.layer === name)
    out.turns = acts.map((a) => ({ start: a.activationTime, end: a.retirement, lane: a.lane }))
    out.next = acts.find((a) => a.activationTime >= from)?.activationTime ?? null
    // Lost turns: pieces where it was passed over for a reason other than the running order.
    const lost = []
    const counts = { order: 0, busy: 0, 'tag-limit': 0, excluded: 0, chance: 0, intensity: 0, pair: 0 }
    for (const p of d.choicesInRange(from, to)) {
      const x = p.passed.find((q) => q.layer === name)
      if (!x) continue
      counts[x.why.reason] = (counts[x.why.reason] ?? 0) + 1
      if (x.why.reason === 'order') continue
      const why = { ...x.why }
      if (why.reason === 'tag-limit') why.heldBy = d.tagHolders(why.tag, p.lane, p.start, p.end)
      if (why.reason === 'excluded') why.heldBy = d.tagHolders(why.by, p.lane, p.start, p.end)
      lost.push({ start: p.start, end: p.end, lane: p.lane, chosen: p.chosen, ...why })
    }
    out.lost = lost.slice(0, 200)
    out.lostCounts = counts
  } else {
    out.next = from
  }
  // "On but silent" plans every sound of its turns, which can take many
  // seconds: it is asked for separately (part: 'silent').
  out.silentChecked = layer.isConstant ? 1800 : null
  if (part !== 'silent') return out
  return { layer: name, silent: await silentSpans(v, d, seed, name, from, out.turns), silentChecked: out.silentChecked }
}

/** On but silent: gaps of 60 s or more inside its turns in the next 6 h (always-on: the first 30 minutes). Planning every sound is slow, so it looks no further. */
const SILENT_HOURS = 6
async function silentSpans(v, d, seed, name, from, turns) {
  const c = v.compiled
  const layer = c.layers[name]
  const spans = layer.isConstant ? [{ start: from, end: from + 1800 }] : turns.filter((t) => t.start < from + SILENT_HOURS * 3600).map((t) => ({ start: t.start, end: Math.min(t.end, from + SILENT_HOURS * 3600) }))
  const files = await filesFor(c, name)
  const solo = { ...c, layers: { [name]: layer }, config: { ...c.config, seed, outDir: path.join(RENDERS, '_chunks') } }
  // The same director the mix makes for itself, so these plans are shared with playback.
  const sc = createSoundscape(solo, { [name]: files }, { director: d, planCache, directorKey: directorKeyOf(c.director, normalizeLayers(c.layers)) })
  const setsWithFiles = Object.keys(layer.sets ?? {}).filter((s) => files.validFiles[s]?.length)
  const silent = []
  for (const sp of spans.slice(0, 60)) {
    const ev = sc.eventsInWindow(sp.start, sp.end).sort((a, b) => a.start - b.start)
    let t = sp.start
    const gaps = []
    for (const e of ev) {
      if (e.start - t >= 60) gaps.push([t, e.start])
      t = Math.max(t, e.start + e.duration)
    }
    if (sp.end - t >= 60) gaps.push([t, sp.end])
    for (const [a, b] of gaps) {
      const mid = (a + b) / 2
      const i = d.intensityAt(name, mid)
      const on = Object.keys(layer.sets ?? {}).filter((s) => weightAt(layer, s, i) > 0)
      let reason
      if (!setsWithFiles.length) reason = 'no set matches any files'
      else if (!on.length) reason = `every set is off at intensity ${i.toFixed(2)}`
      else if (!on.some((s) => setsWithFiles.includes(s))) reason = `the sets on at ${i.toFixed(2)} (${on.join(', ')}) match no files`
      else if (d.cutsInRange(a - 30, b).length && layer.onCut === 'stop') reason = 'stopped by a cut'
      else if (layer.wholeFiles && ev.length === 0) reason = "no whole file fits in the turn"
      else {
        const sp2 = on.map((s) => getInterpolatedLayerData(layer, i, s).frequency).filter((fq) => fq > 0).map((fq) => 1 / fq)
        reason = sp2.length ? `spacing ~${Math.round(Math.min(...sp2))} s at intensity ${i.toFixed(2)}` : `no spacing at intensity ${i.toFixed(2)}`
        if (sp2.length && Math.min(...sp2) > sp.end - sp.start) reason = `spacing (${Math.round(Math.min(...sp2))} s) is longer than the turn`
      }
      silent.push({ start: a, end: b, reason })
    }
  }
  return silent
}

// ── versions (stage 2: the transport plays drafts) ──
// A version is the project on disk with some files replaced by the page's
// draft ({ "layers/x.json": json | null, "tags.json": ..., "project.json": ... }).
// Each is compiled once and kept (a few at a time); "saved" is the disk itself.
const versions = new Map() // key → { key, read, compiled, error }
const VERSIONS_KEPT = 12
function versionOf(key) {
  if (!key || key === 'saved') return current()
  const v = versions.get(key)
  if (!v) throw httpError(410, 'that version is gone: send the draft again')
  return v
}
function makeVersion(files) {
  const s = current()
  const read = mergeRead(s.read, files)
  const full = createHash('sha1').update(JSON.stringify([read.project, read.tags, read.layers, read.fileIds, read.fixes, read.fileSettings])).digest('hex')
  if (full === s.key) return { key: 'saved', s }
  const key = full.slice(0, 16)
  if (!versions.has(key)) {
    let compiled = null
    let error = null
    try {
      compiled = compileProject(read, { audioDir: s.audioDir, cacheDir: path.join(DIR, 'cache') })
    } catch (err) {
      error = err.message
    }
    versions.set(key, { key, read, compiled, error, audioDir: s.audioDir })
    while (versions.size > VERSIONS_KEPT) versions.delete(versions.keys().next().value)
  }
  return { key, s: versions.get(key) }
}
// Loaded files depend only on a layer's folder and sets, so versions share them.
const loaded = new Map()
function filesFor(compiled, name) {
  const layer = layerIn(compiled, name)
  const sets = normalizeSets(layer.sets)
  const k = JSON.stringify([layer.category, sets])
  if (!loaded.has(k)) {
    const p = quietly(() => loadAudioFiles(name, { ...layer, sets }, compiled.config))
    p.catch(() => loaded.delete(k))
    loaded.set(k, p)
  }
  // a file's own settings can differ between versions: its options follow this one's
  return loaded.get(k).then((f) => {
    const gone = new Set(f.missing ?? [])
    const found = new Map(Object.values(sets).flat().filter((x) => typeof x === 'string' && !gone.has(x)).map((x) => [x, f.moved?.[x] ?? x]))
    return { ...f, options: fileOptions({ ...layer, sets }, found, compiled.config.fileSettings) }
  })
}
/**
 * One layer alone along a drawn shape (keys [[seconds, intensity], ...],
 * joined by straight lines, held past the ends), not the director: always on,
 * one epoch; a trigger layer (stingers) plays its sounds in turn, 2 s apart,
 * so the shape picks the sets.
 */
const SHAPE_T = 1_764_000_000 // on the chunk and epoch grids
function soloSetup(compiled, name, keys, seed) {
  const base = layerIn(compiled, name)
  if (!base) throw httpError(400, `no layer '${name}'`)
  const level = (t) => {
    const x = t - SHAPE_T
    if (x <= keys[0][0]) return keys[0][1]
    for (let i = 1; i < keys.length; i++) {
      const [t0, v0] = keys[i - 1]
      const [t1, v1] = keys[i]
      if (x <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (x - t0)) / (t1 - t0) : v1
    }
    return keys.at(-1)[1]
  }
  // No rhythm splicing: there is no earlier epoch to line up with (and
  // planning one would cost a whole hour of the layer before the first sound).
  const layer = soloLayer(base)
  const cfg = {
    ...compiled,
    director: {},
    layers: { [name]: layer },
    config: { ...compiled.config, seed, startTime: SHAPE_T, constantEpoch: 3600, outDir: path.join(RENDERS, '_chunks') },
  }
  const director = { intensityAt: (_, t) => level(t), activationsInRange: () => [] }
  return { cfg, director }
}
const cleanKeys = (keys, len = 3600) =>
  (keys?.length ? keys : [[0, 1]])
    .map(([t, v]) => [Math.max(0, Math.min(len, Number(t))), Math.max(0, Math.min(2, Number(v)))])
    .sort((a, b) => a[0] - b[0])
// Soundscapes per (version, what, seed): their planning caches make the next
// chunk cheaper, so the recent ones are kept.
const scapes = new Map()
// Planned sounds shared across versions: an edit replans only what it touched.
const planCache = { chains: new Map(), rhythm: new Map() }
async function scapeFor(v, what, seed) {
  const k = JSON.stringify([v.key, what, seed])
  if (scapes.has(k)) {
    const hit = scapes.get(k)
    scapes.delete(k)
    scapes.set(k, hit)
    return hit
  }
  const c = v.compiled
  let out
  if (what.mode === 'solo') {
    const { cfg, director } = soloSetup(c, what.layer, cleanKeys(what.keys), seed)
    const files = { [what.layer]: await filesFor(c, what.layer) }
    const sc = createSoundscape(cfg, files, { director, planCache, directorKey: JSON.stringify(['shape', what.keys]), notBefore: SHAPE_T })
    // Some of its sets only (a stem alone): the plan is the whole layer's, so it's shared.
    const keep = Array.isArray(what.sets) && what.sets.length ? new Set(what.sets.map(String)) : null
    out = { cfg, sc: keep ? { eventsInWindow: (t0, t1) => sc.eventsInWindow(t0, t1).filter((e) => keep.has(String(e.set))) } : sc, offset: SHAPE_T }
  } else {
    // Solo / mute leave the plan alone (so it is shared) and drop sounds.
    const solo = what.solo?.length ? new Set(what.solo) : null
    const mute = new Set(what.mute ?? [])
    const cfg = { ...c, config: { ...c.config, seed, outDir: path.join(RENDERS, '_chunks') } }
    const files = {}
    for (const n of Object.keys(c.layers)) files[n] = await filesFor(c, n)
    const full = createSoundscape(cfg, files, { planCache })
    const keep = (e) => !mute.has(e.layer) && (!solo || solo.has(e.layer))
    out = { cfg, sc: solo || mute.size ? { eventsInWindow: (t0, t1) => full.eventsInWindow(t0, t1).filter(keep) } : full, offset: 0 }
  }
  scapes.set(k, out)
  while (scapes.size > 8) scapes.delete(scapes.keys().next().value)
  return out
}
let chunkCounter = 0

// ── the library: files by path, search, moves (LIBRARY-SPEC.md) ──
/** The library index (shared; `refresh` looks at the disk again). */
async function libIndex(s, refresh = false) {
  if (!s.audioDir || !existsSync(s.audioDir)) throw httpError(400, 'the library folder is not on this machine (autoamb.local.json)')
  return libraryIndex(s.audioDir, path.join(DIR, 'cache'), { refresh })
}
const libStore = () => measurementStore(path.join(DIR, 'cache'), 'library')
/** A library path from the page, checked to stay inside the library. */
function libPath(s, p) {
  const rel = toLibPath(String(p ?? '')).replace(/\/+$/, '')
  const abs = rel && s.audioDir && under(s.audioDir, rel)
  if (!abs) throw httpError(400, `not a library path: ${p}`)
  return { rel, abs }
}
/** 'path' → the other files with the same audio (npm run duplicates). */
/**
 * Copies by path: { group, size, keep, keeper }. One file per group is kept
 * (shown when copies are hidden): one a layer uses, else the first by path.
 * Read once per duplicates.json and project state (the file is several MB).
 */
let dupeCache = { key: null, map: new Map() }
function duplicatesOf(s) {
  const file = s.compiled && path.join(s.compiled.config.cacheDir, 'duplicates.json')
  if (!file || !existsSync(file)) return new Map()
  const key = `${statSync(file).mtimeMs}|${s.key}`
  if (dupeCache.key === key) return dupeCache.map
  const used = new Set(listedIn(s.read.layers))
  const map = new Map()
  JSON.parse(readFileSync(file, 'utf8')).groups.forEach((g, i) => {
    const all = g.files.map((f) => f.file).sort()
    const keeper = all.find((f) => used.has(f)) ?? all[0]
    for (const f of all) map.set(f, { group: i, size: all.length, keep: f === keeper, keeper })
  })
  dupeCache = { key, map }
  return map
}
/** What the page shows for a file: length, loudness, copies (and, if not where it was, where it is now). */
function fileRow(p, f, store, dupes) {
  const m = store.data.files[p]
  const d = dupes.get(p)
  // copies: how many other files have the same sound; copyOf: the one kept when copies are hidden.
  return { path: p, size: f?.size ?? null, duration: m?.valid ? m.duration : null, loudness: m?.loudness ?? null, copies: d ? d.size - 1 : 0, group: d?.group ?? null, copyOf: d && !d.keep ? d.keeper : null }
}
/** Every library path the layers list (draft layers win over the saved ones). */
const listedIn = (layers) => [...new Set(Object.values(layers).flatMap((j) => Object.values(j?.sets ?? {}).flatMap((st) => st.files ?? [])))]
/**
 * Keep files.json (path → fingerprint) in step with the layers: every listed
 * file gets its id, so it can be found after a move or rename. Ids of files
 * no layer lists any more are dropped.
 */
async function recordIds(layers) {
  const s = current()
  const file = path.join(DIR, 'files.json')
  const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const next = {}
  for (const p of listedIn(layers).sort()) {
    if (old[p]) next[p] = old[p]
    else if (s.audioDir && existsSync(path.join(s.audioDir, p))) next[p] = await fingerprint(path.join(s.audioDir, p))
  }
  if (JSON.stringify(next) !== JSON.stringify(old)) writeFileSync(file, formatJson(next))
}
/** Rename, retrying for a moment: Windows refuses while anything (a scan, antivirus) has a file open. */
function renameRetrying(from, to) {
  for (let i = 0; ; i++) {
    try {
      return renameSync(from, to)
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || i >= 20) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}
/** Move a file or folder inside the library; returns { old path: new path } for every audio file moved. */
function moveInLibrary(s, from, to) {
  const a = libPath(s, from)
  const b = libPath(s, to)
  if (!existsSync(a.abs)) throw httpError(404, `no ${a.rel} in the library`)
  if (existsSync(b.abs)) throw httpError(409, `${b.rel} already exists`)
  if (b.rel === a.rel || b.rel.startsWith(`${a.rel}/`)) throw httpError(400, "a folder can't move into itself")
  const isDir = statSync(a.abs).isDirectory()
  if (!isDir && !AUDIO_EXT.test(b.rel)) throw httpError(400, 'keep the file extension (.ogg, .mp3, ...)')
  mkdirSync(path.dirname(b.abs), { recursive: true })
  renameRetrying(a.abs, b.abs)
  const moved = {}
  const index = indexOfRoot(s.audioDir)
  for (const p of index ? index.files.keys() : []) {
    if (p === a.rel) moved[p] = b.rel
    else if (isDir && p.startsWith(`${a.rel}/`)) moved[p] = b.rel + p.slice(a.rel.length)
  }
  if (!isDir && !moved[a.rel]) moved[a.rel] = b.rel
  // files.json: the moved files keep their ids under the new paths.
  const file = path.join(DIR, 'files.json')
  if (existsSync(file)) {
    const ids = JSON.parse(readFileSync(file, 'utf8'))
    let changed = false
    for (const [o, n] of Object.entries(moved)) if (ids[o]) (ids[n] = ids[o]), (changed = true)
    if (changed) writeFileSync(file, formatJson(Object.fromEntries(Object.entries(ids).sort())))
  }
  dropIndex(s.audioDir)
  loaded.clear()
  return moved
}

function checked(s, name, json) {
  const problems = checkLayer(json, s.read.tags)
  if (problems.length) throw httpError(400, `${name}: ${problems.join(' · ')}`)
  compileLayer(json)
  return json
}
const writeLayer = (name, json) => writeFileSync(path.join(DIR, 'layers', `${name}.json`), formatJson(json))

// ── API ──
/**
 * One layer alone along keys [[seconds, intensity], ...] (straight lines
 * between), rendered once per (project state, layer, seed, keys) to
 * out/studio/<key>.flac: always on for the whole run (one epoch, no director
 * fades); a trigger layer plays its sounds in turn (soloLayer).
 */
async function auditionRender(s, name, seconds, keys, seed) {
  const key = createHash('sha1').update(JSON.stringify([s.key, 'audition', name, seed, seconds, keys])).digest('hex').slice(0, 16)
  const file = path.join(RENDERS, `${key}.flac`)
  if (!existsSync(file)) {
    const level = (t) => {
      const x = t - SHAPE_T
      if (x <= keys[0][0]) return keys[0][1]
      for (let i = 1; i < keys.length; i++) {
        const [t0, v0] = keys[i - 1]
        const [t1, v1] = keys[i]
        if (x <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (x - t0)) / (t1 - t0) : v1
      }
      return keys.at(-1)[1]
    }
    const cfg = {
      ...s.compiled,
      director: {},
      layers: { [name]: soloLayer(layerIn(s.compiled, name), { rhythm: true }) },
      config: { ...s.compiled.config, seed, startTime: SHAPE_T, constantEpoch: 3600, outDir: path.join(RENDERS, '_chunks') },
    }
    const files = { [name]: await filesOf(s, name) }
    const director = { intensityAt: (_, t) => level(t), activationsInRange: () => [] }
    mkdirSync(RENDERS, { recursive: true })
    const tmp = `${file}.part.flac`
    await quietly(() => runStream({ soundscape: createSoundscape(cfg, files, { director }), mainConfig: cfg, output: tmp, seconds, workers: 3 }))
    renameSync(tmp, file)
  }
  return { key, file }
}

const api = {
  /** Changes whenever any project file does (the page polls it). */
  'GET /api/stamp': async () => ({ key: current().key }),
  'GET /api/project': async () => {
    const s = current()
    return {
      dir: path.relative(REPO, DIR),
      project: s.read.project,
      tags: s.read.tags,
      fileSettings: s.read.fileSettings && Object.keys(s.read.fileSettings).length ? s.read.fileSettings : null,
      layers: s.read.layers,
      problems: s.read.problems,
      error: s.error,
      library: s.audioDir,
      schemas,
      now: Date.now() / 1000,
    }
  },
  'GET /api/layer-files': async (q) => {
    const s = current()
    const layer = layerIn(s.compiled, q.name)
    if (!layer) throw httpError(404, `no layer ${q.name}`)
    const f = await filesOf(s, q.name)
    const sets = {}
    for (const [set, list] of Object.entries(f.validFiles)) {
      sets[set] = list.map((file, i) => ({ file, duration: f.durations[set]?.[i], loudness: f.loudness?.[set]?.[i] }))
    }
    return { sets, moved: f.moved ?? {}, missing: f.missing ?? [] }
  },
  /** The library's folders (with file counts, subfolders included) and how many files it has. */
  'GET /api/lib/folders': async (q) => {
    const index = await libIndex(current(), q.refresh === '1')
    return { root: index.root, files: index.files.size, folders: libraryFolders(index) }
  },
  /**
   * Search the library: every word in the path, under a folder ('' = everywhere).
   * `bin` only when searched inside or `hidden=1`. Up to `limit` rows (default 500).
   */
  'GET /api/lib/search': async (q) => {
    const s = current()
    const index = await libIndex(s)
    const r = searchLibrary(index, String(q.q ?? ''), { under: toLibPath(String(q.under ?? '')), hidden: q.hidden === '1', limit: Math.min(5000, Number(q.limit ?? 500)) })
    const store = await libStore()
    const dupes = duplicatesOf(s)
    return { total: r.total, files: r.files.map((f) => fileRow(f.path, f, store, dupes)) }
  },
  /**
   * Facts about listed files: { path: { exists, movedTo, duration, loudness, copies } }.
   * A file that isn't there is looked up by its fingerprint (files.json) to see where it went.
   */
  'POST /api/lib/info': async (q, body) => {
    const s = current()
    const paths = [...new Set((body?.paths ?? []).map(String))]
    if (!s.audioDir) return Object.fromEntries(paths.map((p) => [p, { path: p, exists: false, movedTo: null }]))
    const { found, moved } = await resolveListed(s.audioDir, path.join(DIR, 'cache'), paths, s.read.fileIds ?? {})
    const store = await libStore()
    const dupes = duplicatesOf(s)
    const out = {}
    for (const p of paths) {
      const now = found.get(p) ?? null
      out[p] = { ...fileRow(now ?? p, null, store, dupes), path: p, exists: now === p, movedTo: moved[p] ?? null }
    }
    return out
  },
  /** Measure (length, loudness) the given files that aren't measured yet. */
  'POST /api/measure': async (q, body) => {
    const s = current()
    const store = await libStore()
    const todo = [...new Set((body?.paths ?? []).map(String))].filter((p) => !store.data.files[p]).slice(0, 2000)
    let next = 0
    const worker = async () => {
      while (next < todo.length) {
        const p = todo[next++]
        const abs = s.audioDir && under(s.audioDir, p)
        if (abs && existsSync(abs)) await store.measure(p, abs).catch(() => null)
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    await store.save()
    const out = {}
    for (const p of body?.paths ?? []) {
      const m = store.data.files[p]
      if (m) out[p] = { duration: m.valid ? m.duration : null, loudness: m.loudness ?? null }
    }
    return { measured: todo.length, files: out }
  },
  /** Look at the library on disk again (after changes made outside the Studio). */
  'POST /api/lib/rescan': async () => {
    const index = await libIndex(current(), true)
    loaded.clear()
    return { files: index.files.size }
  },
  /**
   * Move or rename a file or folder in the library: { from, to }. Returns
   * { moved: { old path: new path } }; the page then updates every layer that
   * lists them (one undoable draft edit). Layers not updated still find the
   * files by fingerprint, with a "moved" warning.
   */
  'POST /api/lib/move': async (q, body) => {
    const s = current()
    await libIndex(s)
    const moved = moveInLibrary(s, body?.from, body?.to)
    const store = await libStore()
    for (const [o, n] of Object.entries(moved)) store.copy(o, n)
    await store.save()
    return { moved }
  },
  /** A new (empty) folder in the library: { path }. */
  'POST /api/lib/mkdir': async (q, body) => {
    const { rel, abs } = libPath(current(), body?.path)
    if (existsSync(abs)) throw httpError(409, `${rel} already exists`)
    mkdirSync(abs, { recursive: true })
    return { ok: true, path: rel }
  },
  /** Reject files: move them into bin (keeping their folders), never delete. { paths } → { moved }. */
  'POST /api/lib/reject': async (q, body) => {
    const s = current()
    const moved = {}
    for (const p of (body?.paths ?? []).map(String)) {
      await libIndex(s)
      if (isHidden(p)) continue
      let to = `${HIDDEN_FOLDERS[0]}/${p}`
      for (let n = 2; existsSync(path.join(s.audioDir, to)); n++) to = `${HIDDEN_FOLDERS[0]}/${p.replace(/(\.[^./]+)$/, ` (${n})$1`)}`
      Object.assign(moved, moveInLibrary(s, p, to))
    }
    const store = await libStore()
    for (const [o, n] of Object.entries(moved)) store.copy(o, n)
    await store.save()
    return { moved }
  },
  /**
   * Bring a file into the library: { folder, name, data (base64), force }.
   * Unless `force`, it isn't written when the library already has the same
   * bytes (exact) or files that may be the same sound (same length within
   * 0.05 s and loudness within 1 LU): those come back for the page to show.
   */
  'POST /api/lib/import': async (q, body) => {
    const s = current()
    const name = path.basename(String(body?.name ?? ''))
    if (!AUDIO_EXT.test(name)) throw httpError(400, `${name || 'that'} isn't an audio file (.ogg, .mp3, .wav, .flac)`)
    const folder = toLibPath(String(body?.folder ?? '')).replace(/\/+$/, '')
    const { rel, abs } = libPath(s, folder ? `${folder}/${name}` : name)
    const bytes = Buffer.from(String(body?.data ?? ''), 'base64')
    if (!bytes.length) throw httpError(400, 'the file is empty')
    if (existsSync(abs)) throw httpError(409, `${rel} already exists`)
    const tmpDir = path.join(DIR, 'cache', 'import')
    mkdirSync(tmpDir, { recursive: true })
    const tmp = path.join(tmpDir, `${Date.now()}-${name}`)
    writeFileSync(tmp, bytes)
    try {
      const index = await libIndex(s)
      const id = await fingerprint(tmp, bytes.length)
      const store = await libStore()
      const exact = index.byId(id)
      let similar = []
      if (!body?.force && !exact.length) {
        const m = await quietly(() => measurementStore(tmpDir, 'import').then((st) => st.measure(name, tmp)))
        if (m?.duration > 0) {
          similar = Object.entries(store.data.files)
            .filter(([p, f]) => f.valid && Math.abs(f.duration - m.duration) <= 0.05 && Number.isFinite(f.loudness) && Number.isFinite(m.loudness) && Math.abs(f.loudness - m.loudness) <= 1 && index.files.has(p))
            .map(([p]) => p)
            .slice(0, 10)
        }
      }
      if (!body?.force && (exact.length || similar.length)) return { written: false, path: rel, exact, similar }
      mkdirSync(path.dirname(abs), { recursive: true })
      renameSync(tmp, abs)
      await libIndex(s, true)
      return { written: true, path: rel, exact, similar }
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp)
    }
  },
  'GET /api/timeline': async (q) => {
    const s = current()
    if (!s.compiled) throw httpError(400, s.error ?? 'project has problems')
    const d = directorOf(s, q.seed)
    const from = Number(q.from)
    const to = Number(q.to)
    const step = Math.max(1, Number(q.step ?? 10))
    const names = Object.keys(s.compiled.layers)
    const acts = d.activationsInRange(from, to).map((a) => ({ layer: a.layer, lane: a.lane, start: a.activationTime, end: a.retirement }))
    const shown = new Set([...names.filter((n) => s.compiled.layers[n].isConstant), ...acts.map((a) => a.layer)])
    const times = []
    for (let t = from; t <= to; t += step) times.push(t)
    const layers = {}
    for (const n of shown) {
      layers[n] = times.map((t) => {
        const p = d.presenceAt(n, t)
        return p > 0 ? [Number(d.intensityAt(n, t).toFixed(3)), Number(p.toFixed(3))] : null
      })
    }
    return {
      times,
      global: times.map((t) => (d.globalAt(t) == null ? null : Number(d.globalAt(t).toFixed(3)))),
      highs: d.highsInRange(from, to),
      cuts: d.cutsInRange(from, to),
      activations: acts,
      layers,
    }
  },
  'GET /api/waveform': async (q) => waveformOf(String(q.path ?? ''), Math.min(2000, Math.max(50, Number(q.buckets ?? 600)))),
  /** Part of a file's waveform, for the editor's zoom: [from, to] seconds in `buckets` min/max pairs (8 kHz mono). */
  'GET /api/waveform/range': async (q, body, req) => {
    const rel = String(q.path ?? '')
    let x = await monoFor(rel)
    let rate = RATE
    const dur = x.length / RATE
    const from = Math.max(0, Number(q.from ?? 0))
    const to = Math.min(dur, Number(q.to ?? dur))
    const buckets = Math.min(4000, Math.max(50, Number(q.buckets ?? 1000)))
    if (!(to > from)) throw httpError(400, 'from / to: seconds, to after from')
    // with fixes (unsaved ones too): the fixed sound's peaks, for up to 10 minutes at a time
    let fixed = false
    let start = 0
    if (q.fixes && to - from <= 600) {
      let list
      try {
        list = JSON.parse(String(q.fixes))
      } catch {
        throw httpError(400, 'fixes: a JSON list')
      }
      const problems = checkFixes(list)
      if (problems.length) throw httpError(400, problems.join('; '))
      if (list.length) {
        const w = parseWav(await fixedWindow(under(current().audioDir, rel), from, to, list, undefined, req?.signal))
        if (w) {
          x = w.channels.length === 1 ? w.channels[0] : w.channels[0].map((v, i) => w.channels.reduce((s2, c) => s2 + c[i], 0) / w.channels.length)
          rate = w.rate
          start = from
          fixed = true
        }
      }
    }
    const a = Math.floor((from - start) * rate)
    const n = Math.max(1, Math.floor((to - start) * rate) - a)
    const peaks = []
    for (let b = 0; b < buckets; b++) {
      const lo = a + Math.floor((b * n) / buckets)
      const hi = Math.max(lo + 1, a + Math.floor(((b + 1) * n) / buckets))
      let mn = 0
      let mx = 0
      for (let i = lo; i < hi && i < x.length; i++) {
        if (x[i] < mn) mn = x[i]
        if (x[i] > mx) mx = x[i]
      }
      peaks.push([Math.round(mn * 1000) / 1000, Math.round(mx * 1000) / 1000])
    }
    return { duration: dur, from, to, peaks, fixed }
  },
  /** Every file's fixes (fixes.json: library path → list). */
  'GET /api/fixes': async () => ({ fixes: current().read.fixes ?? {}, play: current().read.fileSettings ?? {} }),
  /**
   * Save one file's fixes ({ path, fixes: [...] }; an empty list removes them) and build its fixed copy, which
   * everything that plays the file then uses. The file itself never changes. `play` (optional): how the file plays
   * wherever it is used (fileSettings.json): trimStart, trimEnd, fadeIn, fadeOut (s), volume (gain); {} or null removes.
   */
  'PUT /api/fixes': async (q, body) => {
    const s = current()
    const rel = String(body?.path ?? '')
    const abs = s.audioDir && rel && under(s.audioDir, rel)
    if (!abs || !existsSync(abs)) throw httpError(404, `no file ${rel}`)
    const list = body?.fixes ?? []
    const problems = checkFixes(list)
    if (problems.length) throw httpError(400, problems.join('; '))
    if (body && 'play' in body) {
      const play = body.play ?? {}
      const keys = ['trimStart', 'trimEnd', 'fadeIn', 'fadeOut', 'volume']
      if (typeof play !== 'object' || Array.isArray(play)) throw httpError(400, 'play: an object')
      for (const [k, v] of Object.entries(play)) {
        if (!keys.includes(k)) throw httpError(400, `play: unknown setting ${k}`)
        if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= (k === 'volume' ? 8 : 36000))) throw httpError(400, `play.${k}: a number, 0 or more`)
      }
      const pf = path.join(DIR, 'fileSettings.json')
      const allPlay = existsSync(pf) ? JSON.parse(readFileSync(pf, 'utf8')) : {}
      if (Object.keys(play).length) allPlay[rel] = Object.fromEntries(keys.filter((k) => k in play).map((k) => [k, play[k]]))
      else delete allPlay[rel]
      const sortedPlay = Object.fromEntries(Object.keys(allPlay).sort().map((k) => [k, allPlay[k]]))
      if (Object.keys(sortedPlay).length) writeFileSync(pf, formatJson(sortedPlay))
      else if (existsSync(pf)) unlinkSync(pf)
    }
    const file = path.join(DIR, 'fixes.json')
    const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    if (list.length) all[rel] = list
    else delete all[rel]
    let built = null
    if (list.length) {
      const out = fixedPath(path.join(DIR, 'cache'), abs, list)
      if (!existsSync(out)) await renderFixed(abs, list, out)
      built = path.relative(DIR, out).split(path.sep).join('/')
    }
    const sorted = Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]]))
    if (Object.keys(sorted).length) writeFileSync(file, formatJson(sorted))
    else if (existsSync(file)) unlinkSync(file)
    return { path: rel, fixes: list, built }
  },
  /**
   * Listen to part of a file as WAV: [from, to] seconds, with fixes (JSON, unsaved ones too) or without. The fixes
   * run on the whole file up to `to`, as they will in its fixed copy.
   */
  'GET /api/fixes/listen': async (q, body, req) => {
    const s = current()
    const rel = String(q.path ?? '')
    const abs = s.audioDir && rel && under(s.audioDir, rel)
    if (!abs || !existsSync(abs)) throw httpError(404, `no file ${rel}`)
    const from = Math.max(0, Number(q.from ?? 0))
    const to = Number(q.to ?? from + 10)
    if (!(to > from) || to - from > 600) throw httpError(400, 'from / to: seconds, to after from, at most 10 min')
    let list = []
    if (q.fixes) {
      try {
        list = JSON.parse(String(q.fixes))
      } catch {
        throw httpError(400, 'fixes: a JSON list')
      }
      const problems = checkFixes(list)
      if (problems.length) throw httpError(400, problems.join('; '))
    }
    // as it plays: start / end (the part it plays), its fades in the file's seconds, its volume
    let shape
    if (q.shape) {
      try {
        shape = JSON.parse(String(q.shape))
      } catch {
        throw httpError(400, 'shape: JSON')
      }
      const ok = (v) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 36000)
      if (!shape || typeof shape !== 'object' || !['start', 'end', 'fadeIn', 'fadeOut'].every((k) => ok(shape[k])) || !(shape.volume === undefined || (ok(shape.volume) && shape.volume <= 8))) throw httpError(400, 'shape: start, end, fadeIn, fadeOut in seconds, volume a gain')
    }
    // loop=<overlap s>: the part it plays, repeated as it would loop (needs shape)
    if (q.loop !== undefined) {
      const overlap = Number(q.loop)
      if (!shape || !(shape.end > (shape.start ?? 0)) || !(overlap >= 0)) throw httpError(400, 'loop: overlap seconds, with shape start / end')
      if (shape.end - (shape.start ?? 0) > 600) throw httpError(400, 'loop: the part must be 10 minutes or less')
      // at / len: a window of the repeats (seconds into them), so a part of any length loops
      const at = Math.max(0, Number(q.at ?? 0) || 0)
      const len = q.len != null ? Math.min(660, Math.max(5, Number(q.len) || 60)) : null
      if (len == null && shape.end - (shape.start ?? 0) > 120) throw httpError(400, 'loop: the part must be 2 minutes or less (or give at / len)')
      const { wav, period } = await loopWindow(abs, list, shape, overlap, { at, len, signal: req?.signal }).catch((e) => {
        throw httpError(500, e.message)
      })
      return { binary: wav, type: 'audio/wav', headers: { 'X-Loop-Period': String(period), 'X-Loop-From': String(at) } }
    }
    const wav = await fixedWindow(abs, from, to, list, shape, req?.signal).catch((e) => {
      throw httpError(500, e.message)
    })
    return { binary: wav, type: 'audio/wav' }
  },
  /**
   * Listen to a file as it plays (R4: the one way a file is heard): its saved fixes, and the part, fades and own
   * level it plays with in `layer` › `set` of `version` (the draft; default: saved), or wherever it plays when no
   * layer is given. The layer's level is the player's (preview-levels), so here the own level applies only
   * without a layer. from: start here (file seconds; a window is at most 10 min). loop: how it loops: seconds
   * of overlap, "auto" (over its quiet ends) or "layer" (the set's / layer's crossfade); a part over 2 min gives
   * the join only. Headers: X-Listen-From (file seconds at 0), X-Loop-Period or X-Seam-Join (seconds).
   */
  'GET /api/listen/file': async (q) => {
    const s = current()
    const rel = String(q.path ?? '')
    const abs = s.audioDir && rel && under(s.audioDir, rel)
    if (!abs || !existsSync(abs)) throw httpError(404, `no file ${rel}`)
    const read = q.version ? versionOf(String(q.version)).read : s.read
    const layerName = q.layer ? String(q.layer) : null
    const layer = layerName ? read.layers?.[layerName] : null
    if (layerName && !layer) throw httpError(404, `no layer '${layerName}'`)
    const set = q.set ? String(q.set) : null
    if (set && !layer?.sets?.[set]) throw httpError(404, `no set '${set}' in ${layerName}`)
    const env = await envelopeFor(rel)
    const ends = builtInFades(env)
    const list = read.fixes?.[rel] ?? []
    const shape = shapeOf(resolveFile(layer, set, rel, read.fileSettings?.[rel]), env.duration, ends)
    if (layer) shape.volume = 1
    const fail = (e) => {
      throw httpError(500, e.message)
    }
    if (q.loop !== undefined && q.loop !== '') {
      let overlap
      if (q.loop === 'auto') {
        overlap = ends.head + ends.tail
        shape.fadeIn = Math.max(shape.fadeIn, ends.head)
        shape.fadeOut = Math.max(shape.fadeOut, ends.tail)
      } else if (q.loop === 'layer') {
        const x = (set && layer?.sets?.[set]?.crossfade) ?? layer?.crossfade
        overlap = x === 'auto' ? ends.head + ends.tail : Number(x ?? shape.fadeOut)
      } else overlap = Number(q.loop)
      if (!(overlap >= 0)) throw httpError(400, 'loop: seconds of overlap, "auto" or "layer"')
      if (shape.end - shape.start <= 120) {
        const { wav, period } = await loopWindow(abs, list, shape, overlap).catch(fail)
        return { binary: wav, type: 'audio/wav', headers: { 'X-Listen-From': String(shape.start), 'X-Loop-Period': String(period) } }
      }
      const { wav, join } = await seamWindow(abs, list, shape, overlap).catch(fail)
      return { binary: wav, type: 'audio/wav', headers: { 'X-Seam-Join': String(join) } }
    }
    const from = Math.max(shape.start, Math.min(shape.end - 0.01, Number(q.from ?? shape.start) || shape.start))
    const to = Math.min(shape.end, from + 600)
    const plain = !list.length && from === 0 && to >= env.duration - 0.01 && !shape.fadeIn && !shape.fadeOut && shape.volume === 1
    if (plain) return { binary: await readFile(abs), type: TYPES[path.extname(abs).toLowerCase()] ?? 'application/octet-stream', headers: { 'X-Listen-From': '0' } }
    const wav = await fixedWindow(abs, from, to, list, shape).catch(fail)
    return { binary: wav, type: 'audio/wav', headers: { 'X-Listen-From': String(from) } }
  },
  /**
   * A file's quiet regions (FILES-SPEC.md section 2), from its level envelope
   * (measured once, cached by fingerprint): threshold = dB under the file's
   * median (default 12), min = shortest region (s, default 1), loops = 1 joins
   * the end to the start. Also its built-in fades and the auto loop crossfade.
   */
  'GET /api/quiet': async (q) => {
    const env = await envelopeFor(String(q.path ?? ''))
    const thresholdDb = q.threshold !== undefined ? Number(q.threshold) : 12
    const minLength = q.min !== undefined ? Number(q.min) : 1
    if (!Number.isFinite(thresholdDb) || !Number.isFinite(minLength) || minLength < 0) throw httpError(400, 'threshold / min: numbers')
    const loops = q.loops === '1' || q.loops === 'true'
    const { head, tail } = builtInFades(env)
    return {
      id: env.id,
      duration: env.duration,
      frame: env.frame,
      median: env.median,
      level: quietLevel(env, { thresholdDb }),
      thresholdDb,
      minLength,
      loops,
      regions: quietRegions(env, { thresholdDb, minLength, loops }),
      head,
      tail,
      autoCrossfade: autoCrossfade([head, tail], env.duration),
    }
  },
  /**
   * Suggested split points for a file (?path=): its bars and section changes (src/utils/beats.js, cached by
   * the file's fingerprint) and its quiet stretches (as `enter` / `leave: "quiet"` find them). Seconds in the
   * file. bpm and confidence say how sure the beat is (above 3 clear, under 2 a guess).
   */
  /**
   * Where a file loops best (src/utils/autoloop.js): the best few loops, each as the part that plays (start / end,
   * seconds in the file) with how alike its join is (score 0–1) and its step in level (dB). paths: a file, or a
   * layer's stems joined by "|" (one loop for all, found on their mix); overlap: the layer's crossfade; bed=1:
   * compared by texture, as a bed loops. Cached by the files' fingerprints in the project's cache/loops.
   */
  'GET /api/loops/suggest': async (q) => loopSuggestions(String(q.paths ?? ''), Number(q.overlap ?? 0.05), q.bed === '1'),
  'GET /api/points/suggest': async (q) => {
    const rel = String(q.path ?? '')
    const env = await envelopeFor(rel)
    const s = current()
    const b = await beatsOf(under(s.audioDir, rel), path.join(DIR, 'cache'))
    return {
      duration: b.duration,
      bpm: b.bpm,
      confidence: b.confidence,
      bars: b.bars,
      sections: b.sections,
      quiet: quietRegions(env, { thresholdDb: 12, minLength: 1 }).map(([a, e]) => [a, e]),
    }
  },
  /**
   * Try a join (split points): `before` seconds of file `a` up to `at`, then file `b` from `from` for `after`
   * seconds, as WAV (with their fixes, before any layer's level). crossfade: seconds both play, centred on
   * the join (equal power; 0.05 is a cut). gap: seconds of silence put between them (a short fade each side, so
   * where one ends and the other starts can be heard apart; the crossfade is then ignored). Header X-Join: seconds
   * into the WAV where `a` reaches `at`.
   */
  'GET /api/points/join': async (q) => {
    const s = current()
    const side = async (rel) => {
      const abs = s.audioDir && rel && under(s.audioDir, rel)
      if (!abs || !existsSync(abs)) throw httpError(404, `no file ${rel}`)
      return { abs, env: await envelopeFor(rel), list: s.read.fixes?.[rel] ?? [] }
    }
    const A = await side(String(q.a ?? ''))
    const B = await side(String(q.b ?? ''))
    const at = Number(q.at)
    const from = Number(q.from ?? 0)
    const gap = Math.min(3, Math.max(0, Number(q.gap ?? 0) || 0))
    const xf = gap > 0 ? 0.02 : Math.min(8, Math.max(0.01, Number(q.crossfade ?? 0.05)))
    const before = Math.min(30, Math.max(1, Number(q.before ?? 6)))
    const after = Math.min(30, Math.max(1, Number(q.after ?? 8)))
    if (!(at >= 0 && at <= A.env.duration) || !(from >= 0 && from < B.env.duration)) throw httpError(400, 'at / from: seconds in each file')
    const whole = (env) => ({ start: 0, end: env.duration, fadeIn: 0, fadeOut: 0, volume: 1 })
    const a0 = Math.max(0, at - before - xf / 2)
    const tail = parseWav(await fixedWindow(A.abs, a0, Math.min(A.env.duration, at + xf / 2), A.list, whole(A.env)))
    const b0 = Math.max(0, from - xf / 2)
    const head = parseWav(await fixedWindow(B.abs, b0, Math.min(B.env.duration, from + after), B.list, whole(B.env)))
    if (!tail || !head) throw httpError(500, 'could not render the join')
    const RATE = 48000
    // Both at one rate and in stereo (the files may differ).
    const fit = ({ channels, rate }) => [0, 1].map((c) => {
      const x = channels[c] ?? channels[0]
      const n = Math.round((x.length * RATE) / rate)
      const y = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const p = (i * rate) / RATE
        const k = Math.floor(p)
        y[i] = (x[k] ?? 0) + ((x[k + 1] ?? x[k] ?? 0) - (x[k] ?? 0)) * (p - k)
      }
      return y
    })
    const ta = fit(tail)
    const hb = fit(head)
    // The join in the WAV: where file a reaches `at`; b is at `from` there.
    const join = at - a0
    const bStart = Math.round((join + gap - (from - b0)) * RATE)
    const n = Math.max(ta[0].length, bStart + hb[0].length)
    const x0 = (join - xf / 2) * RATE
    const len = xf * RATE
    const out = [0, 1].map((c) => {
      const y = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const f = Math.max(0, Math.min(1, (i - x0) / len))
        const g = gap > 0 ? Math.max(0, Math.min(1, (i - x0 - gap * RATE) / len)) : f
        const va = ta[c][i] ?? 0
        const vb = i >= bStart ? hb[c][i - bStart] ?? 0 : 0
        y[i] = va * Math.cos((f * Math.PI) / 2) + vb * Math.sin((g * Math.PI) / 2)
      }
      return y
    })
    return { binary: wavOf(out, RATE), type: 'audio/wav', headers: { 'X-Join': String(Math.round(join * 1000) / 1000) } }
  },
  /**
   * "Listen to the seam": the 4 s around a file's loop join (end → start), as
   * WAV. crossfade: seconds, or "auto" (the file's own head + tail, fading
   * over them, as `crossfade: "auto"` plays it); default 0, a plain loop.
   */
  'GET /api/seam': async (q) => {
    const rel = String(q.path ?? '')
    const env = await envelopeFor(rel)
    const seconds = Math.min(20, Math.max(1, Number(q.seconds ?? 4)))
    let options = { seconds, crossfade: 0 }
    if (q.crossfade === 'auto') {
      const { head, tail } = builtInFades(env)
      options = { seconds, crossfade: head + tail, fadeIn: head, fadeOut: tail }
    } else if (q.crossfade !== undefined) {
      const x = Number(q.crossfade)
      if (!(x >= 0)) throw httpError(400, 'crossfade: seconds or "auto"')
      options = { seconds, crossfade: x }
    }
    const out = path.join(os.tmpdir(), `autoamb-seam-${process.pid}-${chunkCounter++}.wav`)
    const plan = await renderSeam(under(current().audioDir, rel), env.duration, out, options)
    try {
      return { binary: await readFile(out), type: 'audio/wav', headers: { 'X-Seam-Join': String(plan.join), 'X-Seam-Crossfade': String(plan.crossfade) } }
    } finally {
      unlink(out).catch(() => {})
    }
  },
  /** Groups of copies (the same sound under other names), and the scan's state. */
  'GET /api/copies': async () => {
    const s = current()
    const file = s.compiled && path.join(s.compiled.config.cacheDir, 'duplicates.json')
    const data = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
    return { groups: data?.groups ?? [], scanned: file && existsSync(file) ? statSync(file).mtimeMs : null, scan: copiesScan }
  },
  'POST /api/copies/rescan': async () => rescanCopies(),
  /** Everything in a window of the mix: sounds per layer, intensity and presence, highs, cuts, joins, marks. */
  'POST /api/window': async (q, body) => {
    const v = versionOf(body.version)
    if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
    const from = Number(body.from)
    const to = Math.min(from + 900, Number(body.to ?? from + 180))
    if (!Number.isFinite(from) || !(to > from)) throw httpError(400, 'from / to: seconds since 1970')
    return listenWindow(v, seedOf(v, body.seed), from, to)
  },
  'POST /api/next': async (q, body) => {
    const v = versionOf(body.version)
    if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
    return { time: await nextOf(v, seedOf(v, body.seed), body.what, Number(body.from), body.layer) }
  },
  'GET /api/marks': async () => {
    importMarks()
    return readMarks().map((m) => ({ ...m, asHeard: packFor(m) }))
  },
  /** Change a mark: { id, state?, comment?, fixedIn? }. */
  'POST /api/marks/update': async (q, body) => {
    const marks = readMarks()
    const m = marks.find((x) => x.id === String(body.id))
    if (!m) throw httpError(404, `no mark ${body.id}`)
    if (body.state !== undefined) {
      if (!MARK_STATES.includes(body.state)) throw httpError(400, `state: one of ${MARK_STATES.join(', ')}`)
      m.state = body.state
      if (body.state !== 'fixed') m.fixedIn = null
    }
    if (body.comment !== undefined) m.comment = String(body.comment)
    writeMarks(marks)
    return { ...m, asHeard: packFor(m) }
  },
  /** Pull the marks logged on the phone (adb), then bring them in. */
  'POST /api/marks/pull': async () =>
    runJob('pull', 'Pull marks from the phone', [path.join(REPO, 'scripts/device.js'), 'marks'], { onDone: (job) => (job.result = { added: importMarks() }) }),
  'GET /api/packs': async () => listPacks(),
  /** Build a pack from the saved project; marks fixed (not yet in a pack) record it. */
  'POST /api/packs/build': async (q, body) => {
    const name = String(body?.name ?? '')
    if (!/^[a-z0-9_-]+$/i.test(name)) throw httpError(400, 'pack names: letters, digits, _ and -')
    if (existsSync(path.join(PACKS, name))) throw httpError(400, `a pack named ${name} exists`)
    auditGate('pack', body)
    return runJob('pack', `Build pack ${name}`, [path.join(REPO, 'scripts/pack.js'), '--name', name, '--project', DIR], {
      onDone: (job) => {
        const marks = readMarks()
        const shipped = marks.filter((m) => m.state === 'fixed' && !m.fixedIn)
        for (const m of shipped) m.fixedIn = name
        if (shipped.length) writeMarks(marks)
        job.result = { pack: name, marksShipped: shipped.length }
      },
    })
  },
  /** Copy a pack to the phone (adb). */
  'POST /api/packs/push': async (q, body) => {
    const name = String(body?.name ?? '')
    if (!existsSync(path.join(PACKS, name, 'manifest.json'))) throw httpError(404, `no pack ${name}`)
    return runJob('push', `Push pack ${name} to the phone`, [path.join(REPO, 'scripts/device.js'), 'push', name])
  },
  'GET /api/jobs': async (q) => (q.id ? (jobs.get(String(q.id)) ?? null) : [...jobs.values()].reverse()),
  /**
   * As heard (E18): a window rendered by a pack's own engine (an older engine
   * may not render short chunks, so the whole window renders, then plays).
   */
  'POST /api/asheard': async (q, body) => {
    const pack = String(body?.pack ?? '')
    if (!existsSync(path.join(PACKS, pack, 'manifest.json'))) throw httpError(404, `no pack ${pack}`)
    const start = Math.floor(Number(body.from))
    const seconds = Math.min(300, Math.max(10, Math.round(Number(body.seconds ?? 180))))
    const key = `${pack}|${start}|${seconds}`
    const file = path.join(RENDERS, 'asheard', `${pack}_${start}_${seconds}.flac`)
    const url = `/renders/asheard/${pack}_${start}_${seconds}.flac`
    if (existsSync(file)) return { done: true, error: null, result: { url, start, seconds }, log: [] }
    const running = asHeard.get(key) && jobs.get(asHeard.get(key))
    if (running && (!running.done || !running.error)) return running
    mkdirSync(path.dirname(file), { recursive: true })
    const job = runJob('asheard', `As heard on ${pack}`, [path.join(REPO, 'scripts/replay.js'), '--pack', pack, '--start', String(start), '--seconds', String(seconds), '--out', file], { result: { url, start, seconds } })
    asHeard.set(key, job.id)
    return job
  },
  /** The director's next hours for a version: curve, highs, cuts, stingers, shares of time (layers and tags). */
  'POST /api/forecast': async (q, body) => {
    const v = versionOf(body.version)
    if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
    const from = Number(body.from ?? Math.floor(Date.now() / 1000))
    return forecast(v, seedOf(v, body.seed), from, Math.min(48, Math.max(1, Number(body.hours ?? 24))))
  },
  /** Why and when one layer plays over the next hours (E3). */
  'POST /api/why': async (q, body) => {
    const v = versionOf(body.version)
    if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
    const from = Number(body.from ?? Math.floor(Date.now() / 1000))
    return whyWhen(v, seedOf(v, body.seed), String(body.layer), from, Math.min(48, Math.max(1, Number(body.hours ?? 24))), body.part)
  },
  /** Check a draft: problems it adds (schema, cross-checks) and whether it compiles. */
  'POST /api/check': async (q, body) => draftProblems(current(), body?.files),
  /**
   * Save a draft: { files, base, note }. `base` is each file as the page last
   * loaded it; a file changed on disk since then is a conflict and nothing is
   * written. The files replaced are kept in <project>/history/<id>/ first.
   */
  'POST /api/save': async (q, body) => {
    const s = current()
    const all = body?.files ?? {}
    for (const p of Object.keys(all)) if (!DRAFT_PATH.test(p)) throw httpError(400, `not a project file: ${p}`)
    // Files the save wouldn't change (e.g. deleting a layer that isn't there) are left out.
    const files = Object.fromEntries(Object.entries(all).map(([p, json]) => [p, noneIfEmpty(p, json)]).filter(([p, json]) => !sameJson(onDisk(p), json)))
    const paths = Object.keys(files)
    if (!paths.length) return { saved: true, id: null, unchanged: true, problems: [], conflicts: [] }
    if (files['project.json'] === null || files['tags.json'] === null) throw httpError(400, "project.json and tags.json can't be deleted")
    const conflicts = paths.filter((p) => !sameJson(onDisk(p), noneIfEmpty(p, body.base?.[p])))
    if (conflicts.length) return { saved: false, problems: [], conflicts }
    const { problems, error } = draftProblems(s, files)
    if (problems.length || error) return { saved: false, problems, error, conflicts: [] }
    const id = stamp()
    const dir = path.join(HISTORY, id)
    const kept = []
    for (const p of paths) {
      const before = onDisk(p)
      if (before != null) {
        mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
        writeFileSync(path.join(dir, p), formatJson(before))
      }
      kept.push({ path: p, existed: before != null, deleted: files[p] == null })
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'save.json'), formatJson({ at: new Date().toISOString(), note: String(body.note ?? ''), files: kept }))
    for (const p of paths) {
      const f = path.join(DIR, p)
      if (files[p] == null) {
        if (existsSync(f)) unlinkSync(f)
      } else {
        mkdirSync(path.dirname(f), { recursive: true })
        writeFileSync(f, formatJson(files[p]))
      }
    }
    await recordIds(mergeRead(s.read, files).layers)
    return { saved: true, id }
  },
  /** Saves, newest first: when, the note, and the files (kept as they were before). */
  'GET /api/history': async () => {
    if (!existsSync(HISTORY)) return []
    return readdirSync(HISTORY)
      .filter((d) => existsSync(path.join(HISTORY, d, 'save.json')))
      .sort()
      .reverse()
      .slice(0, 200)
      .map((id) => ({ id, ...JSON.parse(readFileSync(path.join(HISTORY, id, 'save.json'), 'utf8')) }))
  },
  /** A file as it was before a save (null: it didn't exist then). */
  'GET /api/history/file': async (q) => {
    if (!/^[\w-]+$/.test(String(q.id)) || !DRAFT_PATH.test(String(q.path))) throw httpError(400, 'bad id or path')
    const f = path.join(HISTORY, q.id, q.path)
    return { json: existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null }
  },
  /** Register a draft to play: its version key, and why it can't compile (if so). */
  'POST /api/version': async (q, body) => {
    const { key, s } = makeVersion(body?.files)
    return { version: key, error: s.error ?? null }
  },
  /**
   * One short chunk of a version, as WAV (before the master limiter).
   * what: { mode: "solo", layer, keys } (from = seconds along the shape) or
   * { mode: "mix", solo?, mute? } (from = absolute time). On a 10 ms grid.
   */
  'POST /api/chunk': async (q, body) => {
    const v = versionOf(body.version)
    if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
    const what = body.what ?? { mode: 'mix' }
    const seed = seedOf(v, body.seed)
    const from = Math.round(Number(body.from) * 100) / 100
    const seconds = Math.min(10, Math.max(0.5, Math.round(Number(body.seconds ?? 3) * 100) / 100))
    if (!Number.isFinite(from)) throw httpError(400, 'from: a number of seconds')
    const t0 = performance.now()
    const { cfg, sc, offset } = await scapeFor(v, what, seed)
    mkdirSync(cfg.config.outDir, { recursive: true })
    const withCache = { ...cfg, config: { ...cfg.config, decodeCache: DECODE_CACHE } }
    const r = await quietly(() => renderChunk(sc, withCache, `studio_${process.pid}_${chunkCounter++}`, offset + from, offset + from + seconds))
    const wav = await readFile(r.tempFile)
    unlink(r.tempFile).catch(() => {})
    return { binary: wav, type: 'audio/wav', headers: { 'X-Render-Ms': String(Math.round(performance.now() - t0)), 'X-Events': String(r.events), 'X-Seed': seed } }
  },
  /**
   * The sounds a version schedules in [from, to) (solo: seconds along the
   * shape), without rendering: start, length, set, file and peak level (the
   * layer's volume at that moment, before loudness evening). Lets the
   * transport show whether a quiet stretch has sounds at all.
   */
  'POST /api/events': async (q, body) => {
    const v = versionOf(body.version)
    if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
    const what = body.what ?? { mode: 'mix' }
    const seed = seedOf(v, body.seed)
    const from = Number(body.from ?? 0)
    const to = Math.min(from + 600, Number(body.to ?? from + 120))
    if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) throw httpError(400, 'from / to: numbers of seconds, to after from')
    const { sc, offset } = await scapeFor(v, what, seed)
    const events = sc.eventsInWindow(offset + from, offset + to)
    return events.slice(0, 2000).map((e) => ({
      layer: e.layer,
      set: e.set,
      file: e.filename,
      start: Math.round((e.start - offset) * 1000) / 1000,
      duration: Math.round(e.duration * 1000) / 1000,
      peak: Math.round(Math.max(0, ...(e.volumeEnvelope ?? []).map((p) => p.volume)) * 1e4) / 1e4,
    }))
  },
  'POST /api/render': async (q, body) => {
    const s = current()
    if (!s.compiled) throw httpError(400, s.error ?? 'project has problems')
    const chunk = s.compiled.config.chunkDuration
    const start = Math.floor(Number(body.from) / chunk) * chunk
    const seconds = Math.min(300, Math.max(chunk, Number(body.seconds ?? 60)))
    const seed = seedOf(s, body.seed)
    const solo = body.solo?.length ? new Set(body.solo) : null
    const mute = new Set(body.mute ?? [])
    const key = createHash('sha1').update(JSON.stringify([s.key, seed, start, seconds, [...(solo ?? [])], [...mute]])).digest('hex').slice(0, 16)
    const file = path.join(RENDERS, `${key}.flac`)
    if (!existsSync(file)) {
      const layers = Object.fromEntries(
        Object.entries(s.compiled.layers).map(([n, l]) => [n, (solo && !solo.has(n)) || mute.has(n) ? { ...l, volume: 0 } : l]),
      )
      const cfg = { ...s.compiled, layers, config: { ...s.compiled.config, seed, startTime: start, outDir: path.join(RENDERS, '_chunks') } }
      const files = await allFiles(s)
      mkdirSync(RENDERS, { recursive: true })
      const tmp = `${file}.part.flac`
      await quietly(() => runStream({ soundscape: createSoundscape(cfg, files), mainConfig: cfg, output: tmp, seconds, workers: 3 }))
      renameSync(tmp, file)
    }
    return { url: `/renders/${key}.flac`, start, seconds, seed }
  },
  /**
   * One layer alone, its intensity following a drawn curve (not the
   * director): keys [[seconds, intensity], ...], joined by straight lines.
   * The seed picks files, directions and timing, so each seed is a new take.
   */
  'POST /api/audition': async (q, body) => {
    const s = current()
    if (!s.compiled) throw httpError(400, s.error ?? 'project has problems')
    const name = String(body.layer ?? '')
    if (!layerIn(s.compiled, name)) throw httpError(400, `no layer '${name}'`)
    const seconds = Math.min(300, Math.max(10, Number(body.seconds ?? 120)))
    const keys = (body.keys ?? [[0, 0], [seconds / 2, 2], [seconds, 0]])
      .map(([t, v]) => [Math.max(0, Math.min(seconds, Number(t))), Math.max(0, Math.min(2, Number(v)))])
      .sort((a, b) => a[0] - b[0])
    const seed = String(body.seed || Math.random().toString(36).slice(2, 8))
    const { key } = await auditionRender(s, name, seconds, keys, seed)
    return { url: `/renders/${key}.flac`, seconds, seed, keys }
  },
  'PUT /api/layer': async (q, body) => {
    const name = String(q.name ?? '')
    if (!/^[a-z0-9_-]+$/i.test(name)) throw httpError(400, 'layer names: letters, digits, _ and -')
    const s = current()
    const problems = checkLayer(body, s.read.tags)
    if (problems.length) return { saved: false, problems }
    compileLayer(body)
    writeLayer(name, body)
    return { saved: true }
  },
}

// ── audits (AUDIT-SPEC.md): per layer, per kind, in <project>/audits.json ──
const AUDITS = path.join(DIR, 'audits.json')
const readAudits = () => (existsSync(AUDITS) ? JSON.parse(readFileSync(AUDITS, 'utf8')) : { layers: {}, waivers: [] })
const writeAudits = (a) => writeFileSync(AUDITS, formatJson({ layers: a.layers ?? {}, waivers: a.waivers ?? [], ...(a.references && Object.keys(a.references).length ? { references: a.references } : {}) }))
const auditCtx = (read) => ({ project: read.project, fileIds: read.fileIds ?? {}, fixes: read.fixes ?? {}, fileSettings: read.fileSettings ?? {} })
const publishedNames = (read) => Object.keys(read.layers).filter((n) => read.layers[n]?.status === 'published')
/**
 * Before something that plays the published layers (a pack, going live): the
 * audits not passed. With none, or with a reason given (body.waive.reason),
 * it goes ahead and the reason is kept; otherwise a 409 lists them.
 */
function auditGate(action, body) {
  const s = current()
  const audits = readAudits()
  const gaps = auditGaps(s.read.layers, auditCtx(s.read), audits, publishedNames(s.read))
  if (!Object.keys(gaps).length) return
  const reason = String(body?.waive?.reason ?? '').trim()
  if (!reason) throw Object.assign(httpError(409, `${Object.keys(gaps).length} published layer(s) have audits not passed`), { data: { audits: { action, gaps } } })
  audits.waivers = [...(audits.waivers ?? []), { at: new Date().toISOString(), action, reason, gaps: Object.fromEntries(Object.entries(gaps).map(([n, g]) => [n, g.map((x) => `${x.kind}: ${x.state}`)])) }]
  writeAudits(audits)
}
/** Every layer's audits against the saved project (and the raw record, for the page's live view of a draft). */
api['GET /api/audits'] = async () => {
  const s = current()
  const stored = readAudits()
  const ctx = auditCtx(s.read)
  const layers = {}
  for (const [name, json] of Object.entries(s.read.layers)) layers[name] = layerAudits(name, json, ctx, stored).map(({ inputs, hash, ...rest }) => rest)
  return { kinds: AUDIT_KINDS, layers, stored, fileIds: s.read.fileIds ?? {} }
}
/**
 * Record a decision on one audit of a saved layer: { layer, kind, state?:
 * 'passed' | 'waived' | 'todo', note?, reason?, flag?: { add: { note, set?, file? } } |
 * { resolve: i, as: 'fixed' | 'wont-fix', reason? } }. Audits are of the saved
 * layer: save before passing.
 */
api['POST /api/audits/record'] = async (q, body) => {
  const s = current()
  const name = String(body?.layer ?? '')
  const layer = s.read.layers[name]
  if (!layer) throw httpError(404, `no layer ${name}`)
  const kind = String(body?.kind ?? '')
  if (!KIND_IDS.includes(kind)) throw httpError(400, `kind: one of ${KIND_IDS.join(', ')}`)
  let next
  try {
    next = recordAudit(readAudits(), name, kind, layer, auditCtx(s.read), { state: body.state, note: body.note, reason: body.reason, flag: body.flag })
  } catch (err) {
    throw httpError(400, err.message)
  }
  writeAudits(next)
  const { inputs, hash, ...status } = layerAudits(name, layer, auditCtx(s.read), next).find((a) => a.kind === kind) ?? {}
  return status
}
/**
 * Audits not passed for a draft (unsaved files merged in): { files?, layers?:
 * names (default: the published ones) }. For the Publish button's warning.
 */
api['POST /api/audits/gaps'] = async (q, body) => {
  const read = mergeRead(current().read, body?.files)
  const names = Array.isArray(body?.layers) ? body.layers.map(String) : publishedNames(read)
  return { gaps: auditGaps(read.layers, auditCtx(read), readAudits(), names) }
}
/** Keep a reason for going ahead without passed audits: { action, layers: { name: [kinds] }, reason }. */
api['POST /api/audits/waive'] = async (q, body) => {
  const reason = String(body?.reason ?? '').trim()
  if (!reason) throw httpError(400, 'a reason is needed')
  const audits = readAudits()
  audits.waivers = [...(audits.waivers ?? []), { at: new Date().toISOString(), action: String(body?.action ?? 'publish'), reason, gaps: body?.layers ?? {} }]
  writeAudits(audits)
  return { ok: true }
}

// ── audit reels and automatic checks (AUDIT-SPEC.md §1, src/studio/reels.js) ──
const reels = createReels({
  layerIn,
  filesFor,
  quietly,
  cacheDir: path.join(DIR, 'cache'),
  outDir: RENDERS,
  mixScape: async (s, name) => {
    const { cfg, sc } = await scapeFor(s, { mode: 'mix', solo: [name] }, seedOf(s))
    return { cfg, sc }
  },
  // The whole mix as the streams play it (its director, for Coming and going).
  fullScape: (s) => scapeFor(s, { mode: 'mix' }, seedOf(s)),
  audition: (s, name, seconds, keys, seed) => auditionRender(s, name, seconds, keys, seed),
})
/** The saved project, or with ?version= a draft (POST /api/version), compiled. */
const compiledNow = (version) => {
  const s = version ? versionOf(String(version)) : current()
  if (!s.compiled) throw httpError(400, s.error ?? 'project has problems')
  return s
}
const layerNamed = (s, q) => {
  const name = String(q.layer ?? '')
  if (!layerIn(s.compiled, name)) throw httpError(404, `no layer '${name}'`)
  return name
}
const auditRefs = () => readAudits().references ?? {}
// Measuring every layer's envelopes for the matrix runs once in the background.
let countsRun = null // { key, done, counts, error }
/**
 * Automatic warnings (never blocking): with ?layer=, that layer's warnings
 * (each with the clip it relates to), its level estimate at energy 0/1/2 and
 * its tag's median and reference; without, { counts: { layer: { kind: n } },
 * measuring } for the published layers (the first call measures what's
 * missing in the background; the counts fill in as it goes).
 */
api['GET /api/audits/checks'] = async (q) => {
  if (q.layer) {
    const s = compiledNow(q.version)
    return reels.checks(s, layerNamed(s, q), auditRefs())
  }
  const s = compiledNow()
  const refs = auditRefs()
  const key = `${s.key}|${JSON.stringify(refs)}`
  if (countsRun?.key !== key) {
    const run = { key, done: false, counts: {}, error: null }
    countsRun = run
    void (async () => {
      try {
        await reels.allCounts(s, refs, publishedNames(s.read), run.counts)
      } catch (err) {
        run.error = err.message
      } finally {
        run.done = true
      }
    })()
  }
  return { counts: countsRun.counts, measuring: !countsRun.done, error: countsRun.error }
}
/** An audit's reel: { clips: [{ id, label, what, detail, set, file, seconds, warn }], listen, note }. */
api['GET /api/audits/reel'] = async (q) => {
  const s = compiledNow()
  const kind = String(q.kind ?? '')
  if (!KIND_IDS.includes(kind)) throw httpError(400, `kind: one of ${KIND_IDS.join(', ')}`)
  return reels.reel(s, layerNamed(s, q), kind, auditRefs())
}
/** A clip's audio, rendered once and cached: { url, lufs? } (the url serves it). ?version=: of a draft. */
api['GET /api/audits/clip'] = async (q) => {
  const s = compiledNow(q.version)
  const r = await reels.clip(s, layerNamed(s, q), String(q.kind ?? ''), String(q.id ?? ''), auditRefs())
  return { url: `/renders/audits/${path.basename(r.file)}`, type: r.type, lufs: r.lufs ?? null }
}
/** The reference layer for a tag (Level reels and checks): { tag, layer } (null: back to the default). Not in any fingerprint. */
api['POST /api/audits/reference'] = async (q, body) => {
  const tag = String(body?.tag ?? '')
  if (!tag) throw httpError(400, 'tag: needed')
  const layer = body?.layer == null || body.layer === '' ? null : String(body.layer)
  if (layer && !current().read.layers[layer]) throw httpError(404, `no layer ${layer}`)
  const audits = readAudits()
  audits.references = { ...(audits.references ?? {}) }
  if (layer) audits.references[tag] = layer
  else delete audits.references[tag]
  writeAudits(audits)
  return { references: audits.references }
}

// ── playback additions (audit 2026-12-04, items 3.2, 3.6, 3.7) ──
// Kept in one block: new routes, plus a set filter for solo chunks/events.
const { normalizeGains } = await import('../engine/normalize.js')
const { volumeAt } = await import('../utils/intensity.js')
/**
 * The level each of a layer's files plays at, as the engine computes it: the
 * file's normalisation gain (normalize.js), the layer's volume for its set
 * (volumeAt: layer × set baseline × the volume tracks; the loudest it gets
 * over intensity 0–2 where the set is on) and the master volume. File
 * previews play at file × set volume × master. Also gives each set's file
 * count (whether the seed can change which file plays).
 * Body: { version, layer }. Returns { master, sets: { [set]: { volume, files: { [file]: gain } } } }.
 */
api['POST /api/preview-levels'] = async (q, body) => {
  const v = versionOf(body?.version)
  if (!v.compiled) throw httpError(400, v.error ?? 'project has problems')
  const name = String(body?.layer ?? '')
  if (!layerIn(v.compiled, name)) throw httpError(404, `no layer '${name}'`)
  const layer = normalizeLayers({ [name]: layerIn(v.compiled, name) })[name]
  let files = await filesFor(v.compiled, name)
  // Candidates (files being picked for a set): levels as if they were in it.
  const set0 = String(body?.set ?? '')
  const candidates = (body?.candidates ?? []).map(String).filter((p) => files.validFiles?.[set0] && !files.validFiles[set0].includes(p))
  if (candidates.length) {
    const store = await libStore()
    const s = current()
    files = structuredClone(files)
    for (const p of candidates.slice(0, 50)) {
      const abs = s.audioDir && under(s.audioDir, p)
      const m = abs && existsSync(abs) ? await store.measure(p, abs).catch(() => null) : null
      files.validFiles[set0].push(p)
      files.loudness[set0].push(m && Number.isFinite(m.loudness) ? m.loudness : null)
    }
    await store.save()
  }
  const gainOf = normalizeGains(layer, files, v.compiled.config.normalize)
  const sets = {}
  for (const [set, list] of Object.entries(files.validFiles ?? {})) {
    let on = 0
    let any = 0
    for (let i = 0; i <= 40; i++) {
      const x = i / 20
      const vol = volumeAt(layer, set, x)
      any = Math.max(any, vol)
      if (weightAt(layer, set, x) > 0) on = Math.max(on, vol)
    }
    const r4 = (x) => Math.round(x * 1e4) / 1e4
    // A file's own level (its set's fileSettings) is part of its preview level.
    const own = (f) => files.options?.[set]?.[f]?.volume ?? 1
    sets[set] = { volume: r4(on || any), files: Object.fromEntries(list.map((f) => [f, r4(gainOf(set, f) * own(f))])) }
  }
  return { master: v.compiled.config.volume ?? 1, sets }
}
// ── end of playback additions ──

// ── streams and projects (STREAM-SPEC.md sections 4-5; scaffolding) ──
// Read-only views of stream.json and the projects folder, a 30 s preview (a
// job running scripts/stream.js --preview), New project and switching
// projects (through the launcher, src/studio/main.js). Keys are never read here.
const { readStreamConfig, streamSettings, checkStreamConfig, streamOutDir } = await import('../stream/config.js')
const brand = await import('../stream/brand.js')
/** What every stream shares (brand.js): the logo's version text and the bar text's timing. */
const SHARED = { subtext: brand.SUBTEXT, version: brand.VERSION, text: brand.BAR_TEXT }
const { secretPaths } = await import('../stream/secrets.js')
const { createProject, listProjects } = await import('../project/create.js')
const { localSettings } = await import('../project/load.js')
const PROJECTS = path.join(REPO, 'projects')
const STREAM_OUT = path.join(REPO, 'out', 'stream')
const NOT_BUILT = 'streaming from the Studio is not built yet (STREAM-SPEC step 6)'

/** Whether keys.json has a key for '<project>/<stream>' (the key itself never leaves this function). */
function hasKey(id) {
  try {
    return Boolean(JSON.parse(readFileSync(secretPaths().keys, 'utf8'))[id])
  } catch {
    return false
  }
}
api['GET /api/streams'] = async () => {
  const s = current()
  const read = readStreamConfig(DIR)
  const checks = read.problems.some((p) => p.level === 'error') ? [] : checkStreamConfig(read.config, { dir: DIR, project: s.read.project.name })
  const project = path.basename(DIR)
  const streams = Object.keys(read.config.streams ?? {}).map((name) => {
    const st = streamSettings(read.config, name)
    const preview = path.join(streamOutDir(DIR, name), 'preview.mp4')
    return {
      id: `${project}/${name}`,
      ...st,
      status: (() => {
        const l = liveStatus(name)
        if (!l) return { state: 'not running', note: 'No run of this stream is going.' }
        const kind = l.kind ?? (/dry run/.test(l.destination ?? '') ? 'rehearsal' : 'live')
        return { state: kind === 'live' ? l.state : `${kind}: ${l.state}`, note: l.destination ?? '' }
      })(),
      destination: hasKey(`${project}/${name}`) ? 'YouTube (key set)' : 'dry run (no key for this stream)',
      canStart: hasKey(`${project}/${name}`) && st.mode === 'loop',
      running: Boolean(liveStatus(name)),
      preview: existsSync(preview) ? { url: `/stream-files/${project}/${name}/preview.mp4?t=${Math.floor(statSync(preview).mtimeMs)}`, at: statSync(preview).mtimeMs / 1000 } : null,
    }
  })
  return {
    project,
    projectName: s.read.project.name,
    source: read.source,
    problems: [...read.problems, ...checks],
    visuals: read.config.visuals ?? {},
    shared: SHARED,
    render: read.config.render ?? {},
    streams,
    secretsDir: secretPaths().dir,
  }
}
/** 30 s of a stream at full speed into out/stream/<project>/<stream>/preview.mp4 (builds the loop first if needed). */
api['POST /api/streams/preview'] = async (q, body) => {
  const name = String(body?.stream ?? '')
  if (!/^[a-z0-9_-]+$/.test(name)) throw httpError(400, 'no stream named')
  const read = readStreamConfig(DIR)
  const st = streamSettings(read.config, name)
  if (st.mode === 'segments') throw httpError(400, 'segment mode is not built yet: no preview')
  const project = path.basename(DIR)
  return runJob('preview', `Preview 30 s of ${project}/${name}`, [path.join(REPO, 'scripts/stream.js'), '--project', DIR, '--stream', name, '--preview', '30'], {
    onDone: (job) => (job.result = { url: `/stream-files/${project}/${name}/preview.mp4?t=${Date.now()}` }),
  })
}
// ── the Soundscape place's Picture and Runs (SOUNDSCAPE-SPEC.md 3, and the capacity runs) ──
const { visualsFor, barGeometry, expandText, tickerPeriod, KEYFRAME_SECONDS, LOGO_PERIOD } = await import('../stream/config.js')
const { loopKey, ASSETS, assetsFor } = await import('../stream/loop.js')
const streamNamed = (q) => {
  const name = String(q?.stream ?? 'main')
  if (!/^[a-z0-9_-]+$/i.test(name)) throw httpError(400, 'no stream named')
  return name
}
/** A stream's status.json, if a run of it is alive (its process exists and it wrote within 15 s). */
function liveStatus(name) {
  const file = path.join(streamOutDir(DIR, name), 'status.json')
  if (!existsSync(file)) return null
  try {
    const s = JSON.parse(readFileSync(file, 'utf8'))
    let alive = false
    try {
      process.kill(s.pid, 0)
      alive = true
    } catch {
      /* gone */
    }
    if (!alive || Date.now() / 1000 - s.updated > 15 || !['live', 'buffering', 'stopping'].includes(s.state)) return null
    return s
  } catch {
    return null
  }
}
/** What the Picture view needs: the loop for the current visuals (if cached), its geometry and text, and the live run. */
api['GET /api/streams/picture'] = async (q) => {
  const name = streamNamed(q)
  const read = readStreamConfig(DIR)
  const st = streamSettings(read.config, name)
  const visuals = visualsFor(read.config, st)
  const projectName = current().read.project.name
  const project = path.basename(DIR)
  const key = loopKey({ visuals, dir: DIR, project: projectName, size: st.size, fps: st.fps, videoBitrate: st.videoBitrate })
  const file = path.join(STREAM_OUT, project, `loop-${key}.mp4`)
  const text = visuals.bar?.text
  const lines = (text?.lines ?? []).map((l) => expandText(l, { project: projectName }))
  const live = liveStatus(name)
  return {
    stream: name,
    kind: st.kind,
    mode: st.mode,
    size: st.size,
    fps: st.fps,
    loop: visuals.loop,
    keyframe: KEYFRAME_SECONDS,
    logoPeriod: LOGO_PERIOD,
    key,
    loopUrl: existsSync(file) ? `/stream-loop/${project}/loop-${key}.mp4` : null,
    building: loopBuilds.get(key) && !loopBuilds.get(key).done ? loopBuilds.get(key).id : null,
    layers: (visuals.layers ?? []).map((l) => ({ ...l, url: `/stream-assets/${encodeURIComponent(l.file)}` })),
    bar: barGeometry(st.size),
    project: projectName,
    text: text ? { mode: text.mode, lines, hold: text.hold ?? 20, gap: text.gap ?? 0, transition: text.transition ?? 'fade', fade: text.fade ?? 0.6, speed: text.speed ?? 'medium', separator: text.separator ?? ' · ', period: text.mode === 'ticker' ? tickerPeriod(lines.join(text.separator ?? ' · '), { loop: visuals.loop, size: st.size, speed: text.speed, fps: st.fps }).period : null } : null,
    shared: SHARED,
    // The title image the builder uses (with the version text, brand.js).
    brand: { title: `/stream-brand/title.png?subtext=${encodeURIComponent(visuals.bar?.logo?.subtext ?? '')}`, gear: '/stream-brand/gear.png' },
    font: { name: visuals.bar?.font ?? 'DejaVuSans-Bold.ttf', url: `/stream-font/${name}?k=${key}`, found: path.basename(assetsFor(visuals, DIR).font) },
    youtube: st.youtube ?? {},
    live: live ? { kind: live.kind ?? (/dry run/.test(live.destination ?? '') ? 'rehearsal' : 'live'), state: live.state, start: live.start ?? null, loop: live.loop ?? null, samePicture: live.loop ? live.loop === `loop-${key}.mp4` : null, destination: live.destination } : null,
  }
}
/** Build (or find) a stream's loop: scripts/stream.js --build-only. */
api['POST /api/streams/build-loop'] = async (q, body) => {
  const name = streamNamed(body)
  // One build per loop key (shared with the builds a save starts).
  const { key } = loopKeyOf(readStreamConfig(DIR).config, name)
  const going = loopBuilds.get(key)
  if (going && !going.done) return going
  const job = runJob('loop', `Build the picture loop of ${path.basename(DIR)}/${name}`, [path.join(REPO, 'scripts/stream.js'), '--project', DIR, '--stream', name, '--build-only'])
  loopBuilds.set(key, job)
  return job
}
const runsDir = (name) => path.join(streamOutDir(DIR, name), 'runs')
/** The stream's processing runs (capacity runs and rehearsals), newest first, without their chunks. */
/** A run that says it's running but hasn't written for 2 min died (closed, crashed): it's stopped. */
const runState = (run, file) => (run.state === 'running' && Date.now() - statSync(file).mtimeMs > 120_000 ? 'stopped' : run.state)
api['GET /api/streams/runs'] = async (q) => {
  const dir = runsDir(streamNamed(q))
  if (!existsSync(dir)) return { runs: [] }
  const runs = []
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    try {
      const { chunks, ...rest } = JSON.parse(readFileSync(path.join(dir, f), 'utf8'))
      runs.push({ ...rest, state: runState(rest, path.join(dir, f)), chunkCount: chunks.length })
    } catch {
      /* a run being written */
    }
  }
  return { runs: runs.sort((a, b) => b.created - a.created) }
}
api['GET /api/streams/run'] = async (q) => {
  const id = String(q.id ?? '')
  if (!/^[\w-]+$/.test(id)) throw httpError(400, 'bad run id')
  const file = path.join(runsDir(streamNamed(q)), `${id}.json`)
  if (!existsSync(file)) throw httpError(404, 'no such run')
  const run = JSON.parse(readFileSync(file, 'utf8'))
  return { ...run, state: runState(run, file) }
}
/** Start a capacity run or a real-time rehearsal (never live: the Studio doesn't pass --live). */
api['POST /api/streams/run'] = async (q, body) => {
  const name = streamNamed(body)
  const kind = body?.kind === 'rehearsal' ? 'rehearsal' : 'capacity'
  const minutes = Math.max(1, Math.min(240, Number(body?.minutes) || (kind === 'capacity' ? 20 : 10)))
  const workers = Math.max(1, Math.min(8, Math.round(Number(body?.workers) || 2)))
  const args = [path.join(REPO, 'scripts/stream.js'), '--project', DIR, '--stream', name, '--minutes', String(minutes), '--workers', String(workers)]
  if (kind === 'capacity') args.push('--capacity')
  else {
    if (liveStatus(name)) throw httpError(409, `${name} is running: a rehearsal would share its control files`)
    args.push('--discard')
    if (body?.lead != null) args.push('--lead', String(Math.max(0, Number(body.lead))))
    if (body?.buffer != null) args.push('--buffer', String(Math.max(1, Math.round(Number(body.buffer)))))
  }
  return runJob(kind, `${kind === 'capacity' ? 'Capacity run' : 'Rehearsal'}: ${minutes} min, ${workers} worker(s)`, args)
}
/** Fonts the bar can use (in the project's stream/ folder, assets/fonts/ and the system's), with their names. */
let fontsCache = null
api['GET /api/streams/fonts'] = async () => {
  const { listFonts } = await import('../stream/config.js')
  fontsCache ??= listFonts(DIR)
  return { fonts: fontsCache }
}
/**
 * Save the visuals (and render settings) to stream.json, after the schema and
 * the stream checks: errors refuse the save, warnings come back with it.
 */
api['PUT /api/streams/visuals'] = async (q, body) => {
  const file = path.join(DIR, 'stream.json')
  const read = readStreamConfig(DIR)
  if (read.source !== 'stream.json') throw httpError(400, 'this project has no stream.json yet: run npm run migrate-stream')
  const next = { ...read.config }
  if (body?.visuals) next.visuals = body.visuals
  if (body?.render) next.render = body.render
  const { checkStreamJson } = await import('../project/load.js')
  const schema = checkStreamJson(next)
  if (schema.length) throw httpError(400, `stream.json would not be valid: ${schema.slice(0, 3).join('; ')}`)
  const checks = checkStreamConfig(next, { dir: DIR, project: current().read.project.name })
  if (checks.some((p) => p.level === 'error')) return { saved: false, problems: checks }
  writeFileSync(file, formatJson(next))
  const building = buildLoopsFor(next)
  return { saved: true, problems: checks, building }
}
/** A stream's YouTube fields (title, description, privacy, category), saved in stream.json. */
api['PUT /api/streams/youtube'] = async (q, body) => {
  const name = streamNamed(body)
  const file = path.join(DIR, 'stream.json')
  const read = readStreamConfig(DIR)
  if (read.source !== 'stream.json') throw httpError(400, 'this project has no stream.json yet: run npm run migrate-stream')
  if (!read.config.streams?.[name]) throw httpError(404, `no stream ${name}`)
  const yt = {}
  for (const k of ['title', 'description', 'privacy', 'category']) {
    const v = body?.youtube?.[k]
    if (typeof v === 'string' && v.trim() !== '') yt[k] = k === 'description' ? v : v.trim()
  }
  if (yt.privacy && !['public', 'unlisted', 'private'].includes(yt.privacy)) throw httpError(400, 'privacy: public, unlisted or private')
  const next = { ...read.config, streams: { ...read.config.streams, [name]: { ...read.config.streams[name], youtube: yt } } }
  const { checkStreamJson } = await import('../project/load.js')
  const schema = checkStreamJson(next)
  if (schema.length) throw httpError(400, `stream.json would not be valid: ${schema.slice(0, 3).join('; ')}`)
  writeFileSync(file, formatJson(next))
  return { saved: true, youtube: yt }
}
/** Loop builds going, by loop key (one build per key: streams with the same picture share it). */
const loopBuilds = new Map() // key → job
function loopKeyOf(config, name) {
  const st = streamSettings(config, name)
  return { st, key: loopKey({ visuals: visualsFor(config, st), dir: DIR, project: current().read.project.name, size: st.size, fps: st.fps, videoBitrate: st.videoBitrate }) }
}
const loopFile = (key) => path.join(STREAM_OUT, path.basename(DIR), `loop-${key}.mp4`)
/** Start building every loop-mode stream's loop that isn't cached or already building. Returns the jobs. */
function buildLoopsFor(config) {
  const out = []
  for (const name of Object.keys(config.streams ?? {})) {
    const { st, key } = loopKeyOf(config, name)
    if (st.mode !== 'loop' || existsSync(loopFile(key))) continue
    const going = loopBuilds.get(key)
    if (going && !going.done) {
      out.push({ stream: name, key, job: going.id })
      continue
    }
    const job = runJob('loop', `Build the picture loop of ${path.basename(DIR)}/${name}`, [path.join(REPO, 'scripts/stream.js'), '--project', DIR, '--stream', name, '--build-only'])
    loopBuilds.set(key, job)
    out.push({ stream: name, key, job: job.id })
  }
  return out
}
const liveLog = (name) => path.join(streamOutDir(DIR, name), 'live.log')
/**
 * Go live (the user asked, 2026-12-09: a button to start a test stream): runs
 * scripts/stream.js --live for this stream in its own process, detached, so
 * it keeps going if the Studio stops. Needs a key in keys.json. Its output
 * (keys masked) goes to out/stream/<project>/<stream>/live.log.
 */
api['POST /api/streams/start'] = async (q, body) => {
  const name = streamNamed(body)
  const read = readStreamConfig(DIR)
  const st = streamSettings(read.config, name)
  if (st.mode !== 'loop') throw httpError(400, 'segment mode is not built yet: this stream cannot start')
  if (!hasKey(`${path.basename(DIR)}/${name}`)) throw httpError(400, `no stream key for ${path.basename(DIR)}/${name} in ${secretPaths().keys}`)
  if (liveStatus(name)) throw httpError(409, `${name} is already running`)
  const checks = checkStreamConfig(read.config, { dir: DIR, project: current().read.project.name })
  if (checks.some((p) => p.level === 'error')) throw httpError(400, `fix stream.json first: ${checks.find((p) => p.level === 'error').message}`)
  auditGate('live', body)
  const { openSync } = await import('fs')
  mkdirSync(streamOutDir(DIR, name), { recursive: true })
  const log = openSync(liveLog(name), 'w')
  const p = spawn(process.execPath, [path.join(REPO, 'scripts/stream.js'), '--project', DIR, '--stream', name, '--live'], {
    cwd: REPO,
    env: { ...process.env, AUTOAMB_PROJECT: DIR },
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
  })
  p.unref()
  const { key } = loopKeyOf(read.config, name)
  return { started: true, pid: p.pid, loopReady: existsSync(loopFile(key)), log: path.relative(REPO, liveLog(name)) }
}
/**
 * Set a stream's key (pasted from YouTube Studio): written to the secrets folder's
 * keys.json under '<project>/<stream>'. The key is never sent back.
 */
api['POST /api/streams/key'] = async (q, body) => {
  const name = streamNamed(body)
  const key = String(body?.key ?? '').trim()
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw httpError(400, 'that does not look like a stream key (letters, digits and dashes, as YouTube Studio shows it)')
  const { keys, dir } = secretPaths()
  mkdirSync(dir, { recursive: true })
  let all = {}
  try {
    all = JSON.parse(readFileSync(keys, 'utf8'))
  } catch {
    /* a new keys file */
  }
  all[`${path.basename(DIR)}/${name}`] = key
  writeFileSync(keys, JSON.stringify(all, null, 2) + '\n')
  return { set: true, id: `${path.basename(DIR)}/${name}` }
}
/** Stop a running stream: its stop file (it finishes the current chunk and closes cleanly). */
api['POST /api/streams/stop'] = async (q, body) => {
  const name = streamNamed(body)
  const running = liveStatus(name)
  if (!running) throw httpError(409, `${name} isn't running`)
  writeFileSync(path.join(streamOutDir(DIR, name), 'stop'), '')
  return { stopping: true }
}
// ── the box (the stream host, over ssh: src/studio/box.js) ──
api['GET /api/box'] = async () => ({ host: boxHost(), local: localGit() })
api['POST /api/box/host'] = async (q, body) => {
  const host = String(body?.host ?? '').trim()
  if (host && !/^[A-Za-z0-9._-]+@[A-Za-z0-9.:-]+$|^[A-Za-z0-9._-]+$/.test(host)) throw httpError(400, 'the box: user@host (or an ssh alias)')
  setBoxHost(host || null)
  return { host: boxHost() }
}
api['GET /api/box/status'] = async () => ({ ...(await boxStatus()), project: path.basename(DIR) })
/** The project a box call is about: `project` if given, else the open one. */
const boxProject = (q) => {
  const p = String(q?.project ?? path.basename(DIR))
  if (!/^[a-z0-9_-]+$/i.test(p)) throw httpError(400, 'bad project name')
  return p
}
/**
 * Publish the open project to the box (scripts/host-sync.js): its content release, config and the
 * audio its layers use; only what changed goes. `dryRun` says what would go. HOSTING-SPEC §10.
 */
api['POST /api/box/sync'] = async (q, body) => {
  const host = boxHost()
  if (!host) throw httpError(400, 'no box set')
  const busy = [...jobs.values()].find((j) => j.kind === 'box-sync' && !j.done)
  if (busy) return busy
  const dry = Boolean(body?.dryRun)
  const args = [path.join(REPO, 'scripts/host-sync.js'), '--host', host, '--project', DIR]
  if (dry) args.push('--dry-run')
  if (body?.limit !== undefined) args.push('--limit', String(Math.max(0, Number(body.limit) || 0)))
  // Its per-file list (indented) would push the summary out of the job's last 200 lines.
  return runJob('box-sync', dry ? 'Check what the box needs' : 'Publish to the box', args, { keep: (l) => !l.startsWith('  ') })
}
/** A stream on the box: start (gated by audits, like going live here: the open project only), stop, restart. */
api['POST /api/box/stream'] = async (q, body) => {
  const name = streamNamed(body)
  const project = boxProject(body)
  const action = String(body?.action ?? '')
  if (action === 'start') {
    if (project !== path.basename(DIR)) throw httpError(400, `open ${project} to start its streams (its audits are checked first)`)
    auditGate('live', body)
  }
  return boxStream(project, name, action)
}
/** Take a stream off the box: its service, its YouTube stream and key, its run files (and the project's content, if asked and unused). */
api['POST /api/box/remove'] = async (q, body) =>
  boxRemove(boxProject(body), streamNamed(body), { deleteVideo: Boolean(body?.deleteVideo), removeContent: Boolean(body?.removeContent) })
/** A stream's YouTube state on the box (kept a minute; `fresh` asks again). */
api['GET /api/box/youtube'] = async (q) => boxYoutubeState(boxProject(q), streamNamed(q), { fresh: q.fresh === '1' })
/** YouTube on the box: make the key, show it (on request only), apply title / description / privacy / category. */
api['POST /api/box/youtube'] = async (q, body) => boxYoutube(boxProject(body), streamNamed(body), String(body?.action ?? ''), body?.fields ?? {})
api['GET /api/box/log'] = async (q) => (q.stream ? boxLog(boxProject(q), streamNamed(q), q.lines) : deployLog(q.lines))
api['POST /api/box/deploy'] = async () => deployNow()
/** The last lines of a stream's live log (keys already masked by stream.js). */
api['GET /api/streams/log'] = async (q) => {
  const file = liveLog(streamNamed(q))
  if (!existsSync(file)) return { lines: [] }
  const { maskSecrets } = await import('../stream/secrets.js')
  return { lines: readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim()).slice(-40).map(maskSecrets) }
}
api['GET /api/projects'] = async () => ({
  current: path.basename(DIR),
  dir: path.relative(REPO, DIR),
  projects: listProjects(PROJECTS).map((name) => {
    let title = name
    try {
      title = JSON.parse(readFileSync(path.join(PROJECTS, name, 'project.json'), 'utf8')).name ?? name
    } catch {
      /* a broken project.json still lists by its folder */
    }
    return { name, title, current: path.resolve(PROJECTS, name) === path.resolve(DIR) }
  }),
  libraries: Object.keys(localSettings().libraries ?? {}),
  // Switching needs the launcher (npm run studio); a bare server.js can't.
  canSwitch: Boolean(process.send),
})
/**
 * Switch to another project: the server holds one project from boot, so it
 * tells the launcher (src/studio/main.js, over IPC) which to open next and
 * exits; the launcher starts it again on the same port. Refused while a job
 * (pack build, push, render) is running, since it would be cut off; local
 * test streams run detached and carry on.
 */
api['POST /api/projects/switch'] = async (q, body) => {
  const name = String(body?.name ?? '')
  if (!listProjects(PROJECTS).includes(name)) throw httpError(404, `no project named ${name} under projects/`)
  if (path.resolve(PROJECTS, name) === path.resolve(DIR)) return { switching: false, current: name }
  if (!process.send) throw httpError(409, `the Studio was started without its launcher: restart it with npm run studio -- --project projects/${name}`)
  const busy = [...jobs.values()].filter((j) => !j.done)
  if (busy.length && !body?.force) throw Object.assign(httpError(409, `wait for ${busy.map((j) => j.label).join(', ')} to finish first`), { data: { busy: busy.map((j) => j.label) } })
  process.send({ switchTo: `projects/${name}` })
  // Exit once this answer is on its way; the launcher starts the next server.
  setTimeout(() => process.exit(0), 200)
  return { switching: true, to: name }
}
/** New project from the template (src/project/create.js). It doesn't switch to it. */
api['POST /api/projects/new'] = async (q, body) => {
  try {
    const { slug } = createProject(PROJECTS, { name: body?.name, library: body?.library, ownAudio: Boolean(body?.ownAudio) })
    return { created: slug, dir: `projects/${slug}` }
  } catch (err) {
    throw httpError(400, err.message)
  }
}

// ── static files ──
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.TTF': 'font/ttf', '.json': 'application/json', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.mp4': 'video/mp4' }
function sendFile(req, res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end('not found')
    return
  }
  const size = statSync(file).size
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '')
  if (range) {
    const start = range[1] ? Number(range[1]) : 0
    const end = range[2] ? Number(range[2]) : size - 1
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 })
    createReadStream(file, { start, end }).pipe(res)
  } else {
    // The page itself is always checked again, so a new Studio build shows on reload (its scripts have hashed names).
    const cache = type.startsWith('text/html') ? { 'Cache-Control': 'no-cache' } : {}
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', ...cache })
    createReadStream(file).pipe(res)
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const route = api[`${req.method} ${url.pathname}`]
  try {
    if (route) {
      let body = null
      if (req.method === 'POST' || req.method === 'PUT') {
        // A page for another project (a tab left open across a project switch: the server
        // restarts on the same address) must not change this one.
        const pageProject = req.headers['x-autoamb-project']
        if (pageProject && pageProject !== PROJECT_TAG) {
          throw Object.assign(httpError(409, `This tab is for the project "${pageProject}", but the Studio is now on "${PROJECT_TAG}". Reload the page.`), { data: { wrongProject: true, page: pageProject, current: PROJECT_TAG } })
        }
        // Only the Studio's own page may change things: a page from elsewhere
        // (its Origin) can't create projects or start renders here.
        const origin = req.headers.origin
        if (origin) {
          let host = ''
          try {
            host = new URL(origin).host
          } catch {}
          if (host !== req.headers.host) throw httpError(403, 'requests from other sites are refused')
        }
        const chunks = []
        for await (const c of req) chunks.push(c)
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')
        } catch (err) {
          throw httpError(400, `the body isn't JSON: ${err.message}`)
        }
      }
      // A render the player asked for moments ago (it asks again, by byte range, when you seek): served from here.
      // (only renders whose address says everything about them: a file's listen or seam)
      const binKey = req.method === 'GET' && KEEP_BINARY.has(url.pathname) ? `${url.pathname}${url.search}|${url.pathname === '/api/listen/file' ? current().key : ''}` : null
      const kept = binKey ? recentBinary.get(binKey) : null
      // the page gone or no longer wanting it (a newer zoom, another listen): renders for it stop
      const gone = new AbortController()
      res.on('close', () => { if (!res.writableFinished) gone.abort() })
      const out = kept ?? (await route(Object.fromEntries(url.searchParams), body, { signal: gone.signal }))
      if (out?.binary) {
        if (binKey && !kept) {
          recentBinary.set(binKey, out)
          while (recentBinary.size > 6) recentBinary.delete(recentBinary.keys().next().value)
          setTimeout(() => recentBinary.get(binKey) === out && recentBinary.delete(binKey), 10 * 60 * 1000).unref?.()
        }
        // byte ranges, so audio can seek in a render (without them the browser starts from 0 on every seek)
        const total = out.binary.length
        const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
        const head = { 'Content-Type': out.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...out.headers }
        if (m && (m[1] || m[2])) {
          let start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]))
          let end = m[1] && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1
          if (start >= total || start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` }).end()
            return
          }
          res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 }).end(out.binary.subarray(start, end + 1))
          return
        }
        res.writeHead(200, { ...head, 'Content-Length': total }).end(out.binary)
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out))
      return
    }
    const p = decodeURIComponent(url.pathname)
    if (p.startsWith('/audio/')) {
      const lib = current().audioDir
      const file = lib && under(lib, p.slice('/audio/'.length))
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    if (p.startsWith('/stream-files/')) {
      // Only the streams' previews: out/stream/<project>/<stream>/preview.mp4
      const rel = p.slice('/stream-files/'.length)
      const file = /^[a-z0-9_-]+\/[a-z0-9_-]+\/preview\.mp4$/i.test(rel) && under(STREAM_OUT, rel)
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    if (p.startsWith('/stream-loop/')) {
      // A cached picture loop: out/stream/<project>/loop-<key>.mp4
      const rel = p.slice('/stream-loop/'.length)
      const file = /^[a-z0-9_-]+\/loop-[0-9a-f]+\.mp4$/i.test(rel) && under(STREAM_OUT, rel)
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    if (p.startsWith('/stream-assets/')) {
      // The current project's stream images (<project>/stream/), for the Picture's approximation.
      const file = under(path.join(DIR, 'stream'), p.slice('/stream-assets/'.length))
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    if (p.startsWith('/stream-font/')) {
      // The bar font a stream's visuals resolve to (stream.json visuals.bar.font, else the bundled one): for the Picture's approximation, on this machine only.
      const name = p.slice('/stream-font/'.length)
      if (!/^[a-z0-9_-]+$/i.test(name)) return res.writeHead(404).end()
      // ?font=<file>: that font (an unsaved pick in the visuals editor), else the stream's own.
      const asked = url.searchParams.get('font')
      if (asked) {
        const { findFont } = await import('../stream/config.js')
        const f = /^[\w .()-]+\.(ttf|otf)$/i.test(asked) ? findFont(asked, DIR) : null
        return f ? sendFile(req, res, f) : res.writeHead(404).end()
      }
      const read = readStreamConfig(DIR)
      return sendFile(req, res, assetsFor(visualsFor(read.config, streamSettings(read.config, name)), DIR).font)
    }
    if (p === '/stream-brand/title.png') {
      // ?subtext=(v0.2): the title with that version text (made once and cached); none: the original.
      const subtext = (url.searchParams.get('subtext') ?? '').slice(0, 40)
      const { titleFor } = await import('../stream/logoTitle.js')
      try {
        return sendFile(req, res, titleFor(subtext ? { bar: { logo: { subtext } } } : {}, DIR))
      } catch (err) {
        return res.writeHead(500, { 'Content-Type': 'text/plain' }).end(String(err.message))
      }
    }
    if (p === '/stream-brand/gear.png') {
      return sendFile(req, res, ASSETS.gear)
    }
    if (p.startsWith('/renders/')) {
      const file = under(RENDERS, p.slice('/renders/'.length))
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    // The Studio (studio/, built to studio/dist by npm run studio:build).
    if (!existsSync(path.join(WEB, 'index.html'))) return res.writeHead(503, { 'Content-Type': 'text/plain' }).end('The Studio is not built yet: run npm run studio:build')
    const file = under(WEB, p === '/' ? 'index.html' : p.slice(1))
    if (file && path.basename(file) === 'index.html' && existsSync(file)) {
      // The page says which project it is, so the browser keeps each project's drafts and places apart.
      const tag = `<meta name="autoamb-project" content="${PROJECT_TAG}">`
      const html = readFileSync(file, 'utf8').replace('<head>', `<head>\n    ${tag}`)
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }).end(html)
    }
    return file ? sendFile(req, res, file) : res.writeHead(404).end()
  } catch (err) {
    if (res.destroyed) return // the page stopped waiting (a cancelled render)
    res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: err.message, ...(err.data ?? {}) }))
  }
})
// Warm the saved project's plan around now (the transport's default mix), so
// the first mix chunk doesn't wait for it.
async function warm() {
  const s = current()
  if (!s.compiled) return
  const { sc } = await scapeFor(s, { mode: 'mix' }, seedOf(s))
  const now = Math.floor(Date.now() / 1000)
  await quietly(async () => sc.eventsInWindow(now, now + 30))
}
server.listen(PORT, '127.0.0.1', () => {
  setTimeout(() => warm().catch(() => {}), 100)
  console.log(`AutoAmb Studio: http://localhost:${PORT}  (project ${path.relative(REPO, DIR)})`)
})
// Also on the IPv6 loopback: "localhost" tries ::1 first on Windows, and a
// refused ::1 costs ~0.2 s before falling back to 127.0.0.1. Loopback only.
const server6 = http.createServer((req, res) => server.emit('request', req, res))
server6.on('error', () => {}) // no IPv6 loopback here: 127.0.0.1 is enough
server6.listen(PORT, '::1')
