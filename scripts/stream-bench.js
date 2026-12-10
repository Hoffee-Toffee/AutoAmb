/**
 * Measure this machine for streaming (STREAM-SPEC.md 8, step 1): how fast
 * audio chunks render, and how fast 15 s video segments encode, alone and
 * alongside the audio. The numbers fill in the tier table (1.3).
 *
 *   npm run stream-bench [-- --project projects/deadspace] [--quick] [--chunks 4] [--json out.json]
 *
 *   --chunks n   audio chunks (15 s each) per render run (default 4)
 *   --workers l  audio worker counts to try, e.g. 1,2,4 (default 1,2)
 *   --quick      skip the "alongside the audio" encodes
 *   --json f     also write the results as JSON
 *
 * Audio: chunks rendered from now with 1 and 2 workers (as stream-test).
 * Video, one 15 s segment per case, with libx264 veryfast and h264_qsv (if it
 * works here):
 *   720p15  still background + a debug-style panel (segment mode, debug stream)
 *   720p15  animated: the project's layers and bar (segment mode on a stronger box)
 *   1080p30 animated: the same at full size (normal stream in segment mode)
 * Each case makes its frames with the same FFmpeg graph as the loop builder
 * (src/stream/loop.js), so the time includes drawing the picture, not only
 * the encode. "With audio": the same while 2 workers render chunks.
 * Speed = seconds of video per second of wall time; above 1x keeps up.
 */
import { spawnSync } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
if (arg('project')) process.env.AUTOAMB_PROJECT = path.resolve(ROOT, arg('project'))
const { default: mainConfig } = await import('../src/config.js')
const { loadAudioFiles, normalizeSets } = await import('../src/utils/audio.js')
const { createSoundscape, resolveStartTime } = await import('../src/engine/soundscape.js')
const { renderChunk } = await import('../src/engine/renderChunk.js')
const { ffmpegPath } = await import('../src/utils/ffmpeg.js')
const { readStreamConfig, visualsFor } = await import('../src/stream/config.js')
const { buildLoop, ASSETS } = await import('../src/stream/loop.js')

const SEGMENT = 15
const chunks = parseInt(arg('chunks', '4'), 10)
const quick = process.argv.includes('--quick')
const workerCounts = String(arg('workers', '1,2')).split(',').map((n) => parseInt(n, 10)).filter((n) => n > 0)
const OUT = path.join(ROOT, 'out/stream/bench')
await fs.mkdir(OUT, { recursive: true })
const results = { machine: { cpu: os.cpus()[0]?.model, threads: os.cpus().length, platform: process.platform, arch: process.arch, date: new Date().toISOString() }, audio: [], video: [] }

// ── audio ──
const config = { ...mainConfig.config, startTime: 'now', outDir: path.join(OUT, '_chunks') }
const cfg = { ...mainConfig, config }
const filesData = {}
for (const [name, layer] of Object.entries(cfg.layers)) {
  layer.sets = normalizeSets(layer.sets)
  filesData[name] = await loadAudioFiles(name, layer, config)
}
const chunk = config.chunkDuration
const start = resolveStartTime(config)
let tag = 0
async function renderRun(workers, count, { stopWhen = null } = {}) {
  const soundscape = createSoundscape(cfg, filesData)
  let next = 0
  let audio = 0
  const began = performance.now()
  const quiet = console.log
  console.log = () => {}
  try {
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (stopWhen ? !stopWhen() : next < count) {
          const i = next++
          const s = start + i * chunk
          const r = await renderChunk(soundscape, cfg, `bench_${process.pid}_${tag++}`, s, s + chunk)
          await fs.unlink(r.tempFile).catch(() => {})
          audio += chunk
        }
      }),
    )
  } finally {
    console.log = quiet
  }
  const wall = (performance.now() - began) / 1000
  return { workers, audioSeconds: audio, wallSeconds: wall, speed: audio / wall }
}

console.log(`\nstream-bench on ${results.machine.cpu} (${results.machine.threads} threads), project ${path.basename(mainConfig.project.dir)}\n`)
console.log(`Audio: ${chunks} chunks of ${chunk} s from now`)
for (const workers of workerCounts) {
  const r = await renderRun(workers, Math.max(chunks, workers * 2))
  results.audio.push(r)
  console.log(`  ${workers} worker(s): ${r.audioSeconds} s of audio in ${r.wallSeconds.toFixed(1)} s = ${r.speed.toFixed(2)}x real time`)
}

