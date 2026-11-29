/**
 * Measures how fast a soundscape renders compared with real time, the basis
 * for sizing stream buffers (and for how many soundscapes one instance can
 * run). Renders from the current UTC time, as the live stream would.
 *
 *   npm run stream-test -- [--minutes 2] [--parallel 1,2,4] [--buffer 4]
 *
 *   --minutes   audio to render per run (default 2)
 *   --parallel  chunks rendered at once; one run per value (default 1,2,4)
 *   --buffer    chunks to have ready before "going live" (default 4)
 *
 * Writes out/stream/stream_test.mp3 (the last run) to listen to.
 */
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import mainConfig from '../src/config.js'
import { loadAudioFiles, normalizeSets } from '../src/utils/audio.js'
import { createSoundscape, resolveStartTime } from '../src/engine/soundscape.js'
import { renderChunk } from '../src/engine/renderChunk.js'
import { concatenateChunks } from '../src/processor/chunkJoiner.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(__dirname, '../out/stream')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const minutes = parseFloat(arg('minutes', '2'))
const parallelRuns = arg('parallel', '1,2,4').split(',').map(Number)
const bufferChunks = parseInt(arg('buffer', '4'), 10)

const config = { ...mainConfig.config, startTime: 'now', outDir: OUT, outputFile: 'stream_test.mp3' }
const cfg = { ...mainConfig, config }
await fs.mkdir(OUT, { recursive: true })

const filesData = {}
for (const [name, layer] of Object.entries(cfg.layers)) {
  layer.sets = normalizeSets(layer.sets)
  filesData[name] = await loadAudioFiles(name, layer, config)
}

const chunk = config.chunkDuration
const start = resolveStartTime(config)
const count = Math.ceil((minutes * 60) / chunk)
console.log(
  `\nSoundscape '${config.seed ?? 'autoamb'}' from ${new Date(start * 1000).toISOString()}: ` +
    `${count} chunks of ${chunk}s, ${Object.keys(cfg.layers).length} layer(s), ${os.cpus().length} CPU threads\n`,
)

let lastFiles = []
for (const parallel of parallelRuns) {
  // A fresh soundscape per run: no planning cached from the previous one.
  const soundscape = createSoundscape(cfg, filesData)
  const files = new Array(count)
  const times = []
  let next = 0
  const began = performance.now()
  const readyAt = new Array(count)
  async function worker() {
    while (next < count) {
      const i = next++
      const t0 = performance.now()
      const s = start + i * chunk
      const r = await renderChunk(soundscape, cfg, 1000 * parallel + i, s, s + chunk)
      files[i] = r.tempFile
      times.push((performance.now() - t0) / 1000)
      readyAt[i] = (performance.now() - began) / 1000
    }
  }
  const quiet = console.log
  console.log = () => {}
  await Promise.all(Array.from({ length: parallel }, worker))
  console.log = quiet
  const wall = (performance.now() - began) / 1000
  const audio = count * chunk
  // Startup: time until the first `bufferChunks` chunks are all ready.
  const startup = Math.max(...readyAt.slice(0, Math.min(bufferChunks, count)))
  console.log(
    `parallel ${parallel}: ${audio}s of audio in ${wall.toFixed(1)}s ` +
      `= ${(audio / wall).toFixed(1)}x real time | per chunk avg ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(2)}s, ` +
      `max ${Math.max(...times).toFixed(2)}s | ${bufferChunks}-chunk buffer ready after ${startup.toFixed(1)}s`,
  )
  for (const f of lastFiles) await fs.unlink(f).catch(() => {})
  lastFiles = files
}

await concatenateChunks(lastFiles, config)
for (const f of lastFiles) await fs.unlink(f).catch(() => {})
console.log(`\nWrote ${path.join(OUT, config.outputFile)}`)
console.log(
  'Speed above 1x means content is generated faster than it plays; the spare\n' +
    'capacity (speed / 1x) bounds how many such soundscapes one instance could run.',
)
