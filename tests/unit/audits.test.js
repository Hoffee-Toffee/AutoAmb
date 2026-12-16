/**
 * Audits (AUDIT-SPEC.md): fingerprints reset only the audits a change
 * affects, and every layer setting is placed (so a new one can't slip past).
 */
import { test, expect, describe } from 'vitest'
import schema from '../../src/project/schema/layer.schema.json' with { type: 'json' }
import projectSchema from '../../src/project/schema/project.schema.json' with { type: 'json' }
import {
  FIELDS, KIND_IDS, auditInputs, auditHash, auditStatus, layerAudits, auditGaps, recordAudit, kindsFor, diffInputs, describeChange,
} from '../../src/project/audits.js'

const setProps = schema.properties.sets.additionalProperties.properties
const pointProps = schema.properties.intensity.items.properties
const pointSetProps = schema.definitions.setValues.properties
const fileProps = schema.definitions.fileSettings.properties

describe('every setting is placed', () => {
  const cases = [
    ['layer', schema.properties],
    ['set', setProps],
    ['point', pointProps],
    ['pointSet', pointSetProps],
    ['file', fileProps],
  ]
  for (const [table, props] of cases) {
    test(`${table} fields`, () => {
      const missing = Object.keys(props).filter((f) => !(f in FIELDS[table]))
      expect(missing, `add these to FIELDS.${table} in src/project/audits.js (with the kinds they affect, or [])`).toEqual([])
      for (const [f, kinds] of Object.entries(FIELDS[table])) for (const k of kinds) expect(KIND_IDS, `${table}.${f}`).toContain(k)
    })
  }
  test('project paths exist in the project schema', () => {
    for (const p of Object.keys(FIELDS.project)) {
      const [top, sub] = p.split('.')
      expect(projectSchema.properties[top], p).toBeTruthy()
      if (sub && projectSchema.properties[top].properties) expect(projectSchema.properties[top].properties[sub], p).toBeTruthy()
    }
  })
})

const layer = () => ({
  status: 'published',
  tags: ['whisper'],
  volume: 1,
  fadeOut: 0.15,
  sets: {
    soft: { files: ['sfx/a.ogg', 'sfx/b.ogg'], spacing: 12 },
    close: { files: ['sfx/c.ogg'], volume: 0.8 },
  },
  intensity: [
    { at: 0, volume: 0.25, sets: { soft: { spacing: 12 } } },
    { at: 2, volume: 0.6, sets: { soft: { spacing: 4 } } },
  ],
})
const ctx = { project: { render: { masterVolume: 0.6, normalize: 'layer' }, director: { transitions: { fast: [4, 15] } } }, fileIds: { 'sfx/a.ogg': 'aa', 'sfx/b.ogg': 'bb', 'sfx/c.ogg': 'cc' } }
const hashes = (l, c = ctx) => Object.fromEntries(KIND_IDS.map((k) => [k, auditHash(auditInputs(k, l, c))]))
const changedKinds = (mutate, c2) => {
  const a = hashes(layer())
  const l = layer()
  mutate(l)
  const b = hashes(l, c2 ?? ctx)
  return KIND_IDS.filter((k) => a[k] !== b[k])
}

describe('a change resets only what it affects', () => {
  test('fadeOut: ends only', () => expect(changedKinds((l) => (l.fadeOut = 0.3))).toEqual(['ends']))
  test('volume: level only', () => expect(changedKinds((l) => (l.volume = 0.5))).toEqual(['level']))
  test('a point spacing: across energy only', () => expect(changedKinds((l) => (l.intensity[1].sets.soft.spacing = 6))).toEqual(['energy']))
  test('a point volume: level and across energy', () => expect(changedKinds((l) => (l.intensity[0].volume = 0.3))).toEqual(['level', 'energy']))
  test('transition: coming and going only', () => expect(changedKinds((l) => (l.transition = 'slow'))).toEqual(['comings']))
  test('tags, notes, pick weight, status: nothing', () =>
    expect(changedKinds((l) => { l.tags = ['vocal']; l.notes = 'x'; l.pickWeight = 0.2; l.status = 'unpublished' })).toEqual([]))
  test('a set crossfade: joins only', () => expect(changedKinds((l) => (l.sets.soft.crossfade = 'auto'))).toEqual(['joins']))
  test("a file's own fade-out: ends and joins", () =>
    expect(changedKinds((l) => (l.sets.soft.fileSettings = { 'sfx/a.ogg': { fadeOut: 0.2 } }))).toEqual(['ends', 'joins']))
  test('a file changed on disk: every audit that plays files', () =>
    expect(changedKinds(() => {}, { ...ctx, fileIds: { ...ctx.fileIds, 'sfx/b.ogg': 'b2' } })).toEqual(['level', 'evenness', 'ends', 'joins', 'energy']))
  test('master volume: level only', () =>
    expect(changedKinds(() => {}, { ...ctx, project: { ...ctx.project, render: { ...ctx.project.render, masterVolume: 0.7 } } })).toEqual(['level']))
  test('key order does not matter', () => {
    const l = layer()
    const r = { intensity: l.intensity, sets: { close: l.sets.close, soft: l.sets.soft }, fadeOut: l.fadeOut, volume: l.volume, tags: l.tags, status: l.status }
    expect(hashes(r)).toEqual(hashes(l))
  })
})

