/**
 * The Studio server's playback additions (audit 2026-12-04, items 3.2 / 3.6):
 * /api/preview-levels (the level a file plays at in its layer) and solo
 * chunks / events for some of a layer's sets only (a stem alone).
 * Runs on a copy of projects/deadspace (see helpers/studioServer.js).
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import path from 'path'
import { REPO } from '../../src/project/load.js'
import { copyProject, startStudio, removeCopy } from '../helpers/studioServer.js'

const SRC = path.join(REPO, 'projects/deadspace')
let dir
let studio

beforeAll(async () => {
  dir = copyProject(SRC)
  studio = await startStudio(dir)
}, 60_000)

afterAll(async () => {
  await studio?.stop()
  if (dir) removeCopy(dir)
})

describe('studio server: preview levels', () => {
  test("each set's files with their normalisation gain, the set's volume and the master", async () => {
    const r = await studio.post('/api/preview-levels', { version: 'saved', layer: 'drip' })
    expect(r.status).toBe(200)
    expect(r.data.master).toBeGreaterThan(0)
    const sets = Object.values(r.data.sets)
    expect(sets.length).toBeGreaterThan(0)
    for (const s of sets) {
      expect(s.volume).toBeGreaterThanOrEqual(0)
      for (const g of Object.values(s.files)) {
        // normalize.js caps gains at +12 / -24 dB.
        expect(g).toBeGreaterThanOrEqual(10 ** (-24 / 20) - 1e-4)
        expect(g).toBeLessThanOrEqual(10 ** (12 / 20) + 1e-4)
      }
    }
  }, 60_000)

  test('an unknown layer is 404', async () => {
    const r = await studio.post('/api/preview-levels', { version: 'saved', layer: 'nope' })
    expect(r.status).toBe(404)
  })
})

describe('studio server: a solo shape for some sets only', () => {
  test('events with `sets` are those of the whole layer in those sets', async () => {
    const what = { mode: 'solo', layer: 'drip', keys: [[0, 1]] }
    const all = await studio.post('/api/events', { version: 'saved', what, from: 0, to: 120 })
    expect(all.status).toBe(200)
    const sets = [...new Set(all.data.map((e) => e.set))]
    expect(sets.length).toBeGreaterThan(0)
    const one = sets[0]
    const some = await studio.post('/api/events', { version: 'saved', what: { ...what, sets: [one] }, from: 0, to: 120 })
    expect(some.status).toBe(200)
    expect(some.data).toEqual(all.data.filter((e) => e.set === one))
  }, 60_000)

  test('a chunk with `sets` renders', async () => {
    const what = { mode: 'solo', layer: 'drip', keys: [[0, 1]], sets: ['__none__'] }
    const r = await studio.post('/api/chunk', { version: 'saved', what, from: 0, seconds: 1 })
    expect(r.status).toBe(200)
    expect(r.headers.get('X-Events')).toBe('0')
  }, 60_000)
})
