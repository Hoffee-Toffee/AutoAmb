/**
 * E14: every layer setting carries what the Studio's inspector needs, so a
 * new rule's controls appear from its schema block alone.
 */
import { test, expect } from 'vitest'
import schema from '../../src/project/schema/layer.schema.json' with { type: 'json' }

const LEVELS = ['core', 'more', 'expert']
const KINDS = ['oneshots', 'sequence', 'playlist', 'bed', 'stems', 'pulse']
const WHENS = ['director', 'always', 'cut']

test('every layer setting has a label, one line of help, a level and a section', () => {
  for (const [name, p] of Object.entries(schema.properties)) {
    expect(p['x-label'], name).toBeTruthy()
    expect(p['x-help'], name).toBeTruthy()
    expect(p['x-help'].length, `${name}: help should be one line`).toBeLessThanOrEqual(130)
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