// ── video ──
const qsvWorks =
  spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=15', '-t', '1', '-c:v', 'h264_qsv', '-f', 'null', '-']).status === 0
const encoders = ['x264', ...(qsvWorks ? ['qsv'] : [])]
if (!qsvWorks) console.log('\nh264_qsv does not work here: x264 only')

const dir = mainConfig.project.dir
const sc = readStreamConfig(dir).config
const animated = visualsFor(sc, {})
// The debug stream on a weak box: the first layer as a still, and a panel over the right two-thirds.
const panel = path.join(OUT, 'panel.png')
spawnSync(ffmpegPath, [
  '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black@0.6:s=853x720,format=rgba',
  '-vf', "drawgrid=w=100:h=60:t=1:c=white@0.25,drawbox=x=40:y=200:w=770:h=4:c=0xfcce14@0.9:t=fill,drawbox=x=40:y=420:w=500:h=24:c=0x4dabf7@0.8:t=fill,drawbox=x=300:y=470:w=450:h=24:c=0x51cf66@0.8:t=fill",
  '-frames:v', '1', panel,
])
await fs.mkdir(path.join(OUT, 'stream'), { recursive: true })
const benchDir = OUT // layer files are read from <dir>/stream/
const firstLayer = animated.layers[0]
const stillVisuals = { loop: animated.loop, layers: [], bar: animated.bar }
if (firstLayer) {
  await fs.copyFile(path.resolve(dir, 'stream', firstLayer.file), path.join(OUT, 'stream', path.basename(firstLayer.file)))
  stillVisuals.layers.push({ file: path.basename(firstLayer.file) })
}
await fs.copyFile(panel, path.join(OUT, 'stream', 'panel.png'))
stillVisuals.layers.push({ file: 'panel.png' })
for (const l of animated.layers) await fs.copyFile(path.resolve(dir, 'stream', l.file), path.join(OUT, 'stream', path.basename(l.file)))

const cases = [
  { name: '720p15 still + panel', visuals: stillVisuals, size: [1280, 720], fps: 15, videoBitrate: '2000k' },
  { name: '720p15 animated', visuals: animated, size: [1280, 720], fps: 15, videoBitrate: '2500k' },
  { name: '1080p30 animated', visuals: animated, size: [1920, 1080], fps: 30, videoBitrate: '4500k' },
]
const encodeOnce = async (c, encoder) => {
  const t0 = performance.now()
  await buildLoop({
    visuals: c.visuals, dir: benchDir, project: mainConfig.project.name, size: c.size, fps: c.fps, videoBitrate: c.videoBitrate,
    frames: SEGMENT * c.fps, out: path.join(OUT, `segment-${c.size[1]}-${encoder}.mp4`), preset: 'veryfast', encoder,
  })
  return (performance.now() - t0) / 1000
}
console.log(`\nVideo: ${SEGMENT} s segments, x264 veryfast${qsvWorks ? ' and h264_qsv' : ''} (speed: video seconds per wall second)`)
for (const c of cases) {
  // Warm the logo's frames (made once per size and kept, as a running stream would).
  await buildLoop({ visuals: { loop: c.visuals.loop, layers: [], bar: {} }, dir: benchDir, size: c.size, fps: c.fps, frames: SEGMENT * c.fps, discard: true, assets: { ...ASSETS, title: null, font: null } })
  for (const encoder of encoders) {
    const alone = await encodeOnce(c, encoder)
    const row = { case: c.name, encoder, alone: SEGMENT / alone }
    let line = `  ${c.name.padEnd(22)} ${encoder.padEnd(5)} alone ${(SEGMENT / alone).toFixed(2)}x`
    if (!quick) {
      let done = false
      const audio = renderRun(2, Infinity, { stopWhen: () => done })
      const withAudio = await encodeOnce(c, encoder)
      done = true
      const a = await audio
      row.withAudio = SEGMENT / withAudio
      row.audioSpeedMeanwhile = a.speed
      line += ` | with audio ${(SEGMENT / withAudio).toFixed(2)}x (audio meanwhile ${a.speed.toFixed(2)}x)`
    }
    results.video.push(row)
    console.log(line)
  }
}
await fs.rm(path.join(OUT, '_chunks'), { recursive: true, force: true })
if (arg('json')) await fs.writeFile(path.resolve(ROOT, arg('json')), JSON.stringify(results, null, 2))
console.log(
  '\nAbove 1x keeps up. Loop mode encodes nothing live (the loop is built once and cached),\n' +
    'so only the audio speed matters there; segment mode needs the video speed "with audio" above 1x.',
)
