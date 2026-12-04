/**
 * Move a project from folder + regex file choice to explicit file lists
 * (LIBRARY-SPEC.md section 3).
 *
 *   npm run migrate-files                 dry run: check, print what would change
 *   npm run migrate-files -- --write      write the layer files and files.json
 *
 * Each set's `files` becomes the list of library paths the engine resolves
 * today (its patterns, includes and excludes, in the same sorted order), and
 * the layer's `folder`, `include`, `exclude` and the stems' `stemFiles` go.
 * files.json gets each listed file's fingerprint.
 *
 * Checks before writing, for every layer: the new form resolves to the same
 * files (with durations and loudness) as the old, and the full mix plans the
 * same sounds (file, start, length, volume, pan) over two 30-min windows.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { readProject, checkProject, resolveLibrary, defaultProjectDir } from '../src/project/load.js'
import { compileProject } from '../src/project/compile.js'
import { loadAudioFiles, normalizeSets } from '../src/utils/audio.js'
import { createSoundscape } from '../src/engine/soundscape.js'
import { fingerprint } from '../src/utils/library.js'
import { formatJson } from '../src/project/format.js'

const write = process.argv.includes('--write')
const i = process.argv.indexOf('--project')
const dir = path.resolve(i >= 0 ? process.argv[i + 1] : defaultProjectDir())
// The old form no longer passes the schema; the new one is checked after.
const read = readProject(dir)
const audioDir = resolveLibrary(dir, read.project.library)
const cacheDir = path.join(dir, 'cache')

const quiet = async (fn) => {
  const { log, warn } = console
  console.log = console.warn = () => {}
  try {
    return await fn()
  } finally {
    Object.assign(console, { log, warn })
  }
}
const loadAll = (compiled) =>
  quiet(async () => {
    const out = {}
    for (const [name, layer] of Object.entries(compiled.layers)) out[name] = await loadAudioFiles(name, { ...layer, sets: normalizeSets(layer.sets) }, compiled.config)
    return out
  })

const before = compileProject(read, { audioDir, cacheDir })
const oldFiles = await loadAll(before)

// The new layer JSON.
const layers = {}
const listed = new Set()
let changed = 0
for (const [name, json] of Object.entries(read.layers)) {
  if (json.folder === undefined) {
    layers[name] = json
    continue
  }
  changed++
  const { folder, stemFiles, ...rest } = structuredClone(json)
  const files = oldFiles[name].validFiles
  const sets = {}
  const setNames = stemFiles ? ['0', '1', '2', '3'] : Object.keys(json.sets)
  for (const s of setNames) {
    const { include, exclude, files: _patterns, ...own } = json.sets?.[s] ?? {}
    sets[s] = { files: (files[s] ?? []).map((f) => `${folder}/${f}`), ...own }
    sets[s].files.forEach((p) => listed.add(p))
  }
  layers[name] = { ...rest, sets }
  // Keep the key order readable: sets where they were (or after tags).
  const order = Object.keys(json).filter((k) => k !== 'folder' && k !== 'stemFiles')
  if (!order.includes('sets')) order.splice(order.indexOf('tags') + 1 || order.length, 0, 'sets')
  layers[name] = Object.fromEntries(order.map((k) => [k, layers[name][k]]).filter(([, v]) => v !== undefined))
}

// Check 1: the same files, lengths and loudness, set by set.
const after = compileProject({ ...read, layers }, { audioDir, cacheDir })
const newFiles = await loadAll(after)
const problems = checkProject({ ...read, layers }).map((p) => `${p.file}: ${p.message}`)
for (const name of Object.keys(layers)) {
  const folder = read.layers[name].folder
  const prefix = folder === undefined ? '' : `${folder}/`
  const a = oldFiles[name]
  const b = newFiles[name]
  for (const s of Object.keys(a.validFiles)) {
    const same =
      JSON.stringify(a.validFiles[s].map((f) => prefix + f)) === JSON.stringify(b.validFiles[s]) &&
      JSON.stringify(a.durations[s]) === JSON.stringify(b.durations[s]) &&
      JSON.stringify(a.loudness[s]) === JSON.stringify(b.loudness[s])
    if (!same) problems.push(`${name}/${s}: files differ`)
  }
}

// Check 2: the full mix plans the same sounds (paths compared by file).
const plan = (compiled, files, from, to) => {
  const sc = createSoundscape(compiled, files)
  // Every field of every sound; the name now carries its folder, so it's compared by its path.
  return sc.eventsInWindow(from, to).map(({ filename, ...e }) => ({ ...e, file: path.normalize(e.file) }))
}
const day = 86400
const windows = [[1_780_000_000, 1_780_000_000 + 1800], [1_780_000_000 + day / 2, 1_780_000_000 + day / 2 + 1800]]
let events = 0
for (const [from, to] of windows) {
  const a = plan(before, oldFiles, from, to)
  const b = plan(after, newFiles, from, to)
  events += a.length
  if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`mix ${new Date(from * 1000).toISOString()}: plans differ (${a.length} vs ${b.length} sounds)`)
}

console.log(`${changed} layers to move to file lists, ${listed.size} files listed; checked ${events} planned sounds in two 30-min windows.`)
if (problems.length) {
  console.log(`Problems:\n${problems.map((p) => `  ${p}`).join('\n')}`)
  process.exit(1)
}
console.log('Same files and the same plan.')
if (!write) {
  console.log('Dry run: nothing written (add --write).')
  process.exit(0)
}

for (const [name, json] of Object.entries(layers)) {
  if (read.layers[name].folder === undefined) continue
  await fs.writeFile(path.join(dir, 'layers', `${name}.json`), formatJson(json))
}
const ids = { ...(read.fileIds ?? {}) }
for (const p of [...listed].sort()) ids[p] ??= await fingerprint(path.join(audioDir, p))
await fs.writeFile(path.join(dir, 'files.json'), JSON.stringify(Object.fromEntries(Object.entries(ids).sort()), null, 2) + '\n')
console.log(`Wrote ${changed} layers and files.json (${Object.keys(ids).length} files).`)
