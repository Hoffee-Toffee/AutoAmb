/**
 * Renders a folder of listening cases through the real pipeline, for review
 * by ear. Synthetic cases use generated tones so each behaviour is easy to
 * judge; library cases use the real audio in config.audioDir.
 *
 *   npm run review              all cases
 *   npm run review -- 03 21     only cases whose name starts with these ids
 *
 * Output: out/review/<case>.mp3, with per-case logs in out/review/logs/.
 */
import { spawnSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import mainConfig from '../src/config.js'
import { ffmpegPath } from '../src/utils/ffmpeg.js'
import { buildTimeline } from '../src/pipeline/buildTimeline.js'
import { processChunk } from '../src/processor/chunkProcessor.js'
import { concatenateChunks } from '../src/processor/chunkJoiner.js'
import { generateSoundscape } from '../src/index.js'
import { createSoundscape, resolveStartTime } from '../src/engine/soundscape.js'
import { renderChunk } from '../src/engine/renderChunk.js'
import { loadAudioFiles, normalizeSets } from '../src/utils/audio.js'
import { differenceDb } from '../tests/helpers/audioProbe.js'
import { seedRng } from '../src/utils/rng.js'
import { runStream } from '../src/stream/streamer.js'
import { buildFrame, buildVideoLoop } from '../src/stream/visuals.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(__dirname, '../out/review')
const SRC = path.join(OUT, '_src')
const WORK = path.join(OUT, '_work')
const LOGS = path.join(OUT, 'logs')
const LIB = mainConfig.config.audioDir

// â”€â”€ helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function ffmpeg(args) {
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-v', 'error', '-y', ...args], {
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(r.stderr || String(r.error))
}

/** Generate a tone (or blip) into _src and return { file, name, duration }. */
function tone(name, { freq = 440, seconds = 2, rate = 44100, invert = false, blip = false }) {
  const file = path.join(SRC, `${name}.wav`)
  const filters = []
  if (blip) filters.push(`afade=t=out:st=${seconds / 2}:d=${seconds / 2}`)
  if (invert) filters.push('volume=-1')
  ffmpeg([
    '-f', 'lavfi',
    '-i', `sine=frequency=${freq}:sample_rate=${rate}:duration=${seconds}`,
    ...(filters.length ? ['-af', filters.join(',')] : []),
    '-ac', '2',
    file,
  ])
  return { file, name: `${name}.wav`, duration: seconds }
}

const ev = (t, o) => ({
  file: t.file,
  filename: t.name,
  duration: t.duration,
  startVolume: 1,
  endVolume: 1,
  layer: 'review',
  set: 'main',
  ...o,
})

/** Render hand-made events through the real chunk processor + joiner. */
async function renderEvents(caseName, events, total, chunk = 4, masterVolume = 1) {
  const files = []
  let carry = []
  for (let s = 0, i = 0; s < total; s += chunk, i++) {
    const e = Math.min(s + chunk, total)
    const inChunk = events.filter((x) => x.start >= s && x.start < e)
    const r = await processChunk(i, inChunk, s, e, carry, {
      config: { volume: masterVolume, outDir: WORK },
    })
    files.push(r.tempFile)
    carry = r.nextChunkEvents
  }
  await concatenateChunks(files, { outDir: OUT, outputFile: `${caseName}.mp3` })
  await Promise.all(files.map((f) => fs.unlink(f)))
}

/** filesData for buildTimeline from generated tones: { set: [tone, ...] }. */
function filesData(sets) {
  const per = (fn) => Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, fn(v)]))
  return {
    validFiles: per((ts) => ts.map((t) => t.name)),
    playCounts: per(() => ({})),
    lastPlayedFiles: per(() => null),
    durations: per((ts) => ts.map((t) => t.duration)),
  }
}

