/**
 * Find audio files that are the same sound under different names (re-encoded,
 * renamed or copied), across the whole library except `bin`.
 *
 *   npm run duplicates            writes <project>/cache/duplicates.json and out/duplicates.md
 *
 * Files are library paths ('nec/roar 01.ogg'). Exact copies (the same
 * fingerprint in the library index) are grouped without decoding. The rest
 * are compared by their decoded audio, since most copies are re-encoded:
 *   1. envelope of every distinct file: its loudness per 50 ms frame, cached in
 *      <project>/cache/fingerprints-library.json by fingerprint (so a moved or
 *      renamed file isn't decoded again; the older per-folder stores,
 *      fingerprints-<folder>.json, are reused while a file is unchanged);
 *   2. candidates: files of about the same length whose envelopes match;
 *   3. confirm: the waveforms' correlation (best alignment within ±0.3 s) is
 *      at least 0.95. Correlation ignores level, so `db` reports how much
 *      quieter the second file is (a "_lt" copy may be the same sound, softer).
 *      A pair already joined through others isn't checked, so a group's
 *      `pairs` link it rather than list every pair; results are kept in
 *      <project>/cache/duplicate-pairs.json, so a rescan checks only new pairs.
 *
 * Groups are written with the layers/sets that list each file, so a layer can
 * drop its extra copies (npm run exclude-duplicates). Nothing is deleted.
 */
import { spawn } from 'child_process'
import { promises as fs, existsSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg'
import { loadProject, defaultProjectDir } from '../src/project/load.js'
import { libraryIndex, isHidden, folderOf, nameOf } from '../src/utils/library.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const projectDir = defaultProjectDir()
const cfg = loadProject(projectDir)
const audioDir = cfg.config.audioDir
const cacheDir = cfg.config.cacheDir
const fileIds = cfg.config.fileIds ?? {}
const SR = 4000
const FRAME = 200 // 50 ms
const MIN_CORR = 0.95
const STORE_VERSION = 2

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

// ── 0. the library: paths and fingerprints ───────────────────────────────
const index = await libraryIndex(audioDir, cacheDir)
const paths = [...index.files.keys()].filter((p) => !isHidden(p))
const pathsOf = new Map() // id → [paths] (outside bin)
for (const p of paths) {
  const { id } = index.files.get(p)
  ;(pathsOf.get(id) ?? pathsOf.set(id, []).get(id)).push(p)
}
console.log(`${paths.length} files (bin left out), ${pathsOf.size} distinct by fingerprint`)

// ── 1. envelopes, by fingerprint ─────────────────────────────────────────
const storeFile = path.join(cacheDir, 'fingerprints-library.json')
let store = {}
try {
  const parsed = JSON.parse(await fs.readFile(storeFile, 'utf8'))
  if (parsed.version === STORE_VERSION) store = parsed.prints
} catch {}
const legacy = new Map() // folder → { name: { size, mtimeMs, dur, env } }
const legacyOf = async (folder) => {
  if (!legacy.has(folder)) {
    const f = path.join(cacheDir, `fingerprints-${folder.replace(/[\\/]/g, '_')}.json`)
    legacy.set(folder, existsSync(f) ? JSON.parse(await fs.readFile(f, 'utf8')) : {})
  }
  return legacy.get(folder)
}
const saveStore = async () => {
  await fs.mkdir(cacheDir, { recursive: true })
  await fs.writeFile(storeFile, JSON.stringify({ version: STORE_VERSION, prints: store }))
}

const todo = []
let reused = 0
for (const [id, ps] of pathsOf) {
  if (store[id]) continue
  let found = null
  for (const p of ps) {
    const old = (await legacyOf(folderOf(p)))[nameOf(p)]
    const now = index.files.get(p)
    if (old && old.size === now.size && old.mtimeMs === now.mtimeMs) found = old
    if (found) break
  }
  if (found) {
    store[id] = { dur: found.dur, env: found.env }
    reused++
  } else todo.push(id)
}
legacy.clear()
if (reused) console.log(`${reused} envelopes reused from the per-folder stores`)
if (todo.length) console.log(`${todo.length} files to decode...`)
let done = 0
await pool(todo, 8, async (id) => {
  const pcm = await decode(path.join(audioDir, pathsOf.get(id)[0]))
  const env = []
  for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
    let s = 0
    for (let j = i; j < i + FRAME; j++) s += pcm[j] * pcm[j]
    env.push(Math.round(10 * Math.log10(s / FRAME + 1e-10) * 10) / 10)
  }
  store[id] = { dur: pcm.length / SR, env }
  if (++done % 1000 === 0) {
    console.log(`  ${done} / ${todo.length}`)
    await saveStore()
  }
})
// Keep only what the library still has (bin left out).
store = Object.fromEntries([...pathsOf.keys()].filter((id) => store[id]).map((id) => [id, store[id]]))
if (todo.length || reused || !existsSync(storeFile)) await saveStore()

