/**
 * Resume equivalence: rendering a soundscape from any start time — as a
 * restarted stream would — must produce exactly the audio a continuous
 * render produced for the same span, sample for sample. Checked by
 * subtracting one render from the other (the difference must be silent).
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { readdirSync, rmSync } from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { renderChunk } from '../../src/engine/renderChunk.js'
import { concatenateChunks } from '../../src/processor/chunkJoiner.js'
import { getAudioDuration, ffmpegPath } from '../../src/utils/ffmpeg.js'
import { settled } from '../../src/processor/decodeCache.js'
import { hasFfmpeg, makeTempDir, makeTone, levelDb, differenceDb } from '../helpers/audioProbe.js'

const T = 1_764_000_000 // absolute (UTC) seconds, on the chunk grid
let dir
let seq = 0

async function filesFor(spec) {
  const out = {}
  for (const [layer, sets] of Object.entries(spec)) {
    const entry = { validFiles: {}, playCounts: {}, lastPlayedFiles: {}, durations: {} }
    for (const [set, file] of Object.entries(sets)) {
      entry.validFiles[set] = [path.basename(file)]
      entry.playCounts[set] = {}
      entry.lastPlayedFiles[set] = null
      entry.durations[set] = [await getAudioDuration(file)]
    }
    out[layer] = entry
  }
  return out
}

async function render(mainConfig, filesData, from, to, chunk) {
  const soundscape = createSoundscape(mainConfig, filesData) // fresh: nothing carried over
  const files = []
  for (let s = from; s < to - 1e-9; s += chunk) {
    const r = await renderChunk(soundscape, mainConfig, seq++, s, Math.min(s + chunk, to))
    files.push(r.tempFile)
  }
  const outputFile = `render_${seq++}.wav`
  await concatenateChunks(files, { outDir: dir, outputFile })
  return path.join(dir, outputFile)
}

function trim(file, start) {
  const out = path.join(dir, `trim_${seq++}.wav`)
  spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', file, '-af', `atrim=start=${start}`, out])
  return out
}

describe.skipIf(!hasFfmpeg)('render — resume equivalence', () => {
  let mainConfig
  let filesData
  beforeAll(async () => {
    dir = makeTempDir()
    const tone = (o) => makeTone(dir, o)
    filesData = await filesFor({
      bg: { main: tone({ freq: 220, seconds: 3.3 }) },
      drip: { main: tone({ freq: 1320, seconds: 0.7, rate: 48000 }) },
      mus: { 0: tone({ freq: 440, seconds: 9 }), 1: tone({ freq: 660, seconds: 9 }) },
    })
    mainConfig = {
      config: {
        audioDir: dir, duration: 30, chunkDuration: 4, scheduleGranularity: 0.01,
        frequencyUnit: 1, volume: 1, seed: 'resume', constantEpoch: 10, outDir: dir,
      },
      director: { maxLayers: 2, minDuration: 8, maxDuration: 12, slotCrossfade: 0.5 },
      layers: {
        bg: { isConstant: true, category: '', sets: { main: 'tone_220Hz_3.3s_44100.wav' },
          bufferBetweenSounds: true, crossfade: 0.05, intensity: { 0: { volume: 0.2, frequency: 0 } } },
        drip: { category: '', sets: { main: 'tone_1320Hz_0.7s_48000.wav' }, bufferBetweenSounds: true,
          intensity: { 0: { volume: 0.2, frequency: 2 }, 2: { volume: 0.5, frequency: 4 } }, variance: 0.3,
          directionality: 'unique', pitchSpeedRange: [0.9, 1.1], fadeIn: 0.01, fadeOut: 0.05 },
        mus: { category: '', sets: { 0: 'tone_440Hz_9s_44100.wav', 1: 'tone_660Hz_9s_44100.wav' },
          cycleMode: 'stems', bufferBetweenSounds: true, crossfade: 0.05,
          intensity: { 0: { '0_volume': 0.3, '1_volume': 0 }, 2: { '0_volume': 0.15, '1_volume': 0.3 } } },
      },
    }
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('a render started part-way matches the continuous render exactly', { timeout: 180_000 }, async () => {
    const continuous = await render(mainConfig, filesData, T, T + 30, 4)
    // Start off the chunk grid (9.3 s = 410130 samples): different chunk
    // boundaries, sounds resumed mid-file, mid-fade, mid-pitch-shift.
    const resumed = await render(mainConfig, filesData, T + 9.3, T + 30, 4)
    const sameSpan = trim(continuous, 9.3)
    expect(levelDb(resumed)).toBeGreaterThan(-40) // there is audio to compare
    expect(differenceDb(sameSpan, resumed)).toBeLessThan(-80)
  })

  test('resumed sounds read from the decode cache render the same audio', { timeout: 180_000 }, async () => {
    const continuous = await render(mainConfig, filesData, T, T + 30, 4)
    const cached = { ...mainConfig, config: { ...mainConfig.config, decodeCache: { dir: path.join(dir, 'decoded'), mb: 64, minSeconds: 0 } } }
    await render(cached, filesData, T + 9.3, T + 30, 4) // fills the cache
    await settled()
    const resumed = await render(cached, filesData, T + 9.3, T + 30, 4)
    expect(readdirSync(path.join(dir, 'decoded')).filter((n) => n.endsWith('.f32')).length).toBeGreaterThan(0)
    expect(differenceDb(trim(continuous, 9.3), resumed)).toBeLessThan(-80)
  })

  test('the Node mix matches the FFmpeg mix', { timeout: 180_000 }, async () => {
    const ffmpeg = { ...mainConfig, config: { ...mainConfig.config, mixer: 'ffmpeg' } }
    const node = { ...mainConfig, config: { ...mainConfig.config, mixer: 'node' } }
    const a = await render(ffmpeg, filesData, T + 9.3, T + 30, 4)
    const b = await render(node, filesData, T + 9.3, T + 30, 4)
    expect(levelDb(b)).toBeGreaterThan(-40)
    // The joined file is 16-bit: float differences of ~1e-8 can flip its last bit (-91 dB), as in the tests above.
    expect(differenceDb(a, b)).toBeLessThan(-80)
  })

  test('chunk length does not change the audio', { timeout: 180_000 }, async () => {
    const a = await render(mainConfig, filesData, T, T + 20, 4)
    const b = await render(mainConfig, filesData, T, T + 20, 7)
    expect(differenceDb(a, b)).toBeLessThan(-80)
  })
})
