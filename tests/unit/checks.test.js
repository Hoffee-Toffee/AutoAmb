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
const base = { folder: 'f', sets: { a: { files: ['a.*'] }, b: { files: ['b.*'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }] }
const msgs = (json, files) => layerChecks('x', json, files).map((c) => `${c.level}: ${c.message}`)

describe('layer checks', () => {
  test('real layers: no warnings or errors', () => {
    for (const f of readdirSync(LAYERS)) {
      const json = JSON.parse(readFileSync(path.join(LAYERS, f), 'utf8'))
      expect(layerChecks(f.slice(0, -5), json).filter((c) => c.level !== 'note'), f).toEqual([])
    }
  })

  test('a set matching no files', () => {
    expect(msgs(base, ['a1.ogg', 'a2.ogg'])).toContain('warning: set b matches no files in f')
    expect(msgs(base, ['a1.ogg', 'b1.ogg']).filter((m) => m.includes('matches no files'))).toEqual([])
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
})
