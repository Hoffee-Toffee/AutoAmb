#!/usr/bin/env node
/**
 * Music groups: which tracks in the library belong together, from their names and lengths.
 *
 *   npm run music-groups -- [--project projects/deadspace] [--folder mus] [--all] [--json]
 *
 * Tracks next to each other on an album (by track number) whose titles start the same way (at least two
 * words, e.g. "Leviathan Remnant …", "Sequence 13 …", "Hunter Part 2 …") are a group. Within a group:
 * - stems: tracks the same length (within 0.5%), made to play together (Ambient Core 1 and 2, Layer 1 to 4);
 * - stages: the rest, in track order (Part 1, 2, 3; Reveal, Fight, End), each its own length.
 * A group can be both: stages, one of which is a set of stems. Each track shows the layers using it, so a
 * group split over layers, or played the wrong way (stems as a bed, stages as stems), stands out.
 * Lengths are measured once and kept in the project's cache folder. By default only groups with more than
 * one track are shown (--all: every track).
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'fs'
import path from 'path'
import { REPO, resolveLibrary, defaultProjectDir } from '../src/project/load.js'
import { getAudioDuration } from '../src/utils/audio.js'
import { AUDIO, groupTracks, parseName, splitGroup } from '../src/utils/musicGroups.js'

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : null
}
const dir = path.resolve(REPO, opt('project') ?? defaultProjectDir())
const project = JSON.parse(readFileSync(path.join(dir, 'project.json'), 'utf8'))
const library = resolveLibrary(dir, project.library)
const folder = opt('folder') ?? 'mus'

// ── the library and the layers that use it ──
const root = path.join(library, folder)
if (!existsSync(root)) {
  console.error(`no folder ${root}`)
  process.exit(1)
}
const files = readdirSync(root, { recursive: true }).map(String).filter((f) => AUDIO.test(f)).map((f) => `${folder}/${f.split(path.sep).join('/')}`)
const cacheFile = path.join(dir, 'cache', 'music-durations.json')
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {}
let measured = 0
const queue = files.filter((f) => cache[f] === undefined)
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let f; (f = queue.shift()); ) {
      try {
        cache[f] = Math.round((await getAudioDuration(path.join(library, f))) * 1000) / 1000
      } catch {
        cache[f] = null
      }
      if (++measured % 100 === 0) process.stderr.write(`measured ${measured}…\n`)
    }
  }),
)
if (measured) {
  mkdirSync(path.dirname(cacheFile), { recursive: true })
  writeFileSync(cacheFile, JSON.stringify(cache, null, 1))
}
const usedBy = {}
for (const f of readdirSync(path.join(dir, 'layers')).filter((f) => f.endsWith('.json'))) {
  const json = JSON.parse(readFileSync(path.join(dir, 'layers', f), 'utf8'))
  const name = f.replace(/\.json$/, '')
  for (const s of Object.values(json.sets ?? {})) for (const file of s.files ?? []) (usedBy[file] ??= []).push(json.status === 'unpublished' ? `${name} (unpublished)` : name)
}

const tracks = files.filter((f) => cache[f]).map((f) => ({ ...parseName(f), duration: cache[f] }))
const groups = groupTracks(tracks).filter((g) => args.includes('--all') || g.tracks.length > 1)
const fmt = (s) => ((r) => `${Math.floor(r / 60)}:${String(r % 60).padStart(2, "0")}`)(Math.round(s))
const out = groups.map((g) => {
  const parts = splitGroup(g.tracks)
  const stems = parts.filter((p) => p.kind === 'stems').length
  const kind = parts.length === 1 && stems ? 'stems' : stems ? 'stages, with stems' : parts.length > 1 ? 'stages' : 'track'
  return { ...g, kind, parts }
})
if (args.includes('--json')) {
  console.log(JSON.stringify(out.map((g) => ({ name: g.name, album: g.album, kind: g.kind, parts: g.parts.map((p) => ({ kind: p.kind, tracks: p.tracks.map((t) => ({ file: t.file, duration: t.duration, layers: usedBy[t.file] ?? [] })) })) })), null, 2))
} else {
  for (const g of out) {
    console.log(`\n${g.name} (${g.album}): ${g.kind}`)
    g.parts.forEach((p, i) => {
      const head = g.parts.length > 1 ? `  ${i + 1}. ` : '  '
      p.tracks.forEach((t, j) => {
        const layers = usedBy[t.file]?.join(', ') ?? 'no layer'
        console.log(`${j ? ' '.repeat(head.length) : head}${t.num} ${t.title} [${fmt(t.duration)}${p.kind === 'stems' ? ', stem' : ''}]: ${layers}`)
      })
    })
  }
  const loose = tracks.length - out.reduce((n, g) => n + g.tracks.length, 0)
  console.log(`\n${out.length} groups; ${loose} tracks on their own (--all shows them). Stems: the same length (within 0.5%). A group can be wrong: listen to check.`)
}
