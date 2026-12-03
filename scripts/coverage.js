/**
 * Which audio files the config uses, and which it doesn't.
 *
 *   npm run coverage            writes out/coverage.md (and prints a summary)
 *
 * For each category folder under config.audioDir: files used by some
 * layer/set, files matched by more than one layer/set, Windows copy
 * duplicates ("name (2).ogg"), and the unused files grouped by name.
 * The `bin` folder is skipped (not a category).
 */
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import mainConfig from '../src/config.js'
import { normalizeSets } from '../src/utils/audio.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = mainConfig.config.audioDir
const AUDIO = /\.(ogg|mp3|wav|flac)$/i
const COPY = / \(\d+\)\.[^.]+$/

const used = {} // category → Map(file → ['layer/set', ...])
const listing = {}
const filesIn = async (cat) => (listing[cat] ??= (await fs.readdir(path.join(dir, cat))).filter((f) => AUDIO.test(f)))
for (const [name, layer] of Object.entries(mainConfig.layers)) {
  const files = await filesIn(layer.category)
  for (const [set, patterns] of Object.entries(normalizeSets(layer.sets))) {
    const res = patterns.map((p) => new RegExp(`^${p}$`))
    for (const f of files) {
      if (!res.some((r) => r.test(f))) continue
      const m = (used[layer.category] ??= new Map())
      if (!m.has(f)) m.set(f, [])
      m.get(f).push(`${name}/${set}`)
    }
  }
}

/** A name stem to group similar files: drop extension, copy suffix, trailing numbers. */
const stem = (f) =>
  f
    .replace(COPY, '')
    .replace(/\.(exa\.)?(ogg|mp3|wav|flac)$/i, '')
    .replace(/^\d+\. /, '')
    .replace(/([_ -]?(lt|lp|seq|quad|merged?))*([_ -]?\d+[a-z]?)+$/i, '')

const categories = (await fs.readdir(dir, { withFileTypes: true }))
  .filter((d) => d.isDirectory() && d.name !== 'bin')
  .map((d) => d.name)
  .sort()

const lines = ['# Audio coverage', '', `Library: \`${dir}\` · project: ${mainConfig.project?.name ?? '?'} · ${new Date().toISOString()}`, '']
const summary = ['| Category | Files | Used | Unused | Copies "(n)" | In 2+ layers/sets |', '| --- | --: | --: | --: | --: | --: |']
const detail = []
let totals = [0, 0, 0, 0]
for (const cat of categories) {
  const files = await filesIn(cat)
  const u = used[cat] ?? new Map()
  const copies = files.filter((f) => COPY.test(f))
  const unused = files.filter((f) => !u.has(f) && !COPY.test(f))
  const multi = [...u].filter(([, where]) => where.length > 1)
  totals = [totals[0] + files.length, totals[1] + u.size, totals[2] + unused.length, totals[3] + copies.length]
  summary.push(`| ${cat} | ${files.length} | ${u.size} | ${unused.length} | ${copies.length} | ${multi.length} |`)

  const groups = {}
  for (const f of unused) (groups[stem(f)] ??= []).push(f)
  detail.push(`## ${cat}`, '')
  if (multi.length) {
    detail.push('**In more than one layer/set:**', '')
    for (const [f, where] of multi) detail.push(`- \`${f}\`: ${where.join(', ')}`)
    detail.push('')
  }
  const sorted = Object.entries(groups).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  detail.push(`**Unused (${unused.length} files, ${sorted.length} groups):**`, '')
  for (const [g, fs_] of sorted) {
    detail.push(`- \`${g}\` (${fs_.length})${fs_.length <= 3 ? ': ' + fs_.map((f) => `\`${f}\``).join(', ') : ''}`)
  }
  detail.push('')
  if (copies.length) {
    detail.push(`**Copies (${copies.length}, never used; safe to delete if identical):** ${copies.map((f) => `\`${f}\``).join(', ')}`, '')
  }
}
summary.push(`| **all** | ${totals[0]} | ${totals[1]} | ${totals[2]} | ${totals[3]} | |`)
lines.push(...summary, '', ...detail)

const out = path.join(ROOT, 'out/coverage.md')
await fs.mkdir(path.dirname(out), { recursive: true })
await fs.writeFile(out, lines.join('\n'))
console.log(summary.join('\n'))
console.log(`\n→ ${out}`)
