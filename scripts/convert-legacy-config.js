/**
 * One-time conversion: the old JS config → a project folder (JSON).
 *
 *   node scripts/convert-legacy-config.js [--from scripts/legacy/config.legacy.js] [--to projects/deadspace]
 *
 * Writes project.json, tags.json and layers/*.json; layers made by the old
 * helpers become presets (bed, stems, heartbeat); comments above each layer
 * become its "notes". Copies the layer caches into <project>/cache and the
 * library path into autoamb.local.json. Then it proves the conversion is
 * exact: the project, loaded and compiled, must equal the old config as the
 * engine sees it (it stops with the differences otherwise).
 */
import { promises as fs, existsSync, readFileSync } from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { compileLayer, decompileLayer } from '../src/project/compile.js'
import { diffLayers, diffConfigs } from '../src/project/compare.js'
import { loadProject, REPO } from '../src/project/load.js'
import { formatJson } from '../src/project/format.js'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const FROM = path.resolve(REPO, arg('from', 'scripts/legacy/config.legacy.js'))
const TO = path.resolve(REPO, arg('to', 'projects/deadspace'))
const { default: legacy } = await import(pathToFileURL(FROM).href)
const source = readFileSync(FROM, 'utf8').split(/\r?\n/)

/** The // comment lines right above `name:` in the layers block. */
function notesFor(name) {
  const i = source.findIndex((l) => new RegExp(`^ {4}${name}: `).test(l))
  if (i < 0) return undefined
  const lines = []
  for (let j = i - 1; j >= 0 && /^\s*\/\/ /.test(source[j]) && !/\/\/ ──/.test(source[j]); j--) {
    lines.unshift(source[j].replace(/^\s*\/\/ /, ''))
  }
  return lines.length ? lines.join(' ') : undefined
}
/** A trailing // comment on the first line in a block matching `re`. */
function inlineNote(re) {
  const line = source.find((l) => re.test(l))
  const m = line?.match(/\/\/ (.+)$/)
  return m ? m[1] : undefined
}

// ── layers ──
function toJson(name, layer) {
  const plain = decompileLayer(layer)
  let json
  const meta = layer.__preset
  if (meta?.name === 'stems') {
    const { sets, intensity, ...rest } = plain
    json = { preset: 'stems', stemFiles: meta.args[0], ...rest }
  } else if (meta?.name === 'bed') {
    const { intensity, ...rest } = plain
    json = { preset: 'bed', ...rest, tiers: meta.args[3].map(([at, set, volume]) => ({ at, set, volume })) }
  } else if (Object.values(layer.intensity ?? {}).some((l) => l.systolic_frequency && l.diastolic_frequency)) {
    // Heartbeat: frequencies back to BPM and the systole share.
    let systole = 0.4
    const intensity = plain.intensity.map((p) => {
      const level = layer.intensity[p.at]
      const sys = 1 / level.diastolic_frequency
      const beat = sys + 1 / level.systolic_frequency
      systole = Number((sys / beat).toPrecision(12))
      const { sets, ...point } = p
      return { ...point, bpm: Number((60 / beat).toPrecision(12)) }
    })
    json = { preset: 'heartbeat', ...plain, systole, intensity }
  } else {
    json = plain
  }
  // Drop anything the preset already gives, keeping the result exact.
  const want = compileLayer(json)
  for (const key of Object.keys(json)) {
    if (['preset', 'folder', 'tags', 'sets', 'tiers', 'stemFiles', 'intensity'].includes(key)) continue
    const { [key]: _, ...without } = json
    if (diffLayers(compileLayer(without), want).length === 0) json = without
  }
  const d = diffLayers(compileLayer(json), layer)
  if (d.length) throw new Error(`layer ${name} doesn't convert exactly:\n  ${d.join('\n  ')}`)
  const notes = notesFor(name)
  // Field order: what people read first.
  const order = ['notes', 'preset', 'folder', 'tags', 'always', 'rhythm', 'volume', 'normalize']
  const out = {}
  if (notes) out.notes = notes
  for (const k of order) if (json[k] !== undefined && out[k] === undefined) out[k] = json[k]
  for (const [k, v] of Object.entries(json)) if (out[k] === undefined) out[k] = v
  return out
}

const layers = {}
for (const [name, layer] of Object.entries(legacy.layers)) layers[name] = toJson(name, layer)

// ── tags ──
const tags = {}
for (const l of Object.values(legacy.layers)) for (const t of l.tags ?? []) tags[t] ??= {}
for (const [t, limit] of Object.entries(legacy.director.tagLimits ?? {})) {
  tags[t] ??= {}
  tags[t].limit = limit
  const note = inlineNote(new RegExp(`^\\s+${t}: \\d+,`))
  if (note) tags[t].notes = note
}
for (const [a, b] of legacy.director.tagExclusions ?? []) (tags[a].excludes ??= []).push(b)
const sortedTags = Object.fromEntries(Object.keys(tags).sort().map((t) => [t, tags[t]]))

// ── project ──
const { audioDir, frequencyUnit, volume, seed, ...render } = legacy.config
if (frequencyUnit !== 1) throw new Error('frequencyUnit must be 1 (spacing is in seconds)')
const { tagLimits, tagExclusions, ...director } = legacy.director
const project = {
  name: 'Dead Space',
  notes:
    'Master gain 0.6 puts the full mix at about -16 LUFS with peaks under -1 dBFS, so the -1 dBFS limiter is only a safety net. YouTube turns down anything louder than about -14 LUFS, but never turns quiet streams up.',
  library: path.basename(audioDir),
  ...(seed !== undefined ? { seed } : {}),
  render: { masterVolume: volume, ...render },
  stream: legacy.stream,
  director,
}

// ── write ──
const write = (file, data) => fs.writeFile(path.join(TO, file), formatJson(data))
await fs.mkdir(path.join(TO, 'layers'), { recursive: true })
await write('project.json', project)
await write('tags.json', sortedTags)
for (const [name, json] of Object.entries(layers)) await write(`layers/${name}.json`, json)

// Caches (durations / loudness) travel with the project.
await fs.mkdir(path.join(TO, 'cache'), { recursive: true })
for (const name of Object.keys(layers)) {
  const src = path.join(REPO, 'cache', `${name}_audio_cache.json`)
  if (existsSync(src)) await fs.copyFile(src, path.join(TO, 'cache', `${name}_audio_cache.json`))
}

// This machine's library path.
const localFile = path.join(REPO, 'autoamb.local.json')
const local = existsSync(localFile) ? JSON.parse(readFileSync(localFile, 'utf8')) : {}
local.libraries = { ...local.libraries, [project.library]: audioDir }
await fs.writeFile(localFile, JSON.stringify(local, null, 2) + '\n')

// ── prove it ──
const loaded = loadProject(TO)
const d = diffConfigs(loaded, legacy)
if (d.length) throw new Error(`The project doesn't match the old config:\n  ${d.join('\n  ')}`)
if (loaded.config.audioDir !== audioDir) throw new Error(`library resolves to ${loaded.config.audioDir}, not ${audioDir}`)
console.log(`Converted ${Object.keys(layers).length} layers and ${Object.keys(sortedTags).length} tags → ${path.relative(REPO, TO)}`)
console.log('Checked: the project compiles to exactly the old config.')
