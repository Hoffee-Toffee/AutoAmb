/**
 * Loop help, first option (FILES-SPEC.md section 5): `crossfade: "auto"`
 * overlaps back-to-back sounds by each file's own built-in fades (its quieter
 * head + tail, measured once per file and cached by fingerprint), so a held
 * loop's fade-out and fade-in overlap and the dip at the seam fills in. The
 * value comes only from the file's cached measurement, so plans stay
 * stateless; layers without it play exactly as before.
 */
import { describe, test, expect, afterAll } from 'vitest'
import { spawnSync } from 'child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import os from 'os'
import path from 'path'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer } from '../../src/project/compile.js'
import { checkLayer, loadProject, REPO } from '../../src/project/load.js'
import { loadAudioFiles, normalizeSets } from '../../src/utils/audio.js'
import { envelopeOf } from '../../src/utils/envelopes.js'
import { ffmpegPath } from '../../src/utils/ffmpeg.js'
import { hasFfmpeg } from '../helpers/audioProbe.js'

const T = 1_764_000_000 // an epoch boundary (600 s)
const director = { intensityAt: () => 1, activationsInRange: () => [] }
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 600 }

/** Loaded file data: { set: [[name, length, [head, tail]?]] }; fades only when `withFades`. */
const files = (sets, withFades = true) => ({
  validFiles: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([n]) => n)])),
  playCounts: Object.fromEntries(Object.keys(sets).map((s) => [s, {}])),
  lastPlayedFiles: Object.fromEntries(Object.keys(sets).map((s) => [s, null])),
  durations: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, d]) => d)])),
  ...(withFades ? { fades: Object.fromEntries(Object.entries(sets).map(([s, f]) => [s, f.map(([, , fd]) => fd ?? [0, 0])])) } : {}),
})

function played(layer, fileSets, { seed = 'auto-xf', withFades = true } = {}) {
  const mc = { config: { ...config, seed }, director: {}, layers: { l: { isConstant: true, category: '', ...layer } } }
  const ss = createSoundscape(mc, { l: files(fileSets, withFades) }, { director })
  return ss.eventsInWindow(T, T + 590, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}
const bed = { sets: { main: 'x' }, bufferBetweenSounds: true, intensity: { 0: { volume: 1, frequency: 0 } } }
const gaps = (evs) => evs.slice(1).map((e, i) => Math.round((e.start - evs[i].start) * 1000) / 1000)

describe('crossfade "auto" in the engine', () => {
  test('a held loop overlaps itself by its own head + tail, fading over them', () => {
    const evs = played({ ...bed, holdFile: true, crossfade: 'auto' }, { main: [['a.ogg', 20, [1.5, 2]], ['b.ogg', 30, [0, 4]]] })
    expect(evs.length).toBeGreaterThan(20)
    const name = evs[0].filename
    expect(new Set(evs.map((e) => e.filename))).toEqual(new Set([name]))
    const [len, h, t] = name === 'a.ogg' ? [20, 1.5, 2] : [30, 0, 4]
    // Every next play starts head + tail before the last one ends.
    expect(new Set(gaps(evs))).toEqual(new Set([len - h - t]))
    expect(evs[1].fadeIn ?? 0).toBe(h)
    expect(evs[1].fadeOut).toBe(t)
  })

  test('files of a set each bring their own crossfade (the next sound overlaps the one before by its fades)', () => {
    const sets = { main: [['a.ogg', 20, [1, 1]], ['b.ogg', 12, [0.5, 2.5]], ['c.ogg', 16, [0, 0]]] }
    const fades = Object.fromEntries(sets.main.map(([n, d, f]) => [n, [d, f]]))
    const evs = played({ ...bed, crossfade: 'auto' }, sets)
    expect(new Set(evs.map((e) => e.filename)).size).toBe(3)
    evs.slice(1).forEach((e, i) => {
      const [d, [h, t]] = fades[evs[i].filename]
      expect(e.start - evs[i].start).toBeCloseTo(d - h - t, 6)
      const [, [eh, et]] = fades[e.filename]
      expect(e.fadeIn ?? 0).toBe(eh)
      // (the epoch's last sound is cut at the epoch's end, with its own fade)
      if (e.start + e.duration < T + 600) expect(e.fadeOut ?? 0).toBe(et)
    })
  })

  test('a set can have its own: "auto" for one set, seconds for another', () => {
    const layer = { ...bed, sets: { a: 'x', b: 'y' }, holdFile: true, a_crossfade: 'auto', b_crossfade: 1 }
    const evs = played(layer, { a: [['a.ogg', 20, [1, 2]]], b: [['b.ogg', 10, [3, 3]]] })
    expect(new Set(gaps(evs.filter((e) => e.set === 'a')))).toEqual(new Set([17]))
    expect(new Set(gaps(evs.filter((e) => e.set === 'b')))).toEqual(new Set([9]))
  })

  test('stems: the piece overlaps by its longest stem’s fades', () => {
    const layer = { ...bed, sets: { 0: 'x', 1: 'y' }, cycleMode: 'stems', holdFile: true, crossfade: 'auto', intensity: { 0: { '0_volume': 1, '1_volume': 1 } } }
    const evs = played(layer, { 0: [['p1_s1', 30, [1, 2]]], 1: [['p1_s2', 20, [5, 5]]] })
    expect(new Set(gaps(evs.filter((e) => e.set === '0')))).toEqual(new Set([27]))
  })

  test('not measured: "auto" is a plain loop (no overlap, no fades)', () => {
    const evs = played({ ...bed, holdFile: true, crossfade: 'auto' }, { main: [['a.ogg', 20]] }, { withFades: false })
    expect(new Set(gaps(evs))).toEqual(new Set([20]))
    expect(evs[1].fadeIn).toBeUndefined()
    expect(evs[1].fadeOut).toBeUndefined()
  })

  test('layers without it: the same plans with or without measured fades', () => {
    const sets = { main: [['a.ogg', 20, [1.5, 2]], ['b.ogg', 30, [0, 4]], ['c.ogg', 7, [1, 1]]] }
    for (const layer of [bed, { ...bed, crossfade: 3 }, { ...bed, holdFile: true, crossfade: 0.5, startAt: 'anywhere' }]) {
      const strip = (evs) => evs.map(({ volumeEnvelope, ...e }) => e)
      expect(strip(played(layer, sets))).toEqual(strip(played(layer, sets, { withFades: false })))
    }
  })

  test('stateless: the same plan from any window', () => {
    const layer = { ...bed, crossfade: 'auto' }
    const sets = { main: [['a.ogg', 20, [1, 1]], ['b.ogg', 12, [0.5, 2.5]]] }
    const mc = { config: { ...config, seed: 's' }, director: {}, layers: { l: { isConstant: true, category: '', ...layer } } }
    const whole = createSoundscape(mc, { l: files(sets) }, { director }).eventsInWindow(T, T + 590, { includeEarlier: false })
    const late = createSoundscape(mc, { l: files(sets) }, { director }).eventsInWindow(T + 300, T + 590, { includeEarlier: false })
    const key = (e) => `${e.start}|${e.filename}|${e.fadeIn}|${e.fadeOut}`
    expect(late.map(key)).toEqual(whole.filter((e) => e.start >= T + 300).map(key))
  })
})

describe('crossfade "auto" in the project format', () => {
  const json = { sets: { main: { files: ['x/a.ogg'] }, other: { files: ['x/b.ogg'], crossfade: 'auto' } }, hold: 'file', spacingFrom: 'end', crossfade: 'auto', intensity: [{ at: 0, spacing: 0 }] }

  test('compiles through to the engine (layer and set), and the schema takes it', () => {
    const c = compileLayer(json)
    expect(c.crossfade).toBe('auto')
    expect(c.other_crossfade).toBe('auto')
    expect(checkLayer(json, {})).toEqual([])
    expect(checkLayer({ ...json, crossfade: 'sometimes' }, {}).length).toBeGreaterThan(0)
    expect(checkLayer({ ...json, crossfade: 2 }, {})).toEqual([])
  })
})

const temps = []
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })))

