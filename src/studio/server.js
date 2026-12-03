/**
 * AutoAmb Studio: a local web UI over a project folder.
 *
 *   npm run studio [-- --port 5177] [--project projects/deadspace]
 *
 * Reads the project's JSON on every request (so edits in an editor show up
 * at once), and writes layer files back in the canonical format, after
 * checking them against the schema. Binds to 127.0.0.1 only.
 */
import http from 'http'
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, renameSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createHash } from 'crypto'
import { readProject, checkLayer, defaultProjectDir, resolveLibrary, REPO } from '../project/load.js'
import { compileProject, compileLayer, setPatterns } from '../project/compile.js'
import { formatJson } from '../project/format.js'
import { createDirector } from '../director/stateless.js'
import { createSoundscape, normalizeLayers } from '../engine/soundscape.js'
import { loadAudioFiles, normalizeSets, measurementStore } from '../utils/audio.js'
import { runStream } from '../stream/streamer.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(HERE, 'public')
const WEB = path.join(HERE, '..', '..', 'studio', 'dist')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const PORT = Number(arg('port', process.env.AUTOAMB_STUDIO_PORT ?? 5177))
const DIR = path.resolve(REPO, arg('project', defaultProjectDir()))
const RENDERS = path.join(REPO, 'out/studio')
const schemas = Object.fromEntries(
  ['project', 'tags', 'layer'].map((n) => [n, JSON.parse(readFileSync(path.join(HERE, '../project/schema', `${n}.schema.json`), 'utf8'))]),
)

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
function current() {
  const read = readProject(DIR)
  const key = createHash('sha1').update(JSON.stringify([read.project, read.tags, read.layers])).digest('hex')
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
    const layer = s.compiled.layers[name]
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

// ── files ↔ layers ──
const AUDIO = /\.(ogg|mp3|wav|flac)$/i
const listings = new Map() // folder → file names (until a rescan)
function listFolder(s, folder) {
  if (!listings.has(folder)) {
    const dir = s.audioDir && under(s.audioDir, folder)
    listings.set(folder, dir && existsSync(dir) ? readdirSync(dir).filter((f) => AUDIO.test(f)).sort() : [])
  }
  return listings.get(folder)
}
const matcher = (patterns) => {
  const res = patterns.map((p) => new RegExp('^' + p + '$'))
  return (name) => res.some((r) => r.test(name))
}
/** Sets of a layer JSON as { name: set } (stems: the four derived sets). */
const setsOfJson = (json) =>
  json.preset === 'stems'
    ? Object.fromEntries([0, 1, 2, 3].map((i) => [String(i), { files: [json.stemFiles.replace('{n}', String(i + 1))] }]))
    : (json.sets ?? {})

/** Every file of a folder: which layer/sets it is in (and how), and which it is excluded from. */
/** 'folder/file' → the other files with the same audio (npm run duplicates). */
function duplicatesOf(s) {
  const file = s.compiled && path.join(s.compiled.config.cacheDir, 'duplicates.json')
  const map = new Map()
  if (!file || !existsSync(file)) return map
  for (const g of JSON.parse(readFileSync(file, 'utf8')).groups) {
    const all = g.files.map((f) => f.file)
    for (const f of all) map.set(f, all.filter((x) => x !== f))
  }
  return map
}

async function folderFiles(s, folder) {
  const dupes = duplicatesOf(s)
  const names = listFolder(s, folder)
  const links = []
  for (const [layer, json] of Object.entries(s.read.layers)) {
    if (json.folder !== folder) continue
    for (const [set, def] of Object.entries(setsOfJson(json))) {
      links.push({ layer, set, def, match: matcher(setPatterns(def)), stems: json.preset === 'stems' })
    }
  }
  const store = s.compiled ? await measurementStore(s.compiled.config.cacheDir, folder) : { data: { files: {} } }
  return names.map((name) => {
    const m = store.data.files[name]
    const sets = []
    const excluded = []
    for (const l of links) {
      if (l.match(name)) sets.push({ layer: l.layer, set: l.set, how: l.def.include?.includes(name) ? 'added' : 'pattern', stems: l.stems })
      else if (l.def.exclude?.includes(name)) excluded.push({ layer: l.layer, set: l.set })
    }
    const copies = dupes.get(`${folder}/${name}`) ?? []
    return { name, duration: m?.valid ? m.duration : null, loudness: m?.loudness ?? null, sets, excluded, copies }
  })
}

/** A link change applied to a copy of a layer's JSON. */
function linkChange(json, op) {
  const j = structuredClone(json)
  if (j.preset === 'stems') throw httpError(400, 'stems layers take their pieces from the stemFiles pattern; change that instead')
  j.sets ??= {}
  const set = (name) => {
    if (!j.sets[name]) throw httpError(400, `no set '${name}'`)
    return j.sets[name]
  }
  const tidy = (st) => {
    for (const k of ['files', 'include', 'exclude']) if (st[k] && !st[k].length) delete st[k]
  }
  const add = (st, names) => {
    const byPattern = matcher(st.files ?? [])
    for (const n of names) {
      st.exclude = (st.exclude ?? []).filter((x) => x !== n)
      if (!byPattern(n) && !(st.include ?? []).includes(n)) (st.include ??= []).push(n)
    }
    tidy(st)
  }
  const remove = (st, names) => {
    const byPattern = matcher(st.files ?? [])
    for (const n of names) {
      st.include = (st.include ?? []).filter((x) => x !== n)
      if (byPattern(n) && !(st.exclude ?? []).includes(n)) (st.exclude ??= []).push(n)
    }
    tidy(st)
  }
  switch (op.action) {
    case 'add':
      add(set(op.set), op.files)
      break
    case 'remove':
      remove(set(op.set), op.files)
      break
    case 'newSet':
      if (!/^[a-z0-9_]+$/i.test(op.set ?? '')) throw httpError(400, 'set names: letters, digits and _')
      if (j.sets[op.set]) throw httpError(400, `set '${op.set}' already exists`)
      if (!op.files?.length) throw httpError(400, 'pick some files for the new set')
      j.sets[op.set] = { include: [...op.files] }
      break
    case 'addPattern':
      try {
        new RegExp(op.pattern)
      } catch (err) {
        throw httpError(400, `bad pattern: ${err.message}`)
      }
      ;(set(op.set).files ??= []).push(op.pattern)
      break
    case 'removePattern':
      set(op.set).files = (set(op.set).files ?? []).filter((p) => p !== op.pattern)
      tidy(set(op.set))
      break
    case 'freeze': // the set's current matches as a plain list: patterns and exclusions dropped
      set(op.set).include = [...op.files]
      delete set(op.set).files
      delete set(op.set).exclude
      tidy(set(op.set))
      break
    default:
      throw httpError(400, `unknown action ${op.action}`)
  }
  return j
}

function checked(s, name, json) {
  const problems = checkLayer(json, s.read.tags)
  if (problems.length) throw httpError(400, `${name}: ${problems.join(' · ')}`)
  compileLayer(json)
  return json
}
const writeLayer = (name, json) => writeFileSync(path.join(DIR, 'layers', `${name}.json`), formatJson(json))

// ── API ──
const api = {
  'GET /api/project': async () => {
    const s = current()
    return {
      dir: path.relative(REPO, DIR),
      project: s.read.project,
      tags: s.read.tags,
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
    const layer = s.compiled?.layers[q.name]
    if (!layer) throw httpError(404, `no layer ${q.name}`)
    const f = await filesOf(s, q.name)
    const sets = {}
    for (const [set, list] of Object.entries(f.validFiles)) {
      sets[set] = list.map((file, i) => ({ file, duration: f.durations[set]?.[i], loudness: f.loudness?.[set]?.[i] }))
    }
    return { folder: layer.category, sets }
  },
  'GET /api/folders': async () => {
    const s = current()
    if (!s.audioDir || !existsSync(s.audioDir)) return []
    return readdirSync(s.audioDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== 'bin')
      .map((d) => d.name)
      .sort()
  },
  'GET /api/folder': async (q) => ({ folder: q.folder, files: await folderFiles(current(), q.folder) }),
  'POST /api/rescan': async () => {
    listings.clear()
    return { ok: true }
  },
  'GET /api/match': async (q) => {
    let m
    try {
      m = matcher([q.pattern])
    } catch (err) {
      throw httpError(400, `bad pattern: ${err.message}`)
    }
    return { files: listFolder(current(), q.folder).filter(m) }
  },
  /**
   * Change which files a set holds: { layer, action, set, files, pattern, to: { layer, set } }.
   * action: add | remove | move | newSet | addPattern | removePattern | freeze.
   * Writes only if every changed layer still passes its checks.
   */
  'POST /api/link': async (q, op) => {
    const s = current()
    const json = s.read.layers[op.layer]
    if (!json) throw httpError(404, `no layer ${op.layer}`)
    if (op.action !== 'move') {
      writeLayer(op.layer, checked(s, op.layer, linkChange(json, op)))
      return { ok: true }
    }
    const target = s.read.layers[op.to?.layer]
    if (!target) throw httpError(404, `no layer ${op.to?.layer}`)
    if (target.folder !== json.folder) throw httpError(400, `${op.to.layer} uses folder ${target.folder}, not ${json.folder}`)
    if (op.to.layer === op.layer) {
      const mid = linkChange(json, { action: 'remove', set: op.set, files: op.files })
      writeLayer(op.layer, checked(s, op.layer, linkChange(mid, { action: 'add', set: op.to.set, files: op.files })))
    } else {
      const from = checked(s, op.layer, linkChange(json, { action: 'remove', set: op.set, files: op.files }))
      const to = checked(s, op.to.layer, linkChange(target, { action: 'add', set: op.to.set, files: op.files }))
      writeLayer(op.layer, from)
      writeLayer(op.to.layer, to)
    }
    return { ok: true }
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
  'GET /api/marks': async () => {
    const dir = path.join(REPO, 'out/marks')
    if (!existsSync(dir)) return []
    const latest = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().at(-1)
    return latest ? JSON.parse(readFileSync(path.join(dir, latest), 'utf8')) : []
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
    const base = s.compiled.layers[name]
    if (!base) throw httpError(400, `no layer '${name}'`)
    const seconds = Math.min(300, Math.max(10, Number(body.seconds ?? 120)))
    const keys = (body.keys ?? [[0, 0], [seconds / 2, 2], [seconds, 0]])
      .map(([t, v]) => [Math.max(0, Math.min(seconds, Number(t))), Math.max(0, Math.min(2, Number(v)))])
      .sort((a, b) => a[0] - b[0])
    const seed = String(body.seed || Math.random().toString(36).slice(2, 8))
    const key = createHash('sha1').update(JSON.stringify([s.key, 'audition', name, seed, seconds, keys])).digest('hex').slice(0, 16)
    const file = path.join(RENDERS, `${key}.flac`)
    if (!existsSync(file)) {
      const T = 1_764_000_000 // on the chunk and epoch grids
      const level = (t) => {
        const x = t - T
        if (x <= keys[0][0]) return keys[0][1]
        for (let i = 1; i < keys.length; i++) {
          const [t0, v0] = keys[i - 1]
          const [t1, v1] = keys[i]
          if (x <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (x - t0)) / (t1 - t0) : v1
        }
        return keys.at(-1)[1]
      }
      // Always on for the whole run (one epoch, no director fades); a
      // trigger layer just plays its sounds in turn.
      let layer = { ...base, isConstant: true, trigger: undefined, rhythm: base.rhythm }
      // A trigger layer (stingers) has no spacing of its own: play its sounds
      // one after another with 2 s between, so the shape picks the sets.
      if (base.trigger) {
        const intensity = Object.fromEntries(Object.entries(base.intensity ?? { 0: {} }).map(([k, v]) => [k, { ...v, frequency: 1 / 2 }]))
        layer = { ...layer, bufferBetweenSounds: true, variance: 0, intensity }
      }
      const cfg = {
        ...s.compiled,
        director: {},
        layers: { [name]: layer },
        config: { ...s.compiled.config, seed, startTime: T, constantEpoch: 3600, outDir: path.join(RENDERS, '_chunks') },
      }
      const files = { [name]: await filesOf(s, name) }
      const director = { intensityAt: (_, t) => level(t), activationsInRange: () => [] }
      mkdirSync(RENDERS, { recursive: true })
      const tmp = `${file}.part.flac`
      await quietly(() => runStream({ soundscape: createSoundscape(cfg, files, { director }), mainConfig: cfg, output: tmp, seconds, workers: 3 }))
      renameSync(tmp, file)
    }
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

// ── static files ──
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav' }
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
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' })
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
        const chunks = []
        for await (const c of req) chunks.push(c)
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')
      }
      const out = await route(Object.fromEntries(url.searchParams), body)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out))
      return
    }
    const p = decodeURIComponent(url.pathname)
    if (p.startsWith('/audio/')) {
      const lib = current().audioDir
      const file = lib && under(lib, p.slice('/audio/'.length))
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    if (p.startsWith('/renders/')) {
      const file = under(RENDERS, p.slice('/renders/'.length))
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    // The new Studio (studio/, built to studio/dist) at /, once built; the classic
    // plain-JS Studio stays at /classic/ until the new one covers everything.
    if (p === '/classic') return res.writeHead(301, { Location: '/classic/' }).end()
    if (p.startsWith('/classic/')) {
      const rest = p.slice('/classic'.length).replace(/^\//, '')
      const file = under(PUBLIC, rest || 'index.html')
      return file ? sendFile(req, res, file) : res.writeHead(404).end()
    }
    const root = existsSync(path.join(WEB, 'index.html')) ? WEB : PUBLIC
    const file = under(root, p === '/' ? 'index.html' : p.slice(1))
    return file ? sendFile(req, res, file) : res.writeHead(404).end()
  } catch (err) {
    res.writeHead(err.status ?? 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: err.message }))
  }
})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`AutoAmb Studio: http://localhost:${PORT}  (project ${path.relative(REPO, DIR)})`)
})