/** Schedule synthetic layers with buildTimeline, then render. */
async function renderScheduled(caseName, { layers, files, duration, director = {}, chunk = 15 }) {
  seedRng(caseName)
  const config = {
    audioDir: SRC,
    duration,
    chunkDuration: chunk,
    scheduleGranularity: 0.01,
    frequencyUnit: 1,
    volume: 1,
  }
  const cfgLayers = Object.fromEntries(
    Object.entries(layers).map(([k, l]) => [k, { category: '', variance: 0, ...l }]),
  )
  // Layers stay on for these short cases: a 10 min slot, no fade. (A huge slot
  // would make resuming at t = 0 replay the whole previous slot.)
  const mc = { config: { ...config, seed: caseName, outDir: WORK }, director: { maxLayers: 4, minDuration: 600, maxDuration: 600, fadeOutDuration: 0, ...director }, layers: cfgLayers }
  const { timeline, soundscape } = buildTimeline(mc, files)
  await writeLog(caseName, timeline)
  await renderWindow(caseName, soundscape, mc, 0, duration, chunk)
}

/** Render [from, to) of a soundscape with the stateless chunk renderer. */
async function renderWindow(caseName, soundscape, mc, from, to, chunk, { soundscapeAt } = {}) {
  const files = []
  for (let s = from, i = 0; s < to - 1e-9; s += chunk, i++) {
    const ss = soundscapeAt ? soundscapeAt(s) : soundscape
    files.push((await renderChunk(ss, mc, i, s, Math.min(s + chunk, to))).tempFile)
  }
  await concatenateChunks(files, { outDir: OUT, outputFile: `${caseName}.mp3` })
  await Promise.all(files.map((f) => fs.unlink(f)))
}

/** Load the real library's files for a set of layers. */
async function libraryFiles(layers) {
  const out = {}
  for (const [name, layer] of Object.entries(layers)) {
    // The project's config: its cache (measurements) and file ids (moved files).
    out[name] = await loadAudioFiles(name, { ...layer, sets: normalizeSets(layer.sets) }, { ...mainConfig.config, audioDir: LIB })
  }
  return out
}

const fullMix = () => mainConfig.layers
const fullMixConfig = (seed, extra = {}) => ({
  config: { ...mainConfig.config, audioDir: LIB, seed, outDir: WORK, ...extra },
  director: { ...mainConfig.director, maxLayers: 3, minDuration: 45, maxDuration: 90 },
  layers: structuredClone(fullMix()),
})

/** Run the full app pipeline on the real library with a given config. */
async function renderLibrary(caseName, { layers, duration, director = {}, volume = 1, seed = caseName }) {
  const outDir = path.join(LOGS, caseName)
  await fs.mkdir(outDir, { recursive: true })
  const cfg = {
    config: {
      ...mainConfig.config,
      audioDir: LIB,
      duration,
      volume,
      outDir,
      outputFile: `${caseName}.mp3`,
      seed,
    },
    director: { ...mainConfig.director, ...director },
    layers: structuredClone(layers),
  }
  await generateSoundscape(cfg)
  await fs.rename(path.join(outDir, `${caseName}.mp3`), path.join(OUT, `${caseName}.mp3`))
}

async function writeLog(caseName, timeline) {
  await fs.mkdir(LOGS, { recursive: true })
  const rows = timeline.map((e) => ({
    start: +e.start.toFixed(3),
    set: e.set,
    file: e.filename,
    duration: e.duration,
    startVolume: +e.startVolume.toFixed(3),
    endVolume: +e.endVolume.toFixed(3),
    pan: e.pan,
  }))
  await fs.writeFile(path.join(LOGS, `${caseName}.json`), JSON.stringify(rows, null, 2))
}

// â”€â”€ real-library layers: the soundscape's own config â”€â”€

const lib = mainConfig.layers

async function arpeggio(caseName, fades) {
  const notes = [440, 554, 659, 880].map((f) => tone(`n${f}`, { freq: f, seconds: 0.4 }))
  await renderScheduled(caseName, {
    layers: { arp: { volume: 0.8, sets: { a: notes[0].name, b: notes[1].name, c: notes[2].name, d: notes[3].name },
      bufferBetweenSounds: true, intensity: { 0: { volume: 1, frequency: 1 / 0.1 } }, ...fades } },
    files: { arp: filesData({ a: [notes[0]], b: [notes[1]], c: [notes[2]], d: [notes[3]] }) },
    duration: 12,
  })
}