/** A 10 s tone with 2 s linear fades at both ends. */
function fadedTone(file) {
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=10', '-af', 'afade=t=in:d=2,afade=t=out:st=8:d=2', '-ac', '2', file])
  if (r.status !== 0) throw new Error(String(r.stderr))
}

describe.skipIf(!hasFfmpeg)('measured once, cached by fingerprint', () => {
  test('the loader gives each file its fades; a copy elsewhere reuses the cached envelope', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'autoamb-quiet-'))
    temps.push(dir)
    for (const f of ['project.json', 'tags.json']) cpSync(path.join(REPO, 'projects/deadspace', f), path.join(dir, f))
    const lib = path.join(dir, 'audio')
    mkdirSync(path.join(lib, 'loops'), { recursive: true })
    fadedTone(path.join(lib, 'loops/faded.wav'))
    cpSync(path.join(REPO, 'tests/fixtures/audio/amb/880Hz_10s.wav'), path.join(lib, 'loops/steady.wav'))
    mkdirSync(path.join(dir, 'layers'))
    const layerJson = { status: 'published', always: true, tags: [], hold: 'file', spacingFrom: 'end', crossfade: 'auto', sets: { main: { files: ['loops/faded.wav', 'loops/steady.wav'] } }, intensity: [{ at: 0, volume: 1, spacing: 0 }] }
    writeFileSync(path.join(dir, 'layers/bed.json'), JSON.stringify(layerJson))

    const cfg = loadProject(dir)
    const layer = cfg.layers.bed
    const f = await loadAudioFiles('bed', { ...layer, sets: normalizeSets(layer.sets) }, cfg.config)
    // A 2 s linear fade is more than 12 dB under the body for its first 0.5 s.
    const [[h, t], [sh, st]] = f.fades.main
    expect(h).toBeCloseTo(0.5, 1)
    expect(t).toBeCloseTo(0.5, 1)
    expect([sh, st]).toEqual([0, 0])
    // Kept with the layer's cache (packs carry it), and per file by fingerprint.
    const layerCache = JSON.parse(readFileSync(path.join(cfg.config.cacheDir, 'bed_audio_cache.json'), 'utf8'))
    expect(layerCache.fades.main).toEqual(f.fades.main)
    const env = await envelopeOf(path.join(lib, 'loops/faded.wav'), cfg.config.cacheDir)
    const stored = path.join(cfg.config.cacheDir, 'envelopes', `${env.id}.json`)
    expect(existsSync(stored)).toBe(true)
    expect(Math.abs(env.levels.length - 200)).toBeLessThanOrEqual(1)

    // A copy at another path has the same fingerprint: its envelope comes from the cache, not a decode.
    writeFileSync(stored, JSON.stringify({ ...JSON.parse(readFileSync(stored, 'utf8')), median: 99 }))
    cpSync(path.join(lib, 'loops/faded.wav'), path.join(lib, 'loops/copy.wav'))
    const copy = await envelopeOf(path.join(lib, 'loops/copy.wav'), cfg.config.cacheDir)
    expect(copy.id).toBe(env.id)
    expect(copy.median).toBe(99)
  }, 60_000)
})
