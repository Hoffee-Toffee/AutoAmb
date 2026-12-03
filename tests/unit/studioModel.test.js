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