// The music cases use the first stems layer (the old single `mus` layer is now several).
const MUS = Object.keys(mainConfig.layers).find((n) => mainConfig.layers[n].cycleMode === 'stems')
const musStems = (intensity) => ({ ...mainConfig.layers[MUS], intensity })
const soloStem = (n) =>
  musStems({ 0: Object.fromEntries([0, 1, 2, 3].map((i) => [`${i}_volume`, i === n ? 1 : 0])) })

// â”€â”€ cases â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const cases = {
  async '01_volume_steps'() {
    const t = tone('a440_2s', { seconds: 2 })
    const vols = [1, 0.5, 0.25, 0.1, 0]
    await renderEvents('01_volume_steps',
      vols.map((v, i) => ev(t, { start: i * 2.5, startVolume: v, endVolume: v })), 12.5)
  },
  async '02_pan'() {
    const t = tone('a440_2s', { seconds: 2 })
    const pans = [-1, 0, 1, undefined]
    await renderEvents('02_pan', pans.map((pan, i) => ev(t, { start: i * 2.5, pan })), 10)
  },
  async '03_fade_across_chunks'() {
    const t = tone('a440_12s', { seconds: 12 })
    await renderEvents('03_fade_across_chunks', [
      ev(t, { start: 0, volumeEnvelope: [{ time: 0, volume: 0 }, { time: 6, volume: 1 }, { time: 12, volume: 0 }] }),
    ], 12, 4)
  },
  async '04_stems_alignment'() {
    const a = tone('a440_8s', { seconds: 8 })
    const inv = tone('a440_8s_inv', { seconds: 8, invert: true })
    await renderEvents('04_stems_alignment', [
      ev(a, { start: 0.3 }), ev(inv, { start: 0.3 }), ev(a, { start: 9 }),
    ], 17.5, 4)
  },
  async '05_long_sound_across_chunks'() {
    const t = tone('a880_10s', { freq: 880, seconds: 10 })
    await renderEvents('05_long_sound_across_chunks', [ev(t, { start: 1 })], 12, 4)
  },
  async '06_pitch'() {
    const t = tone('a440_1_5s', { seconds: 1.5 })
    const t48 = tone('a440_1_5s_48k', { seconds: 1.5, rate: 48000 })
    const factors = [0.9, 1, 1.1, 1.5]
    await renderEvents('06_pitch', [
      ...factors.map((f, i) => ev(t, { start: i * 2, pitchSpeedFactor: f })),
      ev(t48, { start: 8, pitchSpeedFactor: 1.5 }),
    ], 10)
  },
  async '07_layer_mix'() {
    const low = tone('a220_12s', { freq: 220, seconds: 12 })
    const high = tone('a1320_3s', { freq: 1320, seconds: 3 })
    const mid = tone('a660_12s', { freq: 660, seconds: 12 })
    await renderEvents('07_layer_mix', [
      ev(low, { start: 0, startVolume: 0.5, endVolume: 0.5 }),
      ev(high, { start: 3, startVolume: 0.3, endVolume: 0.3 }),
      ev(mid, { start: 0, volumeEnvelope: [{ time: 0, volume: 0 }, { time: 12, volume: 0.5 }] }),
    ], 12, 4)
  },
  async '08_buffered_variance'() {
    const b = tone('blip', { freq: 1000, seconds: 0.06, blip: true })
    await renderScheduled('08_buffered_variance', {
      layers: { blips: { volume: 1, sets: { main: b.name }, bufferBetweenSounds: true,
        intensity: { 0: { volume: 1, frequency: 2 } }, variance: 1 } },
      files: { blips: filesData({ main: [b] }) },
      duration: 20,
    })
  },
  async '09_steady_rate'() {
    const b = tone('blip', { freq: 1000, seconds: 0.06, blip: true })
    await renderScheduled('09_steady_rate', {
      layers: { blips: { volume: 1, sets: { main: b.name }, intensity: { 0: { volume: 1, frequency: 4 } } } },
      files: { blips: filesData({ main: [b] }) },
      duration: 10,
    })
  },
  '10_sets_take_turns': () => arpeggio('10_sets_take_turns', { fadeIn: 0.005, fadeOut: 0.005 }),
  '10b_sets_take_turns_no_fades': () => arpeggio('10b_sets_take_turns_no_fades', {}),
  async '11_director_envelope'() {
    const t = tone('a440_2s', { seconds: 2 })
    await renderScheduled('11_director_envelope', {
      layers: { pulse: { volume: 1, sets: { main: t.name }, bufferBetweenSounds: true,
        intensity: { 0: { volume: 0.05, frequency: 0 }, 2: { volume: 1, frequency: 0 } } } },
      files: { pulse: filesData({ main: [t] }) },
      duration: 75,
      director: { maxLayers: 1, minDuration: 60, maxDuration: 60, fadeOutDuration: 15 },
    })
  },
  async '12_heartbeat_synthetic'() {
    const s = tone('boom', { freq: 60, seconds: 0.12, blip: true })
    const d = tone('ba', { freq: 90, seconds: 0.1, blip: true })
    await renderScheduled('12_heartbeat_synthetic', {
      layers: { heartbeat: { ...lib.heartbeat, category: '', variance: 0, sets: { systolic: s.name, diastolic: d.name } } },
      files: { heartbeat: filesData({ systolic: [s], diastolic: [d] }) },
      duration: 10,
    })
  },

  // â”€â”€ real library â”€â”€
  '20_mus_as_configured': () =>
    renderLibrary('20_mus_as_configured', { layers: { [MUS]: mainConfig.layers[MUS] }, duration: 300, volume: mainConfig.config.volume, seed: 'mus' }),
  '21_mus_stems_build_and_release': () =>
    renderLibrary('21_mus_stems_build_and_release', {
      layers: { [MUS]: musStems({
        0: { '0_volume': 1, '1_volume': 0, '2_volume': 0, '3_volume': 0 },
        0.6: { '0_volume': 0.7, '1_volume': 1, '2_volume': 0, '3_volume': 0 },
        1.2: { '0_volume': 0.5, '1_volume': 0.7, '2_volume': 1, '3_volume': 0 },
        1.8: { '0_volume': 0.35, '1_volume': 0.5, '2_volume': 0.7, '3_volume': 1 },
      }) },
      duration: 180,
      director: { maxLayers: 1, minDuration: 180, maxDuration: 180, fadeOutDuration: 60 },
    }),
  '22_mus_stem_0_solo': () => renderLibrary('22_mus_stem_0_solo', { layers: { [MUS]: soloStem(0) }, duration: 30 }),
  '23_mus_stem_1_solo': () => renderLibrary('23_mus_stem_1_solo', { layers: { [MUS]: soloStem(1) }, duration: 30 }),
  '24_mus_stem_2_solo': () => renderLibrary('24_mus_stem_2_solo', { layers: { [MUS]: soloStem(2) }, duration: 30 }),
  '25_mus_stem_3_solo': () => renderLibrary('25_mus_stem_3_solo', { layers: { [MUS]: soloStem(3) }, duration: 30 }),
  '26_heartbeat': () => renderLibrary('26_heartbeat', { layers: { heartbeat: lib.heartbeat }, duration: 20 }),
  '27_breath': () => renderLibrary('27_breath', { layers: { breath: lib.breath }, duration: 40 }),
  '28_drips': () =>
    renderLibrary('28_drips', {
      layers: { drip: lib.drip }, duration: 90,
      director: { maxLayers: 1, minDuration: 90, maxDuration: 90, fadeOutDuration: 0 },
    }),
  '29_ambience_mix': () =>
    renderLibrary('29_ambience_mix', {
      layers: { bg: lib.bg, room: lib.room, heartbeat: lib.heartbeat, breath: lib.breath, drip: lib.drip, clang: lib.clang },
      duration: 180,
      director: { maxLayers: 3, minDuration: 45, maxDuration: 90 },
    }),

  // â”€â”€ stateless engine â”€â”€
  async '30_restart_at_30s'() {
    // 0:00â€“0:30 by one engine instance, 0:30â€“1:00 by a brand-new one (as if
    // the server restarted). A correct stateless engine makes the join inaudible.
    const T = 1_764_000_000
    const mc = fullMixConfig('restart-demo', { chunkDuration: 15 })
    const files = await libraryFiles(mc.layers)
    const first = createSoundscape(mc, files)
    let second = null
    await renderWindow('30_restart_at_30s', null, mc, T, T + 60, 15, {
      soundscapeAt: (s) => (s < T + 30 ? first : (second ??= createSoundscape(mc, files))),
    })
    // Self-check: the same minute from one uninterrupted instance must match.
    await renderWindow('30_check_continuous', createSoundscape(mc, files), mc, T, T + 60, 15)
    const cont = path.join(OUT, '30_check_continuous.mp3')
    const diff = differenceDb(path.join(OUT, '30_restart_at_30s.mp3'), cont)
    await fs.mkdir(LOGS, { recursive: true })
    await fs.rename(cont, path.join(LOGS, '30_check_continuous.mp3'))
    console.error(`  (30 vs uninterrupted render: difference ${diff} dB; -91 = identical)`)
  },
  async '31_live_now'() {
    // What the stream would be playing right now (UTC), 3 minutes of it.
    const mc = fullMixConfig('autoamb-live', { startTime: 'now' })
    const files = await libraryFiles(mc.layers)
    const start = resolveStartTime(mc.config)
    console.error(`  (31 starts at ${new Date(start * 1000).toISOString()})`)
    await renderWindow('31_live_now', createSoundscape(mc, files), mc, start, start + 180, 15)
  },
}

