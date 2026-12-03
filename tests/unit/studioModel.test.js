/**
 * The new Studio's model code (studio/src/model, studio/src/state): the kind
 * table from STUDIO-SPEC.md section 3 against the real Dead Space layers, the
 * "plays with" rules, and the draft store's undo/redo.
 */
import { describe, test, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { kindOf, whenOf, playOrderOf, describeLayer } from '../../studio/src/model/kinds.ts'
import { playsWith } from '../../studio/src/model/rules.ts'
import { useDraft } from '../../studio/src/state/draft.ts'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIR = path.join(ROOT, 'projects/deadspace')
const layers = Object.fromEntries(
  readdirSync(path.join(DIR, 'layers'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(path.join(DIR, 'layers', f), 'utf8'))]),
)
const tags = JSON.parse(readFileSync(path.join(DIR, 'tags.json'), 'utf8'))

describe('kinds (spec section 3)', () => {
  test('every real layer maps as the spec table says', () => {
    const count = {}
    for (const l of Object.values(layers)) count[kindOf(l)] = (count[kindOf(l)] ?? 0) + 1
    expect(Object.keys(layers).length).toBe(56)
    expect(count).toEqual({ oneshots: 25, sequence: 2, playlist: 1, bed: 21, stems: 6, pulse: 1 })
    expect(kindOf(layers.breath)).toBe('sequence')
    expect(kindOf(layers.annc)).toBe('sequence')
    expect(kindOf(layers.guide_annc)).toBe('playlist')
    expect(kindOf(layers.room)).toBe('bed')
    expect(kindOf(layers.bg)).toBe('bed')
    expect(kindOf(layers.stinger)).toBe('oneshots')
    expect(kindOf(layers.computer)).toBe('oneshots')
  })

  test('when it plays, and play order', () => {
    expect(['bg', 'breath', 'heartbeat'].map((n) => whenOf(layers[n]))).toEqual(['always', 'always', 'always'])
    expect(whenOf(layers.stinger)).toBe('cut')
    expect(whenOf(layers.necro_hunter)).toBe('director')
    expect(playOrderOf(layers.breath)).toBe('pairs')
    expect(playOrderOf(layers.annc)).toBe('in-turn')
    expect(playOrderOf(layers.necro_hunter)).toBe('together')
    expect(playOrderOf(layers.space)).toBeNull()
    expect(describeLayer(layers.necro_hunter)).toBe('One-shots · sets together · picked by the director · tag necro')
  })
})

describe('plays with', () => {
  test('annc: speech limit shared with guide_annc and computer; never with music', () => {
    const r = playsWith('annc', layers, tags)
    expect(r.tags).toEqual([{ tag: 'speech', limit: 1, sharedWith: ['computer', 'guide_annc'] }])
    const music = r.excluded.find((x) => x.tag === 'music')
    expect(music.layers).toContain('mus_hunter')
    expect(music.layers.length).toBe(8)
  })

  test('a music layer is excluded from speech and vocal layers', () => {
    const r = playsWith('mus_hunter', layers, tags)
    expect(r.excluded.map((x) => x.tag).sort()).toEqual(['speech', 'vocal'])
  })
})

describe('draft store', () => {
  beforeEach(() => useDraft.getState().load({ 'layers/a.json': { volume: 1 }, 'tags.json': {} }))

  test('edits mark files dirty; undo and redo walk the history', () => {
    const d = useDraft.getState()
    d.edit('a: volume', (f) => { f['layers/a.json'].volume = 0.5 })
    expect(useDraft.getState().dirty()).toEqual(['layers/a.json'])
    useDraft.getState().undo()
    expect(useDraft.getState().draft['layers/a.json'].volume).toBe(1)
    expect(useDraft.getState().dirty()).toEqual([])
    useDraft.getState().redo()
    expect(useDraft.getState().draft['layers/a.json'].volume).toBe(0.5)
  })

  test('quick edits with the same label merge into one undo step', () => {
    const d = useDraft.getState()
    for (const v of [0.9, 0.8, 0.7]) d.edit('a: volume', (f) => { f['layers/a.json'].volume = v })
    expect(useDraft.getState().past.length).toBe(1)
    useDraft.getState().undo()
    expect(useDraft.getState().draft['layers/a.json'].volume).toBe(1)
  })

  test('saved files are never changed by edits', () => {
    useDraft.getState().edit('a: volume', (f) => { f['layers/a.json'].volume = 0.2 })
    expect(useDraft.getState().saved['layers/a.json'].volume).toBe(1)
  })
})

