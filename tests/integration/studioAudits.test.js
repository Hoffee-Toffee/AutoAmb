/**
 * Audits through the Studio server (AUDIT-SPEC.md): recorded against the
 * saved layer, reset only by changes they depend on, and checked before a
 * pack is built. Runs over a temporary copy of projects/deadspace.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { REPO } from '../../src/project/load.js'
import { copyProject, startStudio, removeCopy } from '../helpers/studioServer.js'

const SRC = path.join(REPO, 'projects/deadspace')
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'))

let dir
let studio
const layerPath = () => path.join(dir, 'layers/drip.json')
const save = async (json) => {
  const base = readJson(layerPath())
  const r = await studio.post('/api/save', { files: { 'layers/drip.json': json }, base: { 'layers/drip.json': base }, note: 'test' })
  expect(r.data.saved, JSON.stringify(r.data)).toBe(true)
}
const dripAudits = async () => (await studio.get('/api/audits')).data.layers.drip
const stateOf = (list, kind) => list.find((a) => a.kind === kind)

beforeAll(async () => {
  dir = copyProject(SRC)
  studio = await startStudio(dir)
}, 120_000)

afterAll(async () => {
  await studio?.stop()
  if (dir) removeCopy(dir)
})

describe('studio server: audits', () => {
  test('every applicable audit starts not done', async () => {
    const r = await studio.get('/api/audits')
    expect(r.status).toBe(200)
    expect(r.data.kinds.map((k) => k.id)).toContain('ends')
    for (const a of r.data.layers.drip) expect(a.state).toBe('todo')
    expect(r.data.layers.drip[0].inputs).toBeUndefined() // kept server-side only
  })

  test('a pass stays through unrelated changes and resets on related ones', async () => {
    const r = await studio.post('/api/audits/record', { layer: 'drip', kind: 'ends', state: 'passed', note: 'fine' })
    expect(r.status).toBe(200)
    expect(r.data.state).toBe('passed')
    expect(existsSync(path.join(dir, 'audits.json'))).toBe(true)

    const drip = readJson(layerPath())
    await save({ ...drip, notes: 'a note only' })
    expect(stateOf(await dripAudits(), 'ends').state).toBe('passed')

    await save({ ...readJson(layerPath()), fadeOut: 0.42 })
    const ends = stateOf(await dripAudits(), 'ends')
    expect(ends.state).toBe('changed')
    expect(ends.changes.join(' ')).toContain('fadeOut')
  })

  test('flags block a pass until resolved', async () => {
    await studio.post('/api/audits/record', { layer: 'drip', kind: 'evenness', flag: { add: { note: 'one drip too loud', set: Object.keys(readJson(layerPath()).sets)[0] } } })
    const blocked = await studio.post('/api/audits/record', { layer: 'drip', kind: 'evenness', state: 'passed' })
    expect(blocked.status).toBe(400)
    expect(blocked.data.error).toMatch(/open flags/)
    await studio.post('/api/audits/record', { layer: 'drip', kind: 'evenness', flag: { resolve: 0, as: 'fixed' } })
    const ok = await studio.post('/api/audits/record', { layer: 'drip', kind: 'evenness', state: 'passed' })
    expect(ok.data.state).toBe('passed')
  })

  test('gaps for a draft include unsaved changes', async () => {
    const draft = { ...readJson(layerPath()), volume: 0.123 }
    await studio.post('/api/audits/record', { layer: 'drip', kind: 'level', state: 'passed' })
    const saved = await studio.post('/api/audits/gaps', { layers: ['drip'] })
    expect((saved.data.gaps.drip ?? []).map((g) => g.kind)).not.toContain('level')
    const withDraft = await studio.post('/api/audits/gaps', { layers: ['drip'], files: { 'layers/drip.json': draft } })
    expect(withDraft.data.gaps.drip.map((g) => g.kind)).toContain('level')
  })

  test('building a pack with audits not passed is refused, listing them', async () => {
    const r = await studio.post('/api/packs/build', { name: 'audit-test' })
    expect(r.status).toBe(409)
    expect(r.data.audits.action).toBe('pack')
    expect(Object.keys(r.data.audits.gaps).length).toBeGreaterThan(0)
  })

  test('a waiver needs a reason and is kept', async () => {
    expect((await studio.post('/api/audits/waive', { action: 'publish', layers: { drip: ['level'] } })).status).toBe(400)
    const r = await studio.post('/api/audits/waive', { action: 'publish', layers: { drip: ['level'] }, reason: 'testing' })
    expect(r.data.ok).toBe(true)
    expect(readJson(path.join(dir, 'audits.json')).waivers.at(-1).reason).toBe('testing')
  })
})
