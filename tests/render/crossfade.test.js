/**
 * The crossfade at a handover seam (src/stream/crossfade.js): the new process mixes the old
 * config into its first seconds with a linear ramp, and skips it all when nothing changed.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import path from 'path'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { renderChunk } from '../../src/engine/renderChunk.js'
import { getAudioDuration } from '../../src/utils/ffmpeg.js'
import { wavPcm } from '../../src/stream/streamer.js'
import { crossfadeRenderer, mixInto, runHash, saveSnapshot, loadSnapshot } from '../../src/stream/crossfade.js'
import { hasFfmpeg, makeTempDir, makeTone } from '../helpers/audioProbe.js'

const T = 1_764_000_000
const RATE = 44100
let dir
let base
let filesData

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

/** The config with the bg layer at this volume (a "changed layer volume" when it differs). */
const withBg = (volume) => {
  const mc = structuredClone(base)
  mc.layers.bg.intensity = { 0: { volume, frequency: 0 } }
  return mc
}
const pcmOf = async (render, mc, other, name, s, e) => wavPcm(readFileSync((await render(createSoundscape(mc, filesData), mc, name, s, e)).tempFile))
const plain = (mc, name, s, e) => pcmOf(renderChunk, mc, null, name, s, e)
const sample = (pcm, k, c = 0) => pcm.readFloatLE((k * 2 + c) * 4)
const rms = (pcm, k0, k1) => {
  let s = 0
  for (let k = k0; k < k1; k++) s += sample(pcm, k) ** 2
  return Math.sqrt(s / (k1 - k0))
}

describe('mixInto', () => {
  test('a linear ramp from old to new over [from, to), new after', () => {
    const frames = 10
    const old = Buffer.alloc(frames * 8)
    const neu = Buffer.alloc(frames * 8)
    for (let k = 0; k < frames * 2; k++) {
      old.writeFloatLE(1, k * 4)
      neu.writeFloatLE(-1, k * 4)
    }
    mixInto(neu, old, { start: 0, from: 2, to: 6, rate: 1 })
    const left = Array.from({ length: frames }, (_, k) => neu.readFloatLE(k * 8))
    expect(left).toEqual([1, 1, 1, 0.5, 0, -0.5, -1, -1, -1, -1])
  })
})

describe('runHash', () => {
  test('the same config and files hash the same, wherever the library is when releases match', () => {
    const tmp = makeTempDir()
    const lib = (name, id) => {
      mkdirSync(path.join(tmp, name, 'audio'), { recursive: true })
      writeFileSync(path.join(tmp, name, 'manifest.json'), JSON.stringify({ files: { 'audio/a.ogg': { size: 1, id } } }))
      return path.join(tmp, name, 'audio')
    }
    const mc = { config: { audioDir: 'x', seed: 's', chunkDuration: 15 }, layers: { l: { sets: { m: ['a.ogg'] } } } }
    const files = { l: { validFiles: { m: ['a.ogg'] }, durations: { m: [1] }, playCounts: { m: {} } } }
    const a = lib('r1', 'id1')
    const b = lib('r2', 'id1')
    const c = lib('r3', 'id2')
    expect(runHash(mc, files, a)).toBe(runHash({ ...mc, config: { ...mc.config, audioDir: 'y', startTime: 5 } }, files, b))
    expect(runHash(mc, files, a)).not.toBe(runHash(mc, files, c)) // the file itself changed
    expect(runHash(mc, files, a)).not.toBe(runHash({ ...mc, config: { ...mc.config, seed: 't' } }, files, a))
    expect(runHash(mc, files, path.join(tmp, 'no-release'))).not.toBe(runHash(mc, files, path.join(tmp, 'other')))
    // Saved and loaded again as the next process finds it.
    const hash = saveSnapshot(tmp, { mainConfig: mc, files, library: a }, 4242)
    expect(loadSnapshot(tmp, 4242)).toMatchObject({ hash, library: a, mainConfig: mc })
    rmSync(tmp, { recursive: true, force: true })
  })
})

describe.skipIf(!hasFfmpeg)('render — crossfade at a handover', () => {
  beforeAll(async () => {
    dir = makeTempDir()
    const tone = (o) => makeTone(dir, o)
    filesData = await filesFor({
      bg: { main: tone({ freq: 220, seconds: 3.3 }) },
      drip: { main: tone({ freq: 1320, seconds: 0.7, rate: 48000 }) },
      mus: { 0: tone({ freq: 440, seconds: 9 }), 1: tone({ freq: 660, seconds: 9 }) },
    })
    base = {
      config: {
        audioDir: dir, duration: 30, chunkDuration: 4, scheduleGranularity: 0.01,
        frequencyUnit: 1, volume: 1, seed: 'xfade', constantEpoch: 10, outDir: dir, startTime: T,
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

  test('identical configs: bit-identical to a plain render (nothing crosses over)', { timeout: 120_000 }, async () => {
    const mc = withBg(0.2)
    const xf = crossfadeRenderer({ old: { soundscape: createSoundscape(withBg(0.2), filesData), mainConfig: withBg(0.2) }, from: T, to: T + 6 })
    for (const s of [T, T + 4]) {
      const mixed = await pcmOf(xf, mc, null, `same${s}`, s, s + 4)
      expect(mixed.equals(await plain(mc, `samePlain${s}`, s, s + 4))).toBe(true)
    }
  })

  test('a changed layer volume: old at T, new from T + fade, a linear mix between', { timeout: 120_000 }, async () => {
    const oldMc = withBg(0.2)
    const newMc = withBg(0.6)
    const xf = crossfadeRenderer({ old: { soundscape: createSoundscape(oldMc, filesData), mainConfig: oldMc }, from: T, to: T + 6 })
    const mixed = Buffer.concat([await pcmOf(xf, newMc, null, 'mix0', T, T + 4), await pcmOf(xf, newMc, null, 'mix1', T + 4, T + 8)])
    const old = Buffer.concat([await plain(oldMc, 'old0', T, T + 4), await plain(oldMc, 'old1', T + 4, T + 8)])
    const neu = Buffer.concat([await plain(newMc, 'new0', T, T + 4), await plain(newMc, 'new1', T + 4, T + 8)])
    expect(old.equals(neu)).toBe(false)
    // At T exactly the old config (it carries on from the old stream's last sample).
    expect(sample(mixed, 0)).toBe(sample(old, 0))
    // From T + 6: the new config, bit for bit.
    expect(mixed.subarray(6 * RATE * 8).equals(neu.subarray(6 * RATE * 8))).toBe(true)
    // Between: (1 − a)·old + a·new.
    for (const sec of [0.5, 1.5, 3, 4.2, 5.9]) {
      const k = Math.round(sec * RATE)
      const a = k / RATE / 6
      for (const c of [0, 1]) expect(sample(mixed, k, c)).toBeCloseTo((1 - a) * sample(old, k, c) + a * sample(neu, k, c), 6)
    }
    // The level moves from the old one's toward the new one's.
    const win = (sec) => [Math.round(sec * RATE), Math.round((sec + 0.25) * RATE)]
    expect(rms(mixed, ...win(0))).toBeCloseTo(rms(old, ...win(0)), 3)
    expect(rms(mixed, ...win(7))).toBeCloseTo(rms(neu, ...win(7)), 6)
    expect(rms(mixed, ...win(3))).toBeGreaterThan(rms(old, ...win(3)) + 1e-3)
    expect(rms(mixed, ...win(3))).toBeLessThan(rms(neu, ...win(3)) - 1e-3)
  })
})