describe('inspector field plan (E14)', async () => {
  const { fieldsFor } = await import('../../studio/src/model/inspector.ts')
  const schema = JSON.parse(readFileSync(path.join(ROOT, 'src/project/schema/layer.schema.json'), 'utf8'))
  const all = (plan) => [...plan.core.flatMap((g) => g.keys), ...plan.more, ...plan.expert, ...plan.modulesOn, ...plan.modulesOff]

  test('a director-picked one-shot layer: turns and fade speed, spacing; no always-on settings', () => {
    const plan = fieldsFor(schema, layers.necro_hunter)
    const shown = all(plan)
    expect(shown).toEqual(expect.arrayContaining(['pickWeight', 'transition', 'spacing', 'jitter', 'position', 'play']))
    expect(shown).not.toContain('rhythm')
    expect(shown).not.toContain('epochCrossfade')
    expect(plan.modulesOff).toEqual(expect.arrayContaining(['burst', 'hold', 'wholeFiles']))
  })

  test('the heartbeat (pulse, always on): rhythm and beat split, no turns or fade speed', () => {
    const shown = all(fieldsFor(schema, layers.heartbeat))
    expect(shown).toEqual(expect.arrayContaining(['rhythm', 'systole']))
    expect(shown).not.toContain('pickWeight')
    expect(shown).not.toContain('transition')
    expect(shown).not.toContain('play')
  })

  test('a bed: no spacing or play order', () => {
    const shown = all(fieldsFor(schema, layers.space))
    expect(shown).not.toContain('spacing')
    expect(shown).not.toContain('play')
    expect(shown).toContain('volume')
  })

  test('annc: its behaviours show as cards (hold, whole files); breath shows pairs', () => {
    expect(fieldsFor(schema, layers.annc).modulesOn.sort()).toEqual(['hold', 'wholeFiles'])
    expect(all(fieldsFor(schema, layers.breath))).toContain('phases')
  })

  test('core settings come grouped in section order', () => {
    const sections = fieldsFor(schema, layers.necro_hunter).core.map((g) => g.section)
    expect(sections).toEqual(['Basics', 'Timing', 'Space', 'Level', 'When it plays'])
  })
})

describe('editing points as separate tracks', async () => {
  const { setKey, moveKey, setOnFrom } = await import('../../studio/src/model/points.ts')
  const pts = [{ at: 0, volume: 0.2, spacing: 25 }, { at: 0.8, volume: 0.3, sets: { regen: { spacing: 30 } } }]

  test('moving a volume key leaves the spacing key where it was', () => {
    const out = moveKey(pts, { field: 'volume' }, 0, 0.4)
    expect(out).toEqual([{ at: 0, spacing: 25 }, { at: 0.4, volume: 0.2 }, { at: 0.8, volume: 0.3, sets: { regen: { spacing: 30 } } }])
  })

  test('moving the only value off a point removes the point; landing on a point joins it', () => {
    const out = moveKey(pts, { set: 'regen', field: 'spacing' }, 0.8, 0)
    expect(out).toEqual([{ at: 0, volume: 0.2, spacing: 25, sets: { regen: { spacing: 30 } } }, { at: 0.8, volume: 0.3 }])
    const gone = moveKey([{ at: 1, volume: 0.5 }], { field: 'volume' }, 1, 1.5)
    expect(gone).toEqual([{ at: 1.5, volume: 0.5 }])
  })

  test('setting and clearing a key, clamped to 0-2 and rounded', () => {
    expect(setKey(pts, 2.4, { field: 'volume' }, 1)).toContainEqual({ at: 2, volume: 1 })
    expect(setKey(pts, 0.8, { set: 'regen', field: 'spacing' }, undefined)).toContainEqual({ at: 0.8, volume: 0.3 })
  })

  test('switching a set on from an intensity writes the full on list there', () => {
    const out = setOnFrom([{ at: 0, volume: 1, on: ['vox'] }], 1.4, 'roar', true, ['vox'], ['vox', 'regen', 'roar'])
    expect(out).toEqual([{ at: 0, volume: 1, on: ['vox'] }, { at: 1.4, on: ['vox', 'roar'] }])
  })
})