// ── 2. candidates (one file per fingerprint) ─────────────────────────────
const envs = new Map([...pathsOf.keys()].map((id) => [id, Float32Array.from(store[id].env)]))
/** Mean dB difference of two envelopes at their best offset (±4 frames); Infinity if ≥ `limit`. */
function envDistance(a, b, limit) {
  let best = Infinity
  // Frames compared ≤ a.length, so a running sum past limit × a.length can't get under the limit.
  const stop = limit * a.length
  for (let off = -4; off <= 4; off++) {
    let s = 0
    let n = 0
    for (let i = 0; i < a.length && s < stop; i++) {
      const j = i + off
      if (j < 0 || j >= b.length || (a[i] < -70 && b[j] < -70)) continue
      s += Math.abs(a[i] - b[j])
      n++
    }
    if (n > 3 && s < stop) best = Math.min(best, s / n)
  }
  return best
}
const ids = [...pathsOf.keys()].filter((id) => store[id].env.length >= 4).sort((a, b) => store[a].dur - store[b].dur)
const candidates = []
for (let i = 0; i < ids.length; i++) {
  const A = store[ids[i]]
  for (let k = i + 1; k < ids.length; k++) {
    const B = store[ids[k]]
    if (B.dur - A.dur > Math.max(0.15, A.dur * 0.02)) break
    if (envDistance(envs.get(ids[i]), envs.get(ids[k]), 1.5) < 1.5) candidates.push([ids[i], ids[k]])
  }
}
console.log(`${candidates.length} candidate pairs; confirming by waveform...`)

