/**
 * Leave duplicate audio out of each layer (see scripts/duplicates.js).
 *
 *   npm run exclude-duplicates            dry run: print what would change
 *   npm run exclude-duplicates -- --write write the layer files
 *
 * Within a layer, when several files of one duplicate group are in its sets,
 * one is kept and the others are added to the `exclude` list of each set that
 * has them. Kept: a file added by name (include) if any, else one without a
 * "(2)" copy suffix, else the first by name. Nothing is deleted, and an
 * exclusion can be undone in the Studio (Restore) or by editing the JSON.
 *
 * Stems layers are skipped: their pieces may share identical stems on purpose.
 * Duplicates across different layers are only reported.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { readProject, defaultProjectDir, resolveLibrary } from '../src/project/load.js'
import { setPatterns } from '../src/project/compile.js'
import { formatJson } from '../src/project/format.js'

const write = process.argv.includes('--write')
const projectDir = defaultProjectDir()
const { project, layers } = readProject(projectDir)
const cacheDir = path.join(projectDir, 'cache')
const { groups } = JSON.parse(await fs.readFile(path.join(cacheDir, 'duplicates.json'), 'utf8'))
const audioDir = resolveLibrary(projectDir, project.library)

const COPY = / \(\d+\)(\.[^.]+)$/
const listings = {}
const filesIn = async (folder) =>
  (listings[folder] ??= (await fs.readdir(path.join(audioDir, folder))).sort())

const groupOf = new Map() // 'folder/file' → group index
groups.forEach((g, i) => g.files.forEach((f) => groupOf.set(f.file, i)))

const changed = []
const crossLayer = new Map() // group → Set(layer)
for (const [name, json] of Object.entries(layers)) {
  if (json.preset === 'stems' || !json.sets || !json.folder) continue
  const files = await filesIn(json.folder)
  const inSets = new Map() // file → [set names]
  for (const [set, def] of Object.entries(json.sets)) {
    const res = setPatterns(def).map((p) => new RegExp(`^${p}$`))
    for (const f of files) if (res.some((r) => r.test(f))) (inSets.get(f) ?? inSets.set(f, []).get(f)).push(set)
  }
  const byGroup = new Map()
  for (const f of inSets.keys()) {
    const g = groupOf.get(`${json.folder}/${f}`)
    if (g === undefined) continue
    ;(byGroup.get(g) ?? byGroup.set(g, []).get(g)).push(f)
    ;(crossLayer.get(g) ?? crossLayer.set(g, new Set()).get(g)).add(name)
  }
  const added = []
  for (const members of byGroup.values()) {
    if (members.length < 2) continue
    const included = (f) => inSets.get(f).some((s) => json.sets[s].include?.includes(f))
    const keep =
      members.find(included) ?? members.find((f) => !COPY.test(f)) ?? [...members].sort()[0]
    for (const f of members) {
      if (f === keep) continue
      for (const s of inSets.get(f)) {
        const set = json.sets[s]
        if (set.include?.includes(f)) set.include = set.include.filter((x) => x !== f)
        set.exclude = [...new Set([...(set.exclude ?? []), f])].sort()
        added.push(`${s}: ${f}  (copy of ${keep})`)
      }
    }
  }
  if (added.length) {
    changed.push({ name, added })
    if (write) await fs.writeFile(path.join(projectDir, 'layers', `${name}.json`), formatJson(json))
  }
}

for (const { name, added } of changed) {
  console.log(`${name}: ${added.length} excluded`)
  for (const a of added) console.log(`  ${a}`)
}
const shared = [...crossLayer.entries()].filter(([, s]) => s.size > 1)
if (shared.length) {
  console.log(`\nThe same sound in more than one layer (not changed):`)
  for (const [g, s] of shared) {
    console.log(`  ${[...s].join(', ')}: ${groups[g].files.map((f) => f.file).join(' = ')}`)
  }
}
console.log(write ? '\nWritten.' : '\nDry run: add --write to change the layer files.')