describe('edited layers still pass the save checks', async () => {
  const { moveKey, setKey, setOnFrom } = await import('../../studio/src/model/points.ts')
  const { checkLayer } = await import('../../src/project/load.js')
  test('necro_hunter after moving, adding and switching keys', () => {
    const l = structuredClone(layers.necro_hunter)
    let pts = moveKey(l.intensity, { field: 'volume' }, 1.4, 1.2)
    pts = setKey(pts, 0.5, { set: 'regen', field: 'spacing' }, 40)
    pts = setOnFrom(pts, 1.7, 'regen', true, ['vox', 'roar'], Object.keys(l.sets))
    expect(checkLayer({ ...l, intensity: pts }, tags)).toEqual([])
  })
})

describe('set actions', async () => {
  const S = await import('../../studio/src/model/sets.ts')
  const { checkLayer } = await import('../../src/project/load.js')
  const { compileLayer } = await import('../../src/project/compile.js')
  const { weightAt } = await import('../../src/utils/intensity.js')
  const onAt = (l) => (at) => Object.keys(l.sets).filter((s) => weightAt(compileLayer(l), s, at) > 0)
  const stinger = layers.stinger

  test('deleting the small stingers removes it from every point, and the layer still saves', () => {
    const l = S.deleteSet(stinger, 'small')
    expect(Object.keys(l.sets)).toEqual(['medium', 'large'])
    expect(l.intensity.every((p) => !p.on?.includes('small'))).toBe(true)
    expect(checkLayer(l, tags)).toEqual([])
  })

  test('rename carries through points', () => {
    const l = S.renameSet(layers.necro_hunter, 'regen', 'cough')
    expect(Object.keys(l.sets)).toEqual(['vox', 'cough', 'roar'])
    expect(l.intensity.some((p) => p.on?.includes('cough'))).toBe(true)
    expect(JSON.stringify(l)).not.toContain('"regen"')
  })

  test('split by files: the new set has exactly those files, the old one loses them, on-ranges copy', () => {
    const names = ['audio_pa_01_01.exa.ogg', 'audio_pa_01_01b.exa.ogg', 'audio_pa_02_04.exa.ogg']
    const l = S.splitSet(layers.annc, 'ship_pa', ['audio_pa_02_04.exa.ogg'], 'ship_pa_02')
    expect(S.membersOf(l.sets.ship_pa, names)).toEqual(names.slice(0, 2))
    expect(S.membersOf(l.sets.ship_pa_02, names)).toEqual(['audio_pa_02_04.exa.ogg'])
    expect(Object.keys(l.sets).indexOf('ship_pa_02')).toBe(Object.keys(l.sets).indexOf('ship_pa') + 1)
    expect(checkLayer(l, tags)).toEqual([])
  })

  test('merge joins patterns; reorder changes the order and the on lists follow', () => {
    const m = S.mergeSet(stinger, 'small', 'medium')
    expect(m.sets.medium.files.length).toBe(stinger.sets.medium.files.length + stinger.sets.small.files.length)
    const r = S.reorderSet(stinger, 'large', 0)
    expect(Object.keys(r.sets)).toEqual(['large', 'small', 'medium'])
  })

  test('add a breath pair: two sets, on in its range only, and breath still saves', () => {
    const b = layers.breath
    const l = S.addPair(b, 'strained', ['isac_vx_breathing_hlmt01_12.ogg'], { reuse: 'laboured_out' }, 1.0, 1.45, onAt(b))
    expect(Object.keys(l.sets)).toContain('strained_in')
    expect(l.sets.strained_out).toEqual(b.sets.laboured_out)
    const c = compileLayer(l)
    expect(weightAt(c, 'strained_in', 1.2)).toBe(1)
    expect(weightAt(c, 'strained_out', 1.2)).toBe(1)
    expect(weightAt(c, 'strained_in', 0.9)).toBe(0)
    expect(weightAt(c, 'strained_in', 1.5)).toBe(0)
    // the other pairs are as before
    for (const s of Object.keys(b.sets)) for (const at of [0, 0.7, 1.2, 1.7, 1.9]) expect(weightAt(c, s, at)).toBe(weightAt(compileLayer(b), s, at))
    expect(checkLayer(l, tags)).toEqual([])
  })
})
