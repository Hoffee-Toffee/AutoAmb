/**
 * Load a project folder into the engine's config.
 *
 *   <project>/project.json      name, library, seed, render, stream, director
 *   <project>/tags.json         tag rules (limits, exclusions, colours)
 *   <project>/layers/<name>.json  one layer per file
 *   <project>/audio/            optional: the project's own audio library
 *   <project>/files.json        fingerprints of the files the layers list (path → id),
 *                               kept by the Studio, so moved files are found again
 *   <project>/cache/            file durations / loudness (made on first load)
 *
 * The folder holds no machine paths, so it can be zipped and moved. Where
 * the audio library lives on this machine comes from, in order: the
 * project's own audio/ folder, AUTOAMB_LIBRARY, or autoamb.local.json
 * ("libraries": { "<library name>": "<path>" }) at the repo root.
 * Every file is checked against schema/*.json first.
 */
import { existsSync, readFileSync, readdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import Ajv from 'ajv'
import { compileProject } from './compile.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO = path.join(HERE, '..', '..')
const schema = (name) => JSON.parse(readFileSync(path.join(HERE, 'schema', `${name}.schema.json`), 'utf8'))

let validators = null
function getValidators() {
  if (validators) return validators
  const ajv = new Ajv({ allErrors: true, strict: false })
  validators = {
    project: ajv.compile(schema('project')),
    tags: ajv.compile(schema('tags')),
    layer: ajv.compile(schema('layer')),
    stream: ajv.compile(schema('stream')),
  }
  return validators
}

/** Settings for this machine (gitignored): library paths, default project. */
export function localSettings() {
  const file = path.join(REPO, 'autoamb.local.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}

export function defaultProjectDir() {
  const p = process.env.AUTOAMB_PROJECT ?? localSettings().project ?? 'projects/deadspace'
  return path.resolve(REPO, p)
}

/** Where the project's library is on this machine (null if not found). */
export function resolveLibrary(dir, library) {
  // A project's own audio/ folder (a content release has one), unless all it holds is the
  // .gitignore that keeps sourced audio out of git (a checkout without the audio).
  const own = path.join(dir, 'audio')
  if (existsSync(own) && readdirSync(own).join('/') !== '.gitignore') return own
  if (process.env.AUTOAMB_LIBRARY) return process.env.AUTOAMB_LIBRARY
  return localSettings().libraries?.[library] ?? null
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`${file}: ${err.message}`)
  }
}

const describe = (errors) =>
  errors.map((e) => `${e.instancePath || '(top)'} ${e.message}${e.params?.additionalProperty ? ` '${e.params.additionalProperty}'` : ''}`)

/** Read and check a project folder: { project, tags, layers, problems }. */
export function readProject(dir) {
  const project = readJson(path.join(dir, 'project.json'))
  const tagsFile = path.join(dir, 'tags.json')
  const tags = existsSync(tagsFile) ? readJson(tagsFile) : {}
  const layers = {}
  const layerDir = path.join(dir, 'layers')
  for (const f of readdirSync(layerDir).filter((f) => f.endsWith('.json')).sort()) layers[f.slice(0, -5)] = readJson(path.join(layerDir, f))
  const idsFile = path.join(dir, 'files.json')
  const fileIds = existsSync(idsFile) ? readJson(idsFile) : {}
  // repairs to library files (src/utils/fixes.js): library path → list of fixes
  const fixesFile = path.join(dir, 'fixes.json')
  const fixes = existsSync(fixesFile) ? readJson(fixesFile) : {}
  // a file's own trims, fades and level, wherever it plays (file editor): library path → settings
  const fsFile = path.join(dir, 'fileSettings.json')
  const fileSettings = existsSync(fsFile) ? readJson(fsFile) : {}
  return { project, tags, layers, fileIds, fixes, fileSettings, problems: checkProject({ project, tags, layers }) }
}

/**
 * Problems with a project's files as { file, message }: the schemas and the
 * cross-checks (sets named by points, tags). Works on any { project, tags,
 * layers }, e.g. the Studio's draft before it is saved.
 */
export function checkProject({ project, tags = {}, layers }) {
  const v = getValidators()
  const problems = []
  if (!v.project(project)) for (const m of describe(v.project.errors)) problems.push({ file: 'project.json', message: m })
  if (!v.tags(tags)) for (const m of describe(v.tags.errors)) problems.push({ file: 'tags.json', message: m })
  for (const [name, json] of Object.entries(layers).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const file = `layers/${name}.json`
    if (!/^[a-z0-9_-]+$/i.test(name)) problems.push({ file, message: 'layer names: letters, digits, _ and -' })
    if (!v.layer(json)) for (const m of describe(v.layer.errors)) problems.push({ file, message: m })
    else for (const message of crossCheck(json, tags)) problems.push({ file, message })
  }
  for (const [tag, t] of Object.entries(tags)) {
    for (const other of t.excludes ?? []) if (!tags[other]) problems.push({ file: 'tags.json', message: `${tag}: excludes unknown tag '${other}'` })
  }
  return problems
}

/** Problems with one layer's JSON (schema and cross-checks), as messages. */
export function checkLayer(json, tags = {}) {
  const v = getValidators()
  if (!v.layer(json)) return describe(v.layer.errors)
  return crossCheck(json, tags)
}

/** Schema problems with a stream.json (STREAM-SPEC section 3), as messages. More checks: src/stream/config.js. */
export function checkStreamJson(json) {
  const v = getValidators()
  return v.stream(json) ? [] : describe(v.stream.errors)
}

/** Checks the schema can't express: references to sets and tags. */
function crossCheck(json, tags) {
  const out = []
  const sets = new Set(Object.keys(json.sets ?? {}))
  if (json.preset === 'stems') for (const i of [0, 1, 2, 3]) sets.add(String(i))
  const known = (n, where) => {
    if (!sets.has(n)) out.push(`${where}: no set '${n}'`)
  }
  for (const p of json.intensity ?? []) {
    for (const n of p.on ?? []) known(n, `intensity ${p.at} on`)
    for (const n of Object.keys(p.sets ?? {})) known(n, `intensity ${p.at} sets`)
  }
  for (const t of json.tiers ?? []) known(t.set, `tier ${t.at}`)
  for (const tag of json.tags ?? []) if (!tags[tag]) out.push(`tag '${tag}' is not in tags.json`)
  if (json.preset === 'heartbeat') for (const n of ['systolic', 'diastolic']) known(n, 'heartbeat preset')
  return out
}

/** The engine config for a project folder; throws if any file has problems. */
export function loadProject(dir = defaultProjectDir()) {
  const read = readProject(dir)
  if (read.problems.length) {
    const lines = read.problems.map((p) => `  ${p.file}: ${p.message}`)
    throw new Error(`Project ${dir} has problems:\n${lines.join('\n')}`)
  }
  const config = compileProject(read, {
    audioDir: resolveLibrary(dir, read.project.library),
    cacheDir: path.join(dir, 'cache'),
  })
  config.project = { dir, name: read.project.name, library: read.project.library }
  // Unpublished layers never reach the engine (packs, streams, renders): only published layers play.
  config.unpublishedLayers = Object.keys(config.unpublished)
  delete config.unpublished
  return config
}
