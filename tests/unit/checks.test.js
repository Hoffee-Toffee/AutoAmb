/**
 * The Studio's own layer checks (studio/src/model/checks.ts): each fires on a
 * layer made to trip it, and none of the real Dead Space layers (which all
 * play) gets a warning.
 */
import { describe, test, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { layerChecks } from '../../studio/src/model/checks.ts'

const LAYERS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../projects/deadspace/layers')
const base = { sets: { a: { files: ['f/a1.ogg', 'f/a2.ogg'] }, b: { files: ['f/b1.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }] }
const info = (p, exists = true, movedTo = null) => ({ path: p, exists, movedTo, duration: 1, loudness: -20, copies: [] })
const msgs = (json, files) => layerChecks('x', json, files).map((c) => `${c.level}: ${c.message}`)

describe('layer checks', () => {
  test('real published layers: no warnings or errors', () => {
    for (const f of readdirSync(LAYERS)) {
      const json = JSON.parse(readFileSync(path.join(LAYERS, f), 'utf8'))
      if (json.status !== 'published') continue // unpublished layers are work in progress
      expect(layerChecks(f.slice(0, -5), json).filter((c) => c.level !== 'note'), f).toEqual([])
    }
  })

  test('a set with no files, and files moved or missing in the library', () => {
    expect(msgs({ ...base, sets: { ...base.sets, b: { files: [] } } })).toContain('warning: set b has no files')
    const files = { 'f/a1.ogg': info('f/a1.ogg', false, 'g/a1.ogg'), 'f/a2.ogg': info('f/a2.ogg'), 'f/b1.ogg': info('f/b1.ogg', false) }
    const m = msgs(base, files)
    expect(m.some((x) => x.startsWith('warning: set a: 1 file moved or renamed'))).toBe(true)
    expect(m).toContain('warning: set b: 1 file not found in the library (f/b1.ogg)')
    const fine = Object.fromEntries(['f/a1.ogg', 'f/a2.ogg', 'f/b1.ogg'].map((p) => [p, info(p)]))
    expect(msgs(base, fine).filter((x) => x.startsWith('warning'))).toEqual([])
  })

  test('a set never on', () => {
    const l = { ...base, intensity: [{ at: 0, volume: 1, spacing: 5, on: ['a'] }] }
    expect(msgs(l)).toContain('warning: set b is never on (no point turns it on)')
  })

  test('nothing on over a range', () => {
    const l = { ...base, intensity: [{ at: 0, spacing: 5, on: [] }, { at: 0.5, on: ['a', 'b'] }] }
    expect(msgs(l)).toContain('note: nothing plays from 0 to 0.5')
  })

  test('no spacing in start mode never plays', () => {
    const l = { ...base, intensity: [{ at: 0, volume: 1 }] }
    expect(msgs(l).some((m) => m.startsWith('warning: set a has no spacing'))).toBe(true)
    // Measured from the end, no spacing means back to back: fine.
    expect(msgs({ ...l, spacingFrom: 'end' }).some((m) => m.includes('no spacing'))).toBe(false)
  })

  test('settings an always-on layer ignores', () => {
    expect(msgs({ ...base, always: true, pickWeight: 2 })).toContain(
      'note: pickWeight is ignored here: it only matters for layers the director picks (this one is always on)',
    )
  })

  test('preset settings overridden', () => {
    const hb = JSON.parse(readFileSync(path.join(LAYERS, 'heartbeat.json'), 'utf8'))
    expect(layerChecks('heartbeat', hb).filter((c) => c.message.includes('overrides'))).toEqual([])
    expect(layerChecks('heartbeat', { ...hb, play: 'together' }).map((c) => c.message)).toContain("play overrides the heartbeat preset's own")
  })

  test("a set's own spacingFrom and crossfade are noted as ignored unless the sets play together; stems don't pitch", () => {
    const json = { ...base, sets: { ...base.sets, b: { files: ['f/b1.ogg'], spacingFrom: 'end', crossfade: 2, pitch: [0.9, 1] } } }
    expect(msgs(json).filter((m) => m.includes('ignored'))).toEqual([])
    const inTurn = msgs({ ...json, play: 'in-turn' })
    expect(inTurn).toContain('note: set b: its own spacingFrom is ignored here (only for sets that play together; these sets share one clock)')
    expect(inTurn).toContain('note: set b: its own crossfade is ignored here (only for sets that play together; these sets share one clock)')
    expect(msgs({ ...json, play: 'stems' })).toContain('note: set b: pitch is ignored (stems never change pitch, so they stay aligned)')
  })
})

describe('stem trims', () => {
  const stems = (own = {}) => ({
    play: 'stems',
    sets: Object.fromEntries(['core1', 'core2', 'buildup'].map((s) => [s, { files: [`m/${s}.ogg`], ...(own[s] ? { fileSettings: { [`m/${s}.ogg`]: own[s] } } : {}) }])),
  })
  const lengths = (d) => Object.fromEntries(Object.entries(d).map(([s, n]) => [`m/${s}.ogg`, { ...info(`m/${s}.ogg`), duration: n }]))
  test('trims at the end that leave the stems the same length are fine (every stem starts together each round)', () => {
    const json = stems({ core1: { trimEnd: 120.05 }, core2: { trimEnd: 120.06 }, buildup: { trimEnd: 130 } })
    expect(msgs(json, lengths({ core1: 240.1, core2: 240.1, buildup: 250.05 })).filter((m) => m.startsWith('warning'))).toEqual([])
  })
  test('a different trim at the start is a note (right only for an offset recording)', () => {
    expect(msgs(stems({ core2: { trimStart: 1.5 } }))).toContain('note: set core2: starts 1.50 s into its file, the others 0.00 s. Right only if its recording is offset by the difference')
  })
  test('a stem much shorter than the longest goes quiet before the piece repeats', () => {
    const m = msgs(stems({ core2: { trimEnd: 1.4 } }), lengths({ core1: 120, core2: 120, buildup: 120.1 }))
    expect(m).toContain('warning: set core2: 1.50 s shorter than the longest stem, so it goes quiet before the piece repeats')
    expect(m.filter((x) => x.includes('shorter'))).toHaveLength(1)
  })
  test('a stem up to 0.5% shorter is slowed to fit, so no warning', () => {
    const m = msgs(stems(), lengths({ core1: 120, core2: 119.6, buildup: 120 }))
    expect(m.filter((x) => x.includes('shorter'))).toHaveLength(0)
  })
})