// ── 3. confirm ───────────────────────────────────────────────────────────
const pcmCache = new Map()
const pcmOf = (id) => {
  if (!pcmCache.has(id)) {
    // Candidates come in length order, so the oldest decodes are rarely needed again.
    if (pcmCache.size >= 400) pcmCache.delete(pcmCache.keys().next().value)
    pcmCache.set(id, decode(path.join(audioDir, pathsOf.get(id)[0]), 40))
  }
  return pcmCache.get(id)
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
// Pairs already in one group are skipped: To Sort has groups of 100+ copies of
// one sound, and checking every pair of them would take hours. So `pairs`
// links each group (it isn't every pair). Results are kept by fingerprint pair
// in <cache>/duplicate-pairs.json, so a rescan only checks new pairs.
const pairsFile = path.join(cacheDir, 'duplicate-pairs.json')
let checked = {}
try {
  const parsed = JSON.parse(await fs.readFile(pairsFile, 'utf8'))
  if (parsed.version === 1 && parsed.minCorr === MIN_CORR) checked = parsed.pairs
} catch {}
// Only pairs of files the library still has are kept.
const savePairs = () => {
  const keep = Object.fromEntries(Object.entries(checked).filter(([k]) => k.split('|').every((id) => pathsOf.has(id))))
  return fs.writeFile(pairsFile, JSON.stringify({ version: 1, minCorr: MIN_CORR, pairs: keep }))
}
const idParent = {}
const idFind = (x) => ((idParent[x] ??= x) === x ? x : (idParent[x] = idFind(idParent[x])))
const pairs = []
let fresh = 0
await pool(candidates, 6, async ([a, b]) => {
  if (idFind(a) === idFind(b)) return
  const key = `${a}|${b}`
  if (!checked[key]) {
    const { c, db } = correlate(await pcmOf(a), await pcmOf(b))
    checked[key] = [+c.toFixed(3), +db.toFixed(1)]
    if (++fresh % 2000 === 0) {
      console.log(`  ${fresh} pairs checked, ${pairs.length} links so far`)
      await savePairs()
    }
  }
  const [corr, db] = checked[key]
  if (corr < MIN_CORR) return
  if (idFind(a) === idFind(b)) return // joined while this pair was decoding
  idParent[idFind(a)] = idFind(b)
  pairs.push({ a: pathsOf.get(a)[0], b: pathsOf.get(b)[0], corr, db })
})
pcmCache.clear()
if (fresh) await savePairs()
console.log(`${fresh} pairs newly checked, ${pairs.length} links between distinct files`)
// Exact copies: the same fingerprint at several paths.
for (const ps of pathsOf.values()) for (const p of ps.slice(1)) pairs.push({ a: ps[0], b: p, corr: 1, db: 0, exact: true })

// ── groups, with who uses each file ──────────────────────────────────────
const parent = {}
const find = (x) => ((parent[x] ??= x) === x ? x : (parent[x] = find(parent[x])))
for (const p of pairs) parent[find(p.a)] = find(p.b)
const byRoot = {}
for (const p of pairs) for (const f of [p.a, p.b]) (byRoot[find(f)] ??= new Set()).add(f)
const pairsOf = {}
for (const p of pairs) (pairsOf[find(p.a)] ??= []).push(p)

const usedBy = {}
for (const [name, layer] of Object.entries(cfg.layers)) {
  for (const [set, list] of Object.entries(layer.sets ?? {})) {
    for (const listed of [list].flat()) {
      // A listed file that moved counts where it is now.
      const p = index.files.has(listed) ? listed : (fileIds[listed] && index.byId(fileIds[listed])[0]) || listed
      const where = (usedBy[p] ??= [])
      if (!where.includes(`${name}/${set}`)) where.push(`${name}/${set}`)
    }
  }
}
const COPY = / \(\d+\)(\.[^.]+)$/
const groups = Object.entries(byRoot)
  .map(([root, s]) => [root, [...s].sort()])
  .sort((a, b) => a[1][0].localeCompare(b[1][0]))
  .map(([root, files]) => ({
    files: files.map((f) => ({ file: f, id: index.files.get(f).id, duration: +(store[index.files.get(f).id]?.dur ?? 0).toFixed(2), usedBy: usedBy[f] ?? [] })),
    pairs: pairsOf[root].sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b)),
    // Only Windows "(2)" copies of one name.
    copiesOnly: new Set(files.map((f) => f.replace(COPY, '$1'))).size === 1,
  }))

await fs.writeFile(path.join(cacheDir, 'duplicates.json'), JSON.stringify({ version: 2, minCorr: MIN_CORR, groups }, null, 1))

const md = [
  `# Duplicate audio (${path.basename(projectDir)})`,
  '',
  `Same sound under different names: waveform correlation ≥ ${MIN_CORR}, or the same bytes ("exact"). dB: level of the second file relative to the first. Paths are relative to the library; \`bin\` is left out.`,
  `${groups.length} groups, ${groups.reduce((n, g) => n + g.files.length - 1, 0)} redundant files; ${groups.filter((g) => g.copiesOnly).length} groups are only "(2)" copies (not listed).`,
  '',
]
for (const g of groups.filter((g) => !g.copiesOnly)) {
  const used = g.files.filter((f) => f.usedBy.length)
  md.push(`- ${g.files.map((f) => `\`${f.file}\`${f.usedBy.length ? ` (${f.usedBy.join(', ')})` : ''}`).join(' = ')}` +
    `  [${g.pairs.map((p) => (p.exact ? 'exact' : `${p.corr}${Math.abs(p.db) >= 1 ? `, ${p.db} dB` : ''}`)).join('; ')}]` +
    (used.length > 1 ? ' **used more than once**' : ''))
}
await fs.mkdir(path.join(ROOT, 'out'), { recursive: true })
await fs.writeFile(path.join(ROOT, 'out/duplicates.md'), md.join('\n') + '\n')
console.log(`${groups.length} groups → ${path.relative(ROOT, path.join(cacheDir, 'duplicates.json'))}, out/duplicates.md`)
console.log(`used more than once: ${groups.filter((g) => g.files.filter((f) => f.usedBy.length).length > 1).length} groups`)
