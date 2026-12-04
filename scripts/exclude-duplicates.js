/**
 * Drop duplicate audio from each layer's file lists (see scripts/duplicates.js).
 *
 *   npm run exclude-duplicates            dry run: print what would change
 *   npm run exclude-duplicates -- --write write the layer files
 *
 * Within a layer, when several files of one duplicate group are listed in its
 * sets, one is kept and the others are removed from every set that lists
 * them. Kept: one without a "(2)" copy suffix, else the first by path. A
 * removal that would leave a set empty is skipped (and reported). Nothing is
 * deleted from the library; a removed file can be added back in the Studio.
 * Written layers are checked (checkProject) first, and formatted like the
 * Studio writes them.
 *
 * Stems layers are skipped: their pieces may share identical stems on purpose.
 * Duplicates across different layers are only reported.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { readProject, defaultProjectDir, checkProject } from '../src/project/load.js'
import { formatJson } from '../src/project/format.js'

const write = process.argv.includes('--write')
const projectDir = defaultProjectDir()
const { project, tags, layers } = readProject(projectDir)
const cacheDir = path.join(projectDir, 'cache')
const { groups } = JSON.parse(await fs.readFile(path.join(cacheDir, 'duplicates.json'), 'utf8'))

const COPY = / \(\d+\)(\.[^.]+)$/
const groupOf = new Map() // library path → group index
groups.forEach((g, i) => g.files.forEach((f) => groupOf.set(f.file, i)))

const changed = []
const skipped = []
const crossLayer = new Map() // group → Set(layer)
const next = structuredClone(layers)
for (const [name, json] of Object.entries(next)) {
  if (json.preset === 'stems' || !json.sets) continue
  const inSets = new Map() // path → [set names]
  for (const [set, def] of Object.entries(json.sets)) {
    for (const f of def.files ?? []) (inSets.get(f) ?? inSets.set(f, []).get(f)).push(set)
  }
  const byGroup = new Map()
  for (const f of inSets.keys()) {
    const g = groupOf.get(f)
    if (g === undefined) continue
    ;(byGroup.get(g) ?? byGroup.set(g, []).get(g)).push(f)
    ;(crossLayer.get(g) ?? crossLayer.set(g, new Set()).get(g)).add(name)
  }
  const removed = []
  for (const members of byGroup.values()) {
    if (members.length < 2) continue
    const keep = members.find((f) => !COPY.test(f)) ?? [...members].sort()[0]
    for (const f of members) {
      if (f === keep) continue
      for (const s of inSets.get(f)) {
        const set = json.sets[s]
        if (set.files.length === 1) {
          skipped.push(`${name}/${s}: ${f}  (copy of ${keep}, but the set's only file)`)
          continue
        }
        set.files = set.files.filter((x) => x !== f)
        removed.push(`${s}: ${f}  (copy of ${keep})`)
      }
    }
  }
  if (removed.length) changed.push({ name, removed })
}

for (const { name, removed } of changed) {
  console.log(`${name}: ${removed.length} removed`)
  for (const a of removed) console.log(`  ${a}`)
}
if (skipped.length) {
  console.log(`\nLeft in (would empty a set):`)
  for (const s of skipped) console.log(`  ${s}`)
}
const shared = [...crossLayer.entries()].filter(([, s]) => s.size > 1)
if (shared.length) {
  console.log(`\nThe same sound in more than one layer (not changed):`)
  for (const [g, s] of shared) {
    console.log(`  ${[...s].join(', ')}: ${groups[g].files.map((f) => f.file).join(' = ')}`)
  }
}

if (!write) console.log('\nDry run: add --write to change the layer files.')
else if (!changed.length) console.log('\nNothing to write.')
else {
  const problems = checkProject({ project, tags, layers: next }).filter((p) => changed.some((c) => p.file === `layers/${c.name}.json`))
  if (problems.length) {
    console.log('\nNot written: the changed layers would have problems:')
    for (const p of problems) console.log(`  ${p.file}: ${p.message}`)
    process.exitCode = 1
  } else {
    for (const { name } of changed) await fs.writeFile(path.join(projectDir, 'layers', `${name}.json`), formatJson(next[name]))
    console.log(`\nWritten: ${changed.length} layer file(s).`)
  }
}
