/**
 * The Studio server's playback additions (audit 2026-12-04, items 3.2 / 3.6):
 * /api/preview-levels (the level a file plays at in its layer) and solo
 * chunks / events for some of a layer's sets only (a stem alone).
 * Runs on a copy of projects/deadspace (see helpers/studioServer.js).
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { writeFileSync } from 'fs'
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

describe('studio server: a stems layer with stages, alone', () => {
  // Played alone, its stages follow the drawn shape: intensity 0 for the first minute, then 1.5. The first
  // stage's set plays first, then only the second's, never both in one round.
  test('plays one stage at a time, in order', async () => {
    const layer = {
      status: 'published',
      preset: 'stems',
      sets: { a: { files: ['drp/water_drips_00.ogg'] }, b: { files: ['drp/water_drips_01.ogg'] } },
      stages: [
        { at: 0, sets: { a: { volume: 1 }, b: { volume: 0 } } },
        { at: 1, sets: { a: { volume: 0 }, b: { volume: 1 } } },
      ],
    }
    writeFileSync(path.join(dir, 'layers', 'stage_check.json'), JSON.stringify(layer, null, 2))
    const r = await studio.post('/api/events', { version: 'saved', what: { mode: 'solo', layer: 'stage_check', keys: [[0, 0], [60, 0], [60.5, 1.5]] }, from: 0, to: 120 })
    expect(r.status).toBe(200)
    const rounds = new Map()
    for (const e of r.data) rounds.set(e.start.toFixed(2), [...(rounds.get(e.start.toFixed(2)) ?? []), e.set])
    const order = [...rounds.values()]
    expect(order.length).toBeGreaterThan(2)
    for (const sets of order) expect(new Set(sets).size).toBe(1)
    const seq = order.map((s) => s[0])
    expect(seq[0]).toBe('a')
    expect(seq.at(-1)).toBe('b')
    expect(seq.indexOf('b')).toBe(seq.lastIndexOf('a') + 1)
  }, 60_000)
})

describe('studio server: split points', () => {
  const file = 'mus/117. Leviathan Stage 01.mp3'
  test('suggestions: bars in order on the beat grid, section changes on bar lines, quiet stretches', async () => {
    const r = await studio.get('/api/points/suggest?path=' + encodeURIComponent(file))
    expect(r.status).toBe(200)
    const { bars, sections, quiet, bpm, duration } = r.data
    expect(duration).toBeGreaterThan(50)
    expect(bpm).toBeGreaterThan(50)
    expect(bars.length).toBeGreaterThan(10)
    for (let i = 1; i < bars.length; i++) expect(bars[i]).toBeGreaterThan(bars[i - 1])
    for (const s of sections) expect(bars).toContain(s)
    expect(Array.isArray(quiet)).toBe(true)
  }, 120_000)

  test('a join: a WAV with the join where file a reaches its point', async () => {
    const q = `a=${encodeURIComponent(file)}&at=20&b=${encodeURIComponent('mus/118. Leviathan Stage 02.mp3')}&from=0&crossfade=0.5&before=4&after=3`
    const r = await studio.get('/api/points/join?' + q)
    expect(r.status).toBe(200)
    expect(r.headers.get('X-Join')).toBe('4.25')
  }, 120_000)
})
