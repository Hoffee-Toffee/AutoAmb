/**
 * Which library files the project's layers use, and which they don't.
 *
 *   npm run coverage            writes out/coverage.md (and prints a summary)
 *   npm run coverage -- --bin   also count the `bin` folder
 *
 * Uses come from the sets' file lists (library paths). The whole library is
 * walked (via the library index, so only new or changed files are read); for
 * each folder: files used by some layer/set, files in more than one
 * layer/set, Windows copy duplicates ("name (2).ogg"), and the unused files
 * grouped by name. Listed files that moved (found again by fingerprint) or
 * are missing are reported too. `bin` is left out unless --bin.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import mainConfig from '../src/config.js'
import { libraryIndex, folderOf, nameOf, isHidden } from '../src/utils/library.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const { audioDir: dir, cacheDir, fileIds = {} } = mainConfig.config
const withBin = process.argv.includes('--bin')
const COPY = / \(\d+\)\.[^.]+$/
const MAX_GROUPS = 200 // unused groups listed per folder (To Sort alone has thousands)

const index = await libraryIndex(dir, cacheDir)

const used = new Map() // path → ['layer/set', ...]
const moved = new Map() // listed path → path now
const missing = new Map() // listed path → ['layer/set', ...]
for (const [name, layer] of Object.entries(mainConfig.layers)) {
  for (const [set, list] of Object.entries(layer.sets ?? {})) {
    for (const listed of [list].flat()) {
      let p = listed
      if (!index.files.has(p)) {
        p = fileIds[listed] ? index.byId(fileIds[listed])[0] : undefined
        if (!p) {
          ;(missing.get(listed) ?? missing.set(listed, []).get(listed)).push(`${name}/${set}`)
          continue
        }
        moved.set(listed, p)
      }
      const where = used.get(p) ?? used.set(p, []).get(p)
      if (!where.includes(`${name}/${set}`)) where.push(`${name}/${set}`)
    }
  }
}

/** A name stem to group similar files: drop extension, copy suffix, trailing numbers. */
const stem = (f) =>
  f
    .replace(COPY, '')
    .replace(/\.(exa\.)?(ogg|mp3|wav|flac|m4a|opus)$/i, '')
    .replace(/^\d+\. /, '')
    .replace(/([_ -]?(lt|lp|seq|quad|merged?))*([_ -]?\d+[a-z]?)+$/i, '')

const byFolder = new Map() // folder → [path]
for (const p of index.files.keys()) {
  if (!withBin && isHidden(p)) continue
  const f = folderOf(p)
  ;(byFolder.get(f) ?? byFolder.set(f, []).get(f)).push(p)
}
const folders = [...byFolder.keys()].sort()

const lines = [
  '# Audio coverage',
  '',
  `Library: \`${dir}\` · project: ${mainConfig.project?.name ?? '?'} · ${new Date().toISOString()}` +
    (withBin ? '' : ' · `bin` left out (--bin to count it)'),
  '',
]
const summary = ['| Folder | Files | Used | Unused | Copies "(n)" | In 2+ layers/sets |', '| --- | --: | --: | --: | --: | --: |']
const detail = []
let totals = [0, 0, 0, 0]
for (const folder of folders) {
  const paths = byFolder.get(folder)
  const label = folder || '(library root)'
  const usedHere = paths.filter((p) => used.has(p))
  const copies = paths.filter((p) => COPY.test(p))
  const unused = paths.filter((p) => !used.has(p) && !COPY.test(p))
  const multi = usedHere.filter((p) => used.get(p).length > 1)
  totals = [totals[0] + paths.length, totals[1] + usedHere.length, totals[2] + unused.length, totals[3] + copies.length]
  summary.push(`| ${label} | ${paths.length} | ${usedHere.length} | ${unused.length} | ${copies.length} | ${multi.length} |`)

  const groups = {}
  for (const p of unused) (groups[stem(nameOf(p))] ??= []).push(nameOf(p))
  detail.push(`## ${label}`, '')
  if (multi.length) {
    detail.push('**In more than one layer/set:**', '')
    for (const p of multi) detail.push(`- \`${nameOf(p)}\`: ${used.get(p).join(', ')}`)
    detail.push('')
  }
  const sorted = Object.entries(groups).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  detail.push(`**Unused (${unused.length} files, ${sorted.length} groups):**`, '')
  for (const [g, fs_] of sorted.slice(0, MAX_GROUPS)) {
    detail.push(`- \`${g}\` (${fs_.length})${fs_.length <= 3 ? ': ' + fs_.map((f) => `\`${f}\``).join(', ') : ''}`)
  }
  if (sorted.length > MAX_GROUPS) detail.push(`- … and ${sorted.length - MAX_GROUPS} more groups`)
  detail.push('')
  if (copies.length) {
    detail.push(`**Copies (${copies.length}, never used; safe to delete if identical):** ${copies.map((p) => `\`${nameOf(p)}\``).join(', ')}`, '')
  }
}
summary.push(`| **all** | ${totals[0]} | ${totals[1]} | ${totals[2]} | ${totals[3]} | |`)
lines.push(...summary, '')
if (moved.size || missing.size) {
  lines.push('## Listed files not at their path', '')
  for (const [from, to] of moved) lines.push(`- moved: \`${from}\` → \`${to}\` (${used.get(to).join(', ')})`)
  for (const [p, where] of missing) lines.push(`- missing: \`${p}\` (${where.join(', ')})`)
  lines.push('')
}
lines.push(...detail)

const out = path.join(ROOT, 'out/coverage.md')
await fs.mkdir(path.dirname(out), { recursive: true })
await fs.writeFile(out, lines.join('\n'))
console.log(summary.join('\n'))
if (moved.size || missing.size) console.log(`\nListed files: ${moved.size} moved, ${missing.size} missing (see the report)`)
console.log(`\n→ ${out}`)