describe('which audits a layer has', () => {
  test('joins only where a file loops into itself', () => {
    expect(kindsFor({ ...layer(), always: true })).not.toContain('joins')
    expect(kindsFor(layer())).not.toContain('joins')
    expect(kindsFor({ ...layer(), playlist: true })).not.toContain('joins')
    expect(kindsFor({ ...layer(), hold: 'set' })).not.toContain('joins')
    expect(kindsFor({ ...layer(), sets: { a: { files: [], spacing: 0 } } })).toContain('joins')
    expect(kindsFor({ ...layer(), hold: 'file' })).toContain('joins')
    expect(kindsFor({ ...layer(), preset: 'stems' })).toContain('joins')
    expect(kindsFor({ ...layer(), sets: { a: { files: [], crossfade: 3 } } })).toContain('joins')
  })
  test('always-on layers never come and go; triggers have no Across energy', () => {
    expect(kindsFor({ ...layer(), always: true })).not.toContain('comings')
    expect(kindsFor({ ...layer(), trigger: 'cut' })).not.toContain('energy')
  })
})

describe('states', () => {
  test('passed stays passed until a dependency changes, then says what changed', () => {
    let audits = recordAudit({}, 'whispers', 'ends', layer(), ctx, { state: 'passed', at: 't0' })
    expect(auditStatus('ends', layer(), ctx, audits.layers.whispers.ends).state).toBe('passed')
    // an unrelated change keeps it
    expect(auditStatus('ends', { ...layer(), volume: 0.2 }, ctx, audits.layers.whispers.ends).state).toBe('passed')
    const s = auditStatus('ends', { ...layer(), fadeOut: 0.3 }, ctx, audits.layers.whispers.ends)
    expect(s.state).toBe('changed')
    expect(s.changes).toEqual(['layer.fadeOut 0.15 → 0.3'])
  })
  test('a flag blocks passing until fixed or won\'t-fix with a reason', () => {
    let a = recordAudit({}, 'w', 'ends', layer(), ctx, { flag: { add: { note: 'click', set: 'soft', file: 'sfx/a.ogg' } } })
    expect(auditStatus('ends', layer(), ctx, a.layers.w.ends).state).toBe('flagged')
    expect(() => recordAudit(a, 'w', 'ends', layer(), ctx, { state: 'passed' })).toThrow(/open flags/)
    expect(() => recordAudit(a, 'w', 'ends', layer(), ctx, { flag: { resolve: 0, as: 'wont-fix' } })).toThrow(/reason/)
    a = recordAudit(a, 'w', 'ends', layer(), ctx, { flag: { resolve: 0, as: 'wont-fix', reason: 'in the recording' } })
    a = recordAudit(a, 'w', 'ends', layer(), ctx, { state: 'passed' })
    expect(auditStatus('ends', layer(), ctx, a.layers.w.ends).state).toBe('passed')
  })
  test('a new flag reopens a passed audit', () => {
    let a = recordAudit({}, 'w', 'ends', layer(), ctx, { state: 'passed' })
    a = recordAudit(a, 'w', 'ends', layer(), ctx, { flag: { add: { note: 'heard a click' } } })
    expect(auditStatus('ends', layer(), ctx, a.layers.w.ends).state).toBe('flagged')
  })
  test('waiving needs a reason and also goes stale on change', () => {
    expect(() => recordAudit({}, 'w', 'level', layer(), ctx, { state: 'waived' })).toThrow(/reason/)
    const a = recordAudit({}, 'w', 'level', layer(), ctx, { state: 'waived', reason: 'temporary layer' })
    expect(auditStatus('level', layer(), ctx, a.layers.w.level).state).toBe('waived')
    expect(auditStatus('level', { ...layer(), volume: 2 }, ctx, a.layers.w.level).state).toBe('changed')
  })
  test('gaps: what is not passed, per layer', () => {
    const a = recordAudit({}, 'w', 'ends', layer(), ctx, { state: 'passed' })
    const gaps = auditGaps({ w: layer() }, ctx, a)
    expect(gaps.w.map((g) => g.kind)).toEqual(kindsFor(layer()).filter((k) => k !== 'ends'))
    expect(layerAudits('w', layer(), ctx, a).find((x) => x.kind === 'ends').state).toBe('passed')
  })
  test('describing changes', () => {
    const d = diffInputs({ engine: 1, files: { 'a.ogg': 'x' } }, { engine: 2, files: { 'a.ogg': 'y', 'b.ogg': 'z' } }).map(describeChange)
    expect(d).toEqual(['engine changed (1 → 2)', 'a.ogg: file changed on disk', 'b.ogg: added'])
  })
})

describe("a file's fixes and own settings count toward its audits", () => {
  test('files without them keep their fingerprints', () => {
    expect(hashes(layer(), { ...ctx, fixes: {}, fileSettings: {} })).toEqual(hashes(layer()))
    // a file no layer set lists changes nothing either
    expect(hashes(layer(), { ...ctx, fixes: { 'other.ogg': [{ type: 'declick' }] } })).toEqual(hashes(layer()))
  })
  test('a fix resets the file kinds; an own fade only those a fade touches', () => {
    const a = hashes(layer())
    const fixed = hashes(layer(), { ...ctx, fixes: { 'sfx/a.ogg': [{ type: 'repair', start: 1, end: 2 }] } })
    const changed = KIND_IDS.filter((k) => a[k] !== fixed[k])
    expect(changed).toEqual(expect.arrayContaining(['level', 'evenness', 'ends']))
    expect(changed).not.toContain('comings')
    const faded = hashes(layer(), { ...ctx, fileSettings: { 'sfx/b.ogg': { fadeOut: 0.5 } } })
    const changed2 = KIND_IDS.filter((k) => a[k] !== faded[k])
    expect(changed2).toContain('ends')
    expect(changed2).not.toContain('level')
  })
})
