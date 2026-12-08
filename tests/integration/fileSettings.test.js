/**
 * A file's own settings in its set (design-gap audit #1, intent 5): level,
 * pick weight, trims and fades, stored per set entry under
 * `sets.<name>.fileSettings` by path. Layers without them play exactly as
 * before.
 */
import { describe, test, expect } from 'vitest'
import { createSoundscape } from '../../src/engine/soundscape.js'
import { compileLayer, decompileLayer } from '../../src/project/compile.js'
import { checkLayer } from '../../src/project/load.js'
import * as S from '../../studio/src/model/sets.ts'
import { applyMoves, removeEverywhere } from '../../studio/src/model/library.ts'

const T = 1_764_000_000
const config = { audioDir: 'lib', chunkDuration: 15, scheduleGranularity: 0.01, frequencyUnit: 1, constantEpoch: 300 }
const NAMES = ['a.ogg', 'b.ogg', 'c.ogg', 'rare.ogg']

/** Loaded file data as the loader returns it, with per-file options keyed by name. */
const filesWith = (options) => ({
  validFiles: { main: [...NAMES] },
  playCounts: { main: {} },
  lastPlayedFiles: { main: null },
  durations: { main: [4, 4, 4, 4] },
  ...(options ? { options: { main: options } } : {}),
})

function played(json, options, { seconds = 3600, seed = 'file-settings' } = {}) {
  const layer = { ...compileLayer({ always: true, sets: { main: { files: NAMES } }, intensity: [{ at: 0, volume: 1, spacing: 6 }], ...json }), category: '' }
  const mc = { config: { ...config, seed }, director: {}, layers: { l: layer } }
  const director = { intensityAt: () => 1, activationsInRange: () => [] }
  const ss = createSoundscape(mc, { l: filesWith(options) }, { director })
  return ss.eventsInWindow(T, T + seconds, { includeEarlier: false }).sort((a, b) => a.start - b.start)
}
const share = (evs, name) => evs.filter((e) => e.filename === name).length / evs.length

describe('compile', () => {
  const json = { sets: { main: { files: ['x/a.ogg', 'x/b.ogg'], fileSettings: { 'x/b.ogg': { volume: 0.63, weight: 0.05, trimEnd: 0.4, fadeOut: 0.2 } } } }, intensity: [{ at: 0, spacing: 5 }] }

  test('settings go to the engine by set and path, and back', () => {
    const c = compileLayer(json)
    expect(c.fileSettings).toEqual({ main: { 'x/b.ogg': { volume: 0.63, weight: 0.05, trimEnd: 0.4, fadeOut: 0.2 } } })
    expect(decompileLayer(c).sets.main.fileSettings).toEqual(json.sets.main.fileSettings)
  })

  test('the schema takes them, and refuses unknown fields', () => {
    expect(checkLayer(json, {})).toEqual([])
    const bad = structuredClone(json)
    bad.sets.main.fileSettings['x/b.ogg'].loud = 2
    expect(checkLayer(bad, {}).length).toBeGreaterThan(0)
  })

  test('a layer without them compiles as before', () => {
    expect(compileLayer({ sets: { main: { files: ['x/a.ogg'] } }, intensity: [{ at: 0, spacing: 5 }] }).fileSettings).toBeUndefined()
  })
})

