/**
 * Find audio files that are the same sound under different names (re-encoded,
 * renamed or copied), across every folder the project's library has.
 *
 *   npm run duplicates            writes <project>/cache/duplicates.json and out/duplicates.md
 *
 * Byte-identical checks miss most copies (the library's copies are re-encoded),
 * so this compares the decoded audio:
 *   1. fingerprint every file: its loudness envelope (50 ms frames), cached in
 *      <project>/cache/fingerprints-<folder>.json by size + mtime;
 *   2. candidates: files of about the same length whose envelopes match;
 *   3. confirm: the waveforms' correlation (best alignment within ±0.3 s) is
 *      at least 0.95. Correlation ignores level, so `db` reports how much
 *      quieter the second file is (a "_lt" copy may be the same sound, softer).
 *
 * Groups are written with the layers/sets that use each file, so a layer can
 * leave its copies out. Nothing is deleted.
 */
import { spawn } from 'child_process'
import { promises as fs, existsSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg'
import { loadProject, defaultProjectDir } from '../src/project/load.js'
import { normalizeSets } from '../src/utils/audio.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const projectDir = defaultProjectDir()
const cfg = loadProject(projectDir)
const audioDir = cfg.config.audioDir
const cacheDir = cfg.config.cacheDir
const AUDIO = /\.(ogg|mp3|wav|flac)$/i
const SR = 4000
const FRAME = 200 // 50 ms
const MIN_CORR = 0.95

const decode = (file, seconds) =>
  new Promise((resolve) => {
    const args = ['-v', 'quiet', '-i', file, '-ac', '1', '-ar', String(SR)]
    if (seconds) args.push('-t', String(seconds))
    const p = spawn(ffmpegInstaller.path, [...args, '-f', 'f32le', '-'])
    const bufs = []
    p.stdout.on('data', (b) => bufs.push(b))
    p.on('close', () => {
      const b = Buffer.concat(bufs)
      resolve(new Float32Array(b.buffer, b.byteOffset, b.length >> 2).slice())
    })
  })

async function pool(items, n, fn) {
  let i = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) await fn(items[i++])
  }))
}

// ── 1. fingerprints ──────────────────────────────────────────────────────
const folders = (await fs.readdir(audioDir, { withFileTypes: true }))
  .filter((d) => d.isDirectory() && d.name !== 'bin')
  .map((d) => d.name)
const prints = {} // 'folder/file' → { dur, env }
for (const folder of folders) {
  const store = path.join(cacheDir, `fingerprints-${folder}.json`)
  const known = existsSync(store) ? JSON.parse(await fs.readFile(store, 'utf8')) : {}
  const files = (await fs.readdir(path.join(audioDir, folder))).filter((f) => AUDIO.test(f)).sort()
  const next = {}
  let fresh = 0
  await pool(files, 8, async (f) => {
    const full = path.join(audioDir, folder, f)
    const st = await fs.stat(full)
    const k = known[f]
    if (k && k.size === st.size && k.mtimeMs === st.mtimeMs) return void (next[f] = k)
    const pcm = await decode(full)
    const env = []
    for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
      let s = 0
      for (let j = i; j < i + FRAME; j++) s += pcm[j] * pcm[j]
      env.push(Math.round(10 * Math.log10(s / FRAME + 1e-10) * 10) / 10)
    }
    next[f] = { size: st.size, mtimeMs: st.mtimeMs, dur: pcm.length / SR, env }
    fresh++
  })
  await fs.mkdir(cacheDir, { recursive: true })
  await fs.writeFile(store, JSON.stringify(next))
  for (const [f, v] of Object.entries(next)) prints[`${folder}/${f}`] = v
  console.log(`${folder}: ${files.length} files (${fresh} newly fingerprinted)`)
}

// ── 2. candidates ────────────────────────────────────────────────────────
function envDistance(a, b) {
  let best = Infinity
  for (let off = -4; off <= 4; off++) {
    let s = 0
    let n = 0
    for (let i = 0; i < a.length; i++) {
      const j = i + off
      if (j < 0 || j >= b.length || (a[i] < -70 && b[j] < -70)) continue
      s += Math.abs(a[i] - b[j])
      n++
    }
    if (n > 3) best = Math.min(best, s / n)
  }
  return best
}
const names = Object.keys(prints).filter((f) => prints[f].env.length >= 4).sort((a, b) => prints[a].dur - prints[b].dur)
const candidates = []
for (let i = 0; i < names.length; i++) {
  for (let k = i + 1; k < names.length; k++) {
    const A = prints[names[i]]
    const B = prints[names[k]]
    if (B.dur - A.dur > Math.max(0.15, A.dur * 0.02)) break
    if (envDistance(A.env, B.env) < 1.5) candidates.push([names[i], names[k]])
  }
}
console.log(`${candidates.length} candidate pairs; confirming by waveform...`)

