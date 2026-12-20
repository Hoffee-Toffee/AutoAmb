#!/usr/bin/env node
/**
 * Auto-loop: where each layer's looping files loop best (src/utils/autoloop.js), shown beside the trims they
 * have now; with --write, those trims are set (each file's trimStart / trimEnd in its set's fileSettings).
 *
 *   npm run autoloop -- <layer> [<layer>…] [--project projects/deadspace] [--write] [--min-loop <s>]
 *
 * Stems (stems layers: every set plays together) get one loop, found on the stems mixed, so they stay in
 * line; any other layer gets a loop per file. The loop allows for the layer's crossfade (each repeat
 * overlaps the last by it). score (0–1) is how alike the music is either side of the join; under ~0.85 the
 * file probably holds no clean repeat (a one-off piece, or already trimmed to exactly one loop): listen to
 * the join before trusting it. corr is the waveform's match at the join (near 1: no click).
 */
import { readFileSync, writeFileSync, existsSync } from 'fs'
import path from 'path'
import { REPO, resolveLibrary, defaultProjectDir } from '../src/project/load.js'
import { compileLayer } from '../src/project/compile.js'
import { formatJson } from '../src/project/format.js'
import { decode } from '../src/utils/fixes.js'
import { findLoop } from '../src/utils/autoloop.js'

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : null
}
const flag = (name) => args.includes(`--${name}`)
const layers = args.filter((a, i) => !a.startsWith('--') && !['--project', '--min-loop'].includes(args[i - 1]))
if (!layers.length) {
  console.error('usage: npm run autoloop -- <layer> [<layer>…] [--project <dir>] [--write] [--min-loop <s>]')
  process.exit(1)
}
const dir = path.resolve(REPO, opt('project') ?? defaultProjectDir())
const project = JSON.parse(readFileSync(path.join(dir, 'project.json'), 'utf8'))
const library = resolveLibrary(dir, project.library)
const minLoop = opt('min-loop') ? Number(opt('min-loop')) : null
const r3 = (x) => Math.round(x * 1000) / 1000
const r1 = (x) => Math.round(x * 10) / 10
const r4 = (x) => Math.round(x * 10000) / 10000

/** Mono of a decoded file. */
const monoOf = ({ channels }) => (channels.length === 1 ? channels[0] : channels[0].map((_, i) => channels.reduce((s, c) => s + c[i], 0) / channels.length))

for (const name of layers) {
  const file = path.join(dir, 'layers', `${name}.json`)
  if (!existsSync(file)) {
    console.error(`${name}: no such layer in ${path.relative(REPO, dir)}`)
    continue
  }
  const json = JSON.parse(readFileSync(file, 'utf8'))
  const compiled = compileLayer(json)
  const overlap = typeof compiled.crossfade === 'number' ? compiled.crossfade : 0.05
  const stems = compiled.cycleMode === 'stems'
  // Beds: the texture compared (not the grain), long loops preferred, no step in level at the join.
  const bed = json.preset === 'bed'
  const how = bed ? { smooth: 1.5, tolerance: 0.03, maxJump: 1.5, minLoop: minLoop ?? null } : { minLoop }
  const sets = Object.entries(json.sets ?? {}).map(([set, s]) => ({ set, file: s.files?.[0], s })).filter((x) => x.file)
  console.log(`\n${name} (${stems ? 'stems: one loop for all' : bed ? 'bed: a loop per file, by texture' : 'a loop per file'}, crossfade ${overlap} s${typeof compiled.crossfade === 'number' ? '' : ': auto, taken as 0.05'})`)
  const decoded = []
  for (const x of sets) decoded.push({ ...x, ...(await decode(path.join(library, x.file))) })
  const found = new Map() // set → loop
  if (stems) {
    // The stems mixed (each to mono), as long as the shortest.
    const rate = decoded[0].rate
    if (decoded.some((d) => d.rate !== rate)) {
      console.log('  stems at different sample rates: skipped')
      continue
    }
    const n = Math.min(...decoded.map((d) => d.channels[0].length))
    const mix = new Float32Array(n)
    for (const d of decoded) {
      const m = monoOf(d)
      for (let i = 0; i < n; i++) mix[i] += m[i]
    }
    const fs0 = decoded[0].s.fileSettings?.[decoded[0].file] ?? {}
    const loop = findLoop([mix], rate, { overlap, ...how, current: { start: fs0.trimStart ?? 0, end: n / rate - (fs0.trimEnd ?? 0) } })
    for (const d of decoded) found.set(d.set, loop)
  } else {
    for (const d of decoded) {
      const now = d.s.fileSettings?.[d.file] ?? {}
      const end = d.channels[0].length / d.rate - (now.trimEnd ?? 0)
      found.set(d.set, findLoop(d.channels, d.rate, { overlap, ...how, current: { start: now.trimStart ?? 0, end } }))
    }
  }
  for (const d of decoded) {
    const loop = found.get(d.set)
    const dur = d.channels[0].length / d.rate
    const now = d.s.fileSettings?.[d.file] ?? {}
    const nowLen = dur - (now.trimStart ?? 0) - (now.trimEnd ?? 0)
    if (!loop) {
      console.log(`  ${d.set}: ${path.basename(d.file)} (${r3(dur)} s): too short to find a loop`)
      continue
    }
    const trimStart = r4(loop.start)
    const trimEnd = r4(Math.max(0, dur - loop.end))
    const weak = loop.score < 0.85 ? '  ← weak: listen' : ''
    const cur = loop.current
    const curText = cur ? ` score ${r3(cur.score)}, join ${r3(cur.corr)}, step ${r1(cur.jump)} dB` : ''
    console.log(
      `  ${d.set}: ${path.basename(d.file)} (${r3(dur)} s)\n` +
        `    now   trimStart ${now.trimStart ?? 0}, trimEnd ${now.trimEnd ?? 0} (plays ${r3(nowLen)} s)${stems ? '' : curText}\n` +
        `    found trimStart ${trimStart}, trimEnd ${trimEnd} (loop ${r3(loop.period)} s + ${overlap} s crossfade) score ${r3(loop.score)}, join ${r3(loop.corr)}, step ${r1(loop.jump)} dB${weak}`,
    )
    if (flag('write')) {
      const s = json.sets[d.set]
      s.fileSettings ??= {}
      s.fileSettings[d.file] = { ...(s.fileSettings[d.file] ?? {}), trimStart, trimEnd }
    }
  }
  if (flag('write')) {
    writeFileSync(file, formatJson(json))
    console.log(`  written: ${path.relative(REPO, file)}`)
  }
}
if (!flag('write')) console.log('\nNothing written (--write sets these trims).')