describe('in the engine', () => {
  test('no per-file settings: the same sounds as before (no extra random draws)', () => {
    for (const fileOrder of ['weighted', 'shuffle']) {
      const plain = played({ fileOrder }, undefined).map((e) => [e.start, e.filename, e.duration])
      const empty = played({ fileOrder }, { 'a.ogg': { fadeIn: 0.1 } }).map((e) => [e.start, e.filename, e.duration])
      expect(empty).toEqual(plain)
    }
  })

  test.each(['weighted', 'shuffle'])('a rare file (weight 0.05) is picked about 1 in 20 as often (%s)', (fileOrder) => {
    const evs = played({ fileOrder }, { 'rare.ogg': { weight: 0.05 } }, { seconds: 6 * 3600 })
    expect(evs.length).toBeGreaterThan(2000)
    const rare = share(evs, 'rare.ogg')
    const common = share(evs, 'a.ogg')
    expect(rare).toBeGreaterThan(0)
    expect(rare / common).toBeGreaterThan(1 / 40)
    expect(rare / common).toBeLessThan(1 / 10)
  })

  test('weight 0: never picked; weight 2: about twice as often', () => {
    const evs = played({ fileOrder: 'shuffle' }, { 'rare.ogg': { weight: 0 }, 'b.ogg': { weight: 2 } }, { seconds: 2 * 3600 })
    expect(share(evs, 'rare.ogg')).toBe(0)
    expect(share(evs, 'b.ogg') / share(evs, 'a.ogg')).toBeCloseTo(2, 0)
  })

  test('trims: the sound starts trimStart in and is shorter by both trims', () => {
    const evs = played({}, { 'a.ogg': { trimStart: 0.5, trimEnd: 1 } }, { seconds: 300 })
    const a = evs.filter((e) => e.filename === 'a.ogg')
    expect(a.length).toBeGreaterThan(0)
    for (const e of a) {
      expect(e.fileOffset).toBe(0.5)
      expect(e.duration).toBeCloseTo(2.5, 6)
    }
    expect(evs.filter((e) => e.filename !== 'a.ogg').every((e) => e.fileOffset === undefined && e.duration === 4)).toBe(true)
  })

  test("a file's level multiplies its sound, and its fades win over the layer's", () => {
    const evs = played({ fadeIn: 1, fadeOut: 1 }, { 'b.ogg': { volume: 0.5, fadeOut: 0.2 } }, { seconds: 300 })
    const b = evs.find((e) => e.filename === 'b.ogg')
    const a = evs.find((e) => e.filename === 'a.ogg')
    expect(b.startVolume).toBeCloseTo(a.startVolume * 0.5, 6)
    expect(b.fadeOut).toBe(0.2)
    expect(b.fadeIn).toBe(1)
    expect(a.fadeOut).toBe(1)
  })

  test("a trimmed long bed joined part-way (startAt anywhere) starts at the join plus the trim", () => {
    const layer = { ...compileLayer({ always: true, startAt: 'anywhere', hold: 'file', spacingFrom: 'end', sets: { main: { files: ['long.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 0 }] }), category: '' }
    const files = (o) => ({ validFiles: { main: ['long.ogg'] }, playCounts: { main: {} }, lastPlayedFiles: { main: null }, durations: { main: [500] }, ...(o ? { options: { main: { 'long.ogg': o } } } : {}) })
    const run = (o) => {
      const ss = createSoundscape({ config: { ...config, seed: 'trim-join' }, director: {}, layers: { l: layer } }, { l: files(o) }, { director: { intensityAt: () => 1, activationsInRange: () => [] } })
      return ss.eventsInWindow(T, T + 300, { includeEarlier: false }).sort((a, b) => a.start - b.start)[0]
    }
    const trimmed = run({ trimStart: 20 })
    expect(trimmed.fileOffset).toBeGreaterThanOrEqual(20)
    expect(trimmed.fileOffset - 20 + trimmed.duration).toBeLessThanOrEqual(480 + 1e-6)
  })
})

describe('Studio editing', () => {
  const layer = { sets: { a: { files: ['x/1.ogg', 'x/2.ogg'], fileSettings: { 'x/2.ogg': { weight: 0.1 } } }, b: { files: ['x/3.ogg'] } }, intensity: [{ at: 0, spacing: 5 }] }

  test('set and clear a value; the map goes when empty', () => {
    let l = S.setFileSetting(layer, 'a', 'x/1.ogg', 'volume', 0.5)
    expect(l.sets.a.fileSettings['x/1.ogg']).toEqual({ volume: 0.5 })
    l = S.setFileSetting(l, 'a', 'x/1.ogg', 'volume', undefined)
    l = S.setFileSetting(l, 'a', 'x/2.ogg', 'weight', undefined)
    expect(l.sets.a.fileSettings).toBeUndefined()
  })

  test('removing a file drops its settings; moving it takes them along', () => {
    expect(S.removeFiles(layer, 'a', ['x/2.ogg']).sets.a.fileSettings).toBeUndefined()
    const moved = S.moveFiles(layer, 'a', 'b', ['x/2.ogg'])
    expect(moved.sets.a.fileSettings).toBeUndefined()
    expect(moved.sets.b.fileSettings).toEqual({ 'x/2.ogg': { weight: 0.1 } })
    expect(S.mergeSet(layer, 'a', 'b').sets.b.fileSettings).toEqual({ 'x/2.ogg': { weight: 0.1 } })
    const [, other] = S.moveToLayer(layer, 'a', { sets: { c: { files: [] } } }, 'c', ['x/2.ogg'])
    expect(other.sets.c.fileSettings).toEqual({ 'x/2.ogg': { weight: 0.1 } })
  })

  test('library moves re-key them; rejects drop them', () => {
    const draft = { 'layers/l.json': structuredClone(layer) }
    applyMoves(draft, { 'x/2.ogg': 'y/2.ogg' })
    expect(draft['layers/l.json'].sets.a.fileSettings).toEqual({ 'y/2.ogg': { weight: 0.1 } })
    removeEverywhere(draft, ['y/2.ogg'])
    expect(draft['layers/l.json'].sets.a.fileSettings).toBeUndefined()
  })
})
