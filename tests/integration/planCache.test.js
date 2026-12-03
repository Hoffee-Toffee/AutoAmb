/**
 * The Studio's plan cache (options.planCache): soundscapes of different
 * versions of a project share planned sounds for the layers an edit didn't
 * touch. Reuse must never change what plays, so:
 * - DIRECTOR_FIELDS must list every layer field the director reads (a
 *   director built from only those fields plans exactly the same), and
 * - a cached soundscape plays exactly what a fresh one plays, after edits.
 */
import { describe, test, expect } from 'vitest'
import path from 'path'
import { createSoundscape, normalizeLayers } from '../../src/engine/soundscape.js'
import { createDirector, DIRECTOR_FIELDS } from '../../src/director/stateless.js'
import { readProject, REPO } from '../../src/project/load.js'
import { compileProject } from '../../src/project/compile.js'

const T = 1_764_000_000

function files(sets, durations) {
  const per = (fn) => Object.fromEntries(Object.keys(sets).map((s) => [s, fn(s)]))
  return {
    validFiles: per((s) => [`${s}.wav`]),
    playCounts: per(() => ({})),
    lastPlayedFiles: per(() => null),
    durations: per((s) => [durations[s] ?? durations.default]),
  }
}
const project = () => ({
  config: {
    audioDir: '/a', duration: 600, chunkDuration: 15, scheduleGranularity: 0.01,
    frequencyUnit: 1, volume: 1, seed: 'cache', constantEpoch: 60,
  },
  director: { maxLayers: 2, minDuration: 20, maxDuration: 40, slotCrossfade: 1 },
  layers: {
    bg: { isConstant: true, category: '', volume: 1, sets: { main: 'bg' }, bufferBetweenSounds: true,
      crossfade: 0.05, intensity: { 0: { volume: 0.5, frequency: 0 } }, variance: 0 },
    heart: { isConstant: true, rhythm: true, category: '', volume: 1, sets: { s: 's', d: 'd' }, cycleMode: 'sets',
      intensity: { 1: { volume: 0.3, s_frequency: 1 / 0.5, d_frequency: 1 / 0.4 } }, variance: 0.1 },
    drip: { category: '', volume: 1, sets: { main: 'drip' }, bufferBetweenSounds: true,
      intensity: { 0: { volume: 0.2, frequency: 1 }, 2: { volume: 1, frequency: 2 } }, variance: 0.5,
      directionality: 'unique', pitchSpeedRange: [0.9, 1.1] },
    tick: { category: '', volume: 1, sets: { main: 'tick' }, intensity: { 0: { volume: 0.5, frequency: 2 } }, variance: 0.2 },
    hum: { category: '', volume: 1, sets: { main: 'hum' }, bufferBetweenSounds: true, crossfade: 0.05,
      intensity: { 0: { volume: 0.4, frequency: 0 } } },
  },
})
const projectFiles = () => ({
  bg: files({ main: 1 }, { default: 7.3 }),
  heart: files({ s: 1, d: 1 }, { default: 0.29 }),
  drip: files({ main: 1 }, { default: 1.4 }),
  tick: files({ main: 1 }, { default: 0.2 }),
  hum: files({ main: 1 }, { default: 25 }),
})
const r = (x) => (x === undefined ? undefined : Math.round(x * 1e6) / 1e6)
const key = (e) =>
  JSON.stringify({
    layer: e.layer, set: e.set, file: e.filename, start: r(e.start), duration: r(e.duration),
    fadeIn: r(e.fadeIn), fadeOut: r(e.fadeOut), pan: r(e.pan), pitch: r(e.pitchSpeedFactor),
    env: e.volumeEnvelope.map((p) => [r(p.time), r(p.volume)]),
  })
const windows = (sc) => {
  const out = []
  for (let t = T; t < T + 400; t += 3) out.push(...sc.eventsInWindow(t, t + 3).map(key))
  return out
}

describe('plan cache', () => {
  test('DIRECTOR_FIELDS is everything the director reads (deadspace)', () => {
    const read = readProject(path.join(REPO, 'projects/deadspace'))
    const compiled = compileProject(read, { audioDir: '/a', cacheDir: '/c' })
    const full = normalizeLayers(compiled.layers)
    const only = Object.fromEntries(
      Object.entries(full).map(([n, l]) => [n, Object.fromEntries(DIRECTOR_FIELDS.filter((f) => f in l).map((f) => [f, l[f]]))]),
    )
    const a = createDirector(full, compiled.director, 'fields')
    const b = createDirector(only, compiled.director, 'fields')
    const span = [T, T + 12 * 3600]
    expect(JSON.stringify(b.activationsInRange(...span))).toBe(JSON.stringify(a.activationsInRange(...span)))
    expect(JSON.stringify(b.cutsInRange(...span))).toBe(JSON.stringify(a.cutsInRange(...span)))
    for (let t = span[0]; t < span[0] + 3 * 3600; t += 13) {
      for (const n of Object.keys(full)) {
        expect(b.intensityAt(n, t), `${n} intensity @${t}`).toBe(a.intensityAt(n, t))
        expect(b.presenceAt(n, t), `${n} presence @${t}`).toBe(a.presenceAt(n, t))
      }
    }
  })

  test('cached soundscapes play what fresh ones play, across edits', () => {
    const planCache = { chains: new Map(), rhythm: new Map() }
    const f = projectFiles()
    const saved = project()
    expect(windows(createSoundscape(saved, f, { planCache }))).toEqual(windows(createSoundscape(saved, f)))
    const before = planCache.chains.size

    // A sound-only edit to one layer: only that layer replans.
    const louder = project()
    louder.layers.drip.intensity[0].volume = 0.6
    expect(windows(createSoundscape(louder, f, { planCache }))).toEqual(windows(createSoundscape(louder, f)))
    const added = planCache.chains.size - before
    expect(added).toBeGreaterThan(0)
    expect([...planCache.chains.keys()].slice(before).every((k) => k.startsWith('drip:'))).toBe(true)

    // An edit the director reads (pickWeight) replans everything it touches.
    const picked = project()
    picked.layers.tick.pickWeight = 3
    expect(windows(createSoundscape(picked, f, { planCache }))).toEqual(windows(createSoundscape(picked, f)))

    // A new seed is a new plan.
    const other = project()
    other.config.seed = 'other'
    expect(windows(createSoundscape(other, f, { planCache }))).toEqual(windows(createSoundscape(other, f)))
  })

  test('a custom director needs a key', () => {
    const director = { intensityAt: () => 1, activationsInRange: () => [] }
    expect(() => createSoundscape(project(), projectFiles(), { director, planCache: { chains: new Map(), rhythm: new Map() } })).toThrow(/directorKey/)
  })
})