// â”€â”€ intensity flows: one layer alone, intensity swept 0 â†’ 2 â†’ 0 â”€â”€

/**
 * Intensity sweep: 0 â†’ 2 over `up` s, hold at 2 for `hold` s, back to 0 over
 * `down` s. A scripted director replaces the real one, and the layer plays
 * throughout, so what you hear is only how the layer's config responds.
 */
const sweep = ({ up, hold, down }) => (t) =>
  t <= 0 ? 0 : t < up ? (2 * t) / up : t < up + hold ? 2 : t < up + hold + down ? 2 * (1 - (t - up - hold) / down) : 0

async function renderSweep(caseName, layerName, shape, configExtra = {}) {
  const T = 1_764_000_000 // on the constant-epoch grid
  const total = shape.up + shape.hold + shape.down
  const level = sweep(shape)
  const layer = { ...structuredClone(mainConfig.layers[layerName]), isConstant: true }
  const mc = {
    config: { ...mainConfig.config, audioDir: LIB, seed: caseName, outDir: WORK, constantEpoch: 600, ...configExtra },
    director: {},
    layers: { [layerName]: layer },
  }
  const files = await libraryFiles(mc.layers)
  const director = { intensityAt: (_, t) => level(t - T), activationsInRange: () => [] }
  const ss = createSoundscape(mc, files, { director })
  await renderWindow(caseName, ss, mc, T, T + total, 15)
  // Log: intensity and what played, per 10 s.
  const rows = []
  for (let t = 0; t < total; t += 10) {
    const events = ss.eventsInWindow(T + t, T + t + 10, { includeEarlier: false })
    const sets = {}
    for (const e of events) sets[e.set] = (sets[e.set] ?? 0) + 1
    rows.push(
      `${String(Math.floor(t / 60)).padStart(1)}:${String(t % 60).padStart(2, '0')}  ` +
        `intensity ${level(t).toFixed(2)} â†’ ${level(t + 10).toFixed(2)}  ` +
        `${events.length} sound(s)  ${Object.entries(sets).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    )
  }
  await fs.mkdir(LOGS, { recursive: true })
  await fs.writeFile(path.join(LOGS, `${caseName}.txt`), rows.join('\n') + '\n')
}

const SWEEP = { up: 100, hold: 20, down: 40 }
const LONG_SWEEP = { up: 120, hold: 40, down: 60 } // music and beds: longer loops

// One sweep per layer in the config, numbered in config order.
const sweepCases = {}
Object.keys(mainConfig.layers).forEach((name, i) => {
  const id = `S${String(i + 1).padStart(2, '0')}_${name}`
  const layer = mainConfig.layers[name]
  const long = layer.cycleMode === 'stems' || layer.cycleMode === 'parallel'
  sweepCases[id] = () => renderSweep(id, name, long ? LONG_SWEEP : SWEEP)
})

Object.assign(cases, {
  ...sweepCases,
  // Breath variant: asphyxiation gasps on their own at the top, slower,
  // instead of gasp-in / heavy-out pairs.
  // bg holds one room tone per 5 minutes; this tours the pool instead: a new
  // tone every 30 s for 3 minutes, with the 4 s crossfades between them.
  'S09b_bg_tour': () => renderSweep('S09b_bg_tour', 'bg', { up: 90, hold: 0, down: 90 }, { constantEpoch: 30 }),

  async 'S01b_breath_gasps_alone'() {
    const original = mainConfig.layers.breath
    const top = original.intensity['1.85']
    mainConfig.layers.breath = {
      ...original,
      asphyx_frequency: 1 / 1.4,
      intensity: {
        ...original.intensity,
        1.85: { ...top, asphyx_volume: 0.3, heavy_out_weight: 0 },
      },
    }
    try {
      await renderSweep('S01b_breath_gasps_alone', 'breath', SWEEP)
    } finally {
      mainConfig.layers.breath = original
    }
  },

  // â”€â”€ the stream: full mix with the animated bar â”€â”€
  async 'S99_stream_full_mix'() {
    // Three minutes of every layer through the real stream path, with the
    // yellow bar and animated logo. Still the current (V1) director. The
    // .m4a beside it is the same audio track, copied out untouched.
    const mc = fullMixConfig('autoamb-live', { startTime: 'now' })
    const files = await libraryFiles(mc.layers)
    const root = path.join(__dirname, '..')
    const frame = await buildFrame({
      background: path.join(root, 'assets/deadspace-background.jpg'),
      title: path.join(root, 'assets/autoamb-title.png'),
      out: path.join(WORK, 'frame.png'),
    })
    const videoLoop = await buildVideoLoop({
      frame,
      gear: path.join(root, 'assets/autoamb-gear.png'),
      out: path.join(WORK, 'loop.mp4'),
    })
    const out = path.join(OUT, 'S99_stream_full_mix.mp4')
    const r = await runStream({
      soundscape: createSoundscape(mc, files), mainConfig: mc, output: out, videoLoop,
      seconds: 180, workers: 2, bufferChunks: 4,
    })
    ffmpeg(['-i', out, '-map', '0:a', '-c', 'copy', path.join(OUT, 'S99_stream_full_mix.m4a')])
    console.error(
      `  (S99 starts at ${new Date(resolveStartTime(mc.config) * 1000).toISOString()}; ` +
        `startup ${r.startupSeconds.toFixed(1)}s, rendered at ${r.renderSpeed.toFixed(1)}x real time)`,
    )
  },
})

// â”€â”€ run â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const only = process.argv.slice(2)
await fs.mkdir(SRC, { recursive: true })
await fs.mkdir(WORK, { recursive: true })
for (const [name, run] of Object.entries(cases)) {
  if (only.length && !only.some((id) => name.startsWith(id))) continue
  const t0 = Date.now()
  process.stdout.write(`${name} ... `)
  try {
    await run()
    await fs.access(path.join(OUT, `${name}.mp3`)).catch(() => fs.access(path.join(OUT, `${name}.mp4`)))
    console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
  } catch (err) {
    console.log(`FAILED: ${err.message}`)
  }
}
await fs.rm(WORK, { recursive: true, force: true })
console.log(`\nWrote ${OUT}`)
