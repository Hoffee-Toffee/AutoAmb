/**
 * Build a soundscape pack: everything a device needs to play one soundscape,
 * self-contained, so the engine and config that played are always the ones
 * a PC replay uses.
 *
 *   npm run pack -- [--name default] [--project projects/deadspace]
 *
 * out/packs/<name>/
 *   manifest.json     name, created, AutoAmb git commit, seed, file count/size,
 *                     fileIds (library path → fingerprint of each copied file)
 *   engine/           a snapshot of src/, with the project compiled into
 *                     src/config.js (plain data: no project files needed),
 *                     package.json and the layer caches (durations etc.)
 *   audio/<path>      only the files the layers list, at their library paths
 *
 * Then `npm run device -- push <name>` copies it to the phone.
 */
import { execSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { loadAudioFiles, normalizeSets } from '../src/utils/audio.js'
import { loadProject, defaultProjectDir } from '../src/project/load.js'
import { fingerprint } from '../src/utils/library.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const name = arg('name', 'default')
const projectDir = path.resolve(ROOT, arg('project', defaultProjectDir()))
const OUT = path.join(ROOT, 'out/packs', name)

const mainConfig = loadProject(projectDir)
const git = (cmd) => {
  try {
    return execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

console.log(`Building pack '${name}' from ${path.relative(ROOT, projectDir)}`)
await fs.rm(OUT, { recursive: true, force: true })

// Engine: src/ snapshot, with the compiled project as src/config.js. The
// device sets its own audioDir; caches go in engine/cache (the default).
await fs.cp(path.join(ROOT, 'src'), path.join(OUT, 'engine/src'), { recursive: true })
const { audioDir, cacheDir, ...packConfig } = mainConfig.config
const compiled = { ...mainConfig, config: packConfig }
delete compiled.project
await fs.writeFile(
  path.join(OUT, 'engine/src/config.js'),
  `// Compiled from ${path.relative(ROOT, projectDir).split(path.sep).join('/')} by scripts/pack.js.
export default ${JSON.stringify(compiled, null, 2)}
`,
)
await fs.writeFile(
  path.join(OUT, 'engine/package.json'),
  JSON.stringify({ name: 'autoamb-engine', private: true, type: 'module' }, null, 2) + '\n',
)

// Audio: only the files the layers use, from the layer caches (made here if
// missing, so the pack's caches always match its config).
// Files are library paths, copied to audio/<path>; a listed file that moved
// is played (and copied) from where it is now.
const quiet = console.log
const knownIds = mainConfig.config.fileIds ?? {}
let files = 0
let bytes = 0
const fileIds = {} // copied path → fingerprint
const problems = []
for (const [layerName, layer] of Object.entries(mainConfig.layers)) {
  console.log = () => {}
  const data = await loadAudioFiles(layerName, { ...layer, sets: normalizeSets(layer.sets) }, mainConfig.config)
  console.log = quiet
  for (const [from, to] of Object.entries(data.moved ?? {})) problems.push(`${layerName}: ${from} moved to ${to}`)
  for (const p of data.missing ?? []) problems.push(`${layerName}: ${p} not found (left out)`)
  for (const list of Object.values(data.validFiles)) {
    for (const file of list) {
      const rel = layer.fileList ? file : `${layer.category}/${file}`
      if (rel in fileIds) continue
      const src = path.join(mainConfig.config.audioDir, rel)
      const dst = path.join(OUT, 'audio', rel)
      await fs.mkdir(path.dirname(dst), { recursive: true })
      await fs.copyFile(src, dst)
      const { size } = await fs.stat(src)
      fileIds[rel] = knownIds[rel] ?? (await fingerprint(src, size))
      files++
      bytes += size
    }
  }
  await fs.mkdir(path.join(OUT, 'engine/cache'), { recursive: true })
  await fs.copyFile(
    path.join(mainConfig.config.cacheDir, `${layerName}_audio_cache.json`),
    path.join(OUT, 'engine/cache', `${layerName}_audio_cache.json`),
  )
}

const manifest = {
  name,
  created: new Date().toISOString(),
  autoamb: { commit: git('rev-parse --short HEAD'), dirty: Boolean(git('status --porcelain src')) },
  project: path.relative(ROOT, projectDir).split(path.sep).join('/'),
  seed: mainConfig.config.seed ?? 'autoamb',
  layers: Object.keys(mainConfig.layers).length,
  files,
  bytes,
  // path → fingerprint of every copied file (LIBRARY-SPEC.md 2.7). `files` stays
  // the count: the Studio and MLAP show it.
  fileIds: Object.fromEntries(Object.entries(fileIds).sort(([a], [b]) => (a < b ? -1 : 1))),
}
await fs.writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(
  `Pack '${name}': ${manifest.layers} layers, ${files} files, ${(bytes / 1e6).toFixed(0)} MB` +
    ` (engine ${manifest.autoamb.commit}${manifest.autoamb.dirty ? ', uncommitted changes' : ''})\n→ ${OUT}`,
)
if (problems.length) {
  console.log(`\n${problems.length} listed file(s) not at their path (fix them in the Studio):`)
  for (const p of problems) console.log(`  ${p}`)
}