// ── 3. confirm ───────────────────────────────────────────────────────────
const pcmCache = new Map()
const pcmOf = (f) => {
  if (!pcmCache.has(f)) pcmCache.set(f, decode(path.join(audioDir, f), 40))
  return pcmCache.get(f)
}
function correlate(a, b) {
  const W = Math.min(a.length, b.length, SR * 30)
  const score = (lag) => {
    let s = 0
    let ea = 0
    let eb = 0
    for (let i = 0; i < W; i += 2) {
      const j = i + lag
      if (j < 0 || j >= b.length) continue
      s += a[i] * b[j]
      ea += a[i] * a[i]
      eb += b[j] * b[j]
    }
    return ea && eb ? { c: s / Math.sqrt(ea * eb), db: 10 * Math.log10(eb / ea) } : { c: 0, db: 0 }
  }
  let best = { c: -2 }
  let bestLag = 0
  for (let lag = -1200; lag <= 1200; lag += 8) {
    const r = score(lag)
    if (r.c > best.c) (best = r), (bestLag = lag)
  }
  for (let lag = bestLag - 8; lag <= bestLag + 8; lag++) {
    const r = score(lag)
    if (r.c > best.c) best = r
  }
  return best
}
const pairs = []
await pool(candidates, 6, async ([a, b]) => {
  const { c, db } = correlate(await pcmOf(a), await pcmOf(b))
  if (c >= MIN_CORR) pairs.push({ a, b, corr: +c.toFixed(3), db: +db.toFixed(1) })
})

// ── groups, with who uses each file ──────────────────────────────────────
const parent = {}
const find = (x) => ((parent[x] ??= x) === x ? x : (parent[x] = find(parent[x])))
for (const p of pairs) parent[find(p.a)] = find(p.b)
const byRoot = {}
for (const p of pairs) for (const f of [p.a, p.b]) (byRoot[find(f)] ??= new Set()).add(f)

const usedBy = {}
for (const [name, layer] of Object.entries(cfg.layers)) {
  for (const [set, patterns] of Object.entries(normalizeSets(layer.sets))) {
    const res = patterns.map((p) => new RegExp(`^${p}$`))
    for (const f of names) {
      const [folder, file] = [f.slice(0, f.indexOf('/')), f.slice(f.indexOf('/') + 1)]
      if (folder === layer.category && res.some((r) => r.test(file))) (usedBy[f] ??= []).push(`${name}/${set}`)
    }
  }
}
const COPY = / \(\d+\)(\.[^.]+)$/
const groups = Object.values(byRoot)
  .map((s) => [...s].sort())
  .sort((a, b) => a[0].localeCompare(b[0]))
  .map((files) => ({
    files: files.map((f) => ({ file: f, duration: +prints[f].dur.toFixed(2), usedBy: usedBy[f] ?? [] })),
    pairs: pairs.filter((p) => files.includes(p.a)).sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b)),
    // Only Windows "(2)" copies of one name.
    copiesOnly: new Set(files.map((f) => f.replace(COPY, '$1'))).size === 1,
  }))

await fs.writeFile(path.join(cacheDir, 'duplicates.json'), JSON.stringify({ version: 1, minCorr: MIN_CORR, groups }, null, 1))

const md = [
  `# Duplicate audio (${path.basename(projectDir)})`,
  '',
  `Same sound under different names: waveform correlation ≥ ${MIN_CORR}. dB: level of the second file relative to the first.`,
  `${groups.length} groups, ${groups.reduce((n, g) => n + g.files.length - 1, 0)} redundant files; ${groups.filter((g) => g.copiesOnly).length} groups are only "(2)" copies (not listed).`,
  '',
]
for (const g of groups.filter((g) => !g.copiesOnly)) {
  const used = g.files.filter((f) => f.usedBy.length)
  md.push(`- ${g.files.map((f) => `\`${f.file}\`${f.usedBy.length ? ` (${f.usedBy.join(', ')})` : ''}`).join(' = ')}` +
    `  [${g.pairs.map((p) => `${p.corr}${Math.abs(p.db) >= 1 ? `, ${p.db} dB` : ''}`).join('; ')}]` +
    (used.length > 1 ? ' **used more than once**' : ''))
}
await fs.mkdir(path.join(ROOT, 'out'), { recursive: true })
await fs.writeFile(path.join(ROOT, 'out/duplicates.md'), md.join('\n') + '\n')
console.log(`${groups.length} groups → ${path.relative(ROOT, path.join(cacheDir, 'duplicates.json'))}, out/duplicates.md`)
console.log(`used more than once: ${groups.filter((g) => g.files.filter((f) => f.usedBy.length).length > 1).length} groups`)
