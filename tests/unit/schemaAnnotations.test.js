/**
 * E14: every layer setting carries what the Studio's inspector needs, so a
 * new rule's controls appear from its schema block alone.
 */
import { test, expect } from 'vitest'
import schema from '../../src/project/schema/layer.schema.json' with { type: 'json' }

const LEVELS = ['core', 'more', 'expert']
const KINDS = ['oneshots', 'sequence', 'playlist', 'bed', 'stems', 'pulse']
const WHENS = ['director', 'always', 'cut']

test('every layer setting has a label, help (unless its label is enough), a level and a section', () => {
  for (const [name, p] of Object.entries(schema.properties)) {
    expect(p['x-label'], name).toBeTruthy()
    // Help is one line, or one line per option (shown for the chosen one); a few
    // settings need none (their label says enough: notes, tags, volume, fades).
    const LABEL_ENOUGH = ['notes', 'tags', 'volume', 'fadeIn', 'fadeOut']
    if (p['x-options']) for (const [o, h] of Object.entries(p['x-options'])) expect(String(h).length, `${name}.${o}`).toBeLessThanOrEqual(130)
    else if (!LABEL_ENOUGH.includes(name)) expect(p['x-help'], name).toBeTruthy()
    if (p['x-help']) expect(p['x-help'].length, `${name}: help should be one line`).toBeLessThanOrEqual(130)
    if (p['x-options'] && p.enum) expect(Object.keys(p['x-options']).sort(), name).toEqual([...p.enum].sort())
    expect(LEVELS, name).toContain(p['x-level'])
    expect(p['x-section'], name).toBeTruthy()
  }
})

test('show-when conditions name real kinds and when-it-plays values', () => {
  for (const [name, p] of Object.entries(schema.properties)) {
    const w = p['x-when']
    if (!w) continue
    for (const k of w.kind ?? []) expect(KINDS, name).toContain(k)
    for (const k of w.when ?? []) expect(WHENS, name).toContain(k)
  }
})
