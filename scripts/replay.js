/**
 * Re-render a moment of a soundscape on the PC: e.g. something you marked
 * while listening on the phone. It uses the pack's own engine snapshot and
 * config, so it is the same audio the phone played.
 *
 *   npm run replay -- --at "2026-12-01 20:42:10" [--pack default] [--before 30] [--minutes 2]
 *
 *   --at       the moment, in NZ time: 20:42:10 (today) or "2026-12-01 20:42:10";
 *              an ISO time with Z, or seconds since 1970, also work
 *   --pack     which pack (out/packs/<name>; default "default")
 *   --before   seconds to include before the moment (default 30)
 *   --minutes  length (default 2)
 *   --start    instead of --at / --before: the exact start (seconds since 1970)
 *   --seconds  instead of --minutes
 *   --out      the file to write (default out/replays/<pack>_<time>.flac)
 *
 * Writes out/replays/<pack>_<time>.flac (16-bit, like the phone's stream).
 */
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { formatNz, parseTime } from './nz-time.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const pack = arg('pack', 'default')
const atRaw = arg('at')
const exactStart = arg('start') === undefined ? null : Number(arg('start'))
if (!atRaw && exactStart === null) throw new Error('Pass --at <NZ time>, e.g. --at 20:42:10 or --at "2026-12-01 20:42:10"')
const at = exactStart ?? parseTime(atRaw)

const PACK = path.join(ROOT, 'out/packs', pack)
const engine = (p) => import(pathToFileURL(path.join(PACK, 'engine/src', p)).href)
const { default: mainConfig } = await engine('config.js')
const { loadAudioFiles, normalizeSets } = await engine('utils/audio.js')
const { createSoundscape } = await engine('engine/soundscape.js')
const { runStream } = await engine('stream/streamer.js')

const chunk = mainConfig.config.chunkDuration
// Start on the chunk grid, as the phone's stream does.
const startTime = exactStart ?? Math.floor((at - Number(arg('before', 30))) / chunk) * chunk
const seconds = arg('seconds') !== undefined ? Number(arg('seconds')) : Number(arg('minutes', 2)) * 60
const config = {
  ...mainConfig.config,
  audioDir: path.join(PACK, 'audio'),
  startTime,
  outDir: path.join(ROOT, 'out/replays/_chunks'),
}
const cfg = { ...mainConfig, config }
const files = {}
const quiet = console.log
console.log = () => {}
for (const [name, layer] of Object.entries(cfg.layers)) {
  files[name] = await loadAudioFiles(name, { ...layer, sets: normalizeSets(layer.sets) }, config)
}
console.log = quiet

const stamp = formatNz(at).replace(/[: ]/g, '-')
const out = arg('out') ? path.resolve(arg('out')) : path.join(ROOT, 'out/replays', `${pack}_${stamp}.flac`)
await fs.mkdir(path.dirname(out), { recursive: true })
console.log(
  `Replaying '${pack}' from ${formatNz(startTime)} (${(at - startTime).toFixed(0)} s before ${formatNz(at)}) for ${seconds / 60} min`,
)
await runStream({ soundscape: createSoundscape(cfg, files), mainConfig: cfg, output: out, seconds, workers: 2 })
console.log(`→ ${out}\nThe marked moment is at ${Math.floor((at - startTime) / 60)}:${String(Math.round((at - startTime) % 60)).padStart(2, '0')} in the file.`)
