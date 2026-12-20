/**
 * Audit reels and automatic checks through the Studio server (AUDIT-SPEC.md
 * §1): a layer's warnings, each audit's clips (warned ones first), clips
 * rendered through the engine and cached, and the Level reference per tag,
 * which never touches a fingerprint. Runs over a temporary copy of
 * projects/deadspace; the clips are real FFmpeg renders.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { REPO } from '../../src/project/load.js'
import { copyProject, startStudio, removeCopy, cacheReason } from '../helpers/studioServer.js'
import { hasFfmpeg, durationOf, levelDb } from '../helpers/audioProbe.js'

const SRC = path.join(REPO, 'projects/deadspace')
let dir
let studio
const q = (o) => new URLSearchParams(o).toString()

beforeAll(async () => {
  dir = copyProject(SRC)
  studio = await startStudio(dir)
}, 120_000)

afterAll(async () => {
  await studio?.stop()
  if (dir) removeCopy(dir)
})

/** Fetch a clip's audio to a temp file. */
async function clipFile(layer, kind, id) {
  const r = await studio.get(`/api/audits/clip?${q({ layer, kind, id })}`)
  expect(r.status, JSON.stringify(r.data)).toBe(200)
  expect(r.data.url).toMatch(/^\/renders\/audits\/[0-9a-f]+\.(wav|flac)$/)
  const audio = await fetch(studio.base + r.data.url)
  expect(audio.status).toBe(200)
  const file = path.join(os.tmpdir(), `autoamb-clip-${process.pid}-${path.basename(r.data.url)}`)
  writeFileSync(file, Buffer.from(await audio.arrayBuffer()))
  return { file, ...r.data }
}

// Without the measurement cache the reels measure the library first (many minutes): skipped, saying why.
const uncached = cacheReason(path.join(REPO, 'projects/deadspace'))
if (uncached) console.warn(`studioReels skipped: ${uncached}`)

describe.skipIf(!hasFfmpeg || uncached)('studio server: audit reels and checks', () => {
  test('a layer\'s checks: warnings tied to clips, its level per energy, its tag\'s median and reference', async () => {
    const r = await studio.get('/api/audits/checks?layer=necro_swarm')
    expect(r.status).toBe(200)
    expect(r.data.levels).toHaveLength(3)
    expect(r.data.level.tag).toBe('necro')
    expect(r.data.level.reference).toBeTruthy()
    expect(r.data.level.candidates.map((c) => c.name)).toContain('necro_brute')
    for (const w of r.data.warnings) {
      expect(['level', 'evenness', 'ends', 'joins']).toContain(w.kind)
      expect(w.clip).toMatch(/^(level|even|ends|join):/)
    }
    // necro_swarm is far under the other necros (audits/2026-12-11).
    expect(r.data.warnings.some((w) => w.kind === 'level' && /too quiet/.test(w.text))).toBe(true)
    expect(r.data.counts.level).toBeGreaterThan(0)
    expect((await studio.get('/api/audits/checks?layer=nope')).status).toBe(404)
  }, 120_000)

  test('the Ends reel: every file, warned ones first; a clip is its end, a breath and its start, as played', async () => {
    const r = await studio.get(`/api/audits/reel?${q({ layer: 'drip', kind: 'ends' })}`)
    expect(r.status).toBe(200)
    const drip = JSON.parse(readFileSync(path.join(dir, 'layers/drip.json'), 'utf8'))
    const all = Object.values(drip.sets).flatMap((s) => s.files)
    expect(r.data.clips).toHaveLength(all.length)
    const warned = r.data.clips.findLastIndex((c) => c.warn.length)
    expect(r.data.clips.slice(0, warned + 1).every((c) => c.warn.length)).toBe(true)
    const c = r.data.clips[0]
    const { file } = await clipFile('drip', 'ends', c.id)
    expect(durationOf(file)).toBeCloseTo(c.seconds, 1)
    expect(levelDb(file)).toBeGreaterThan(-70) // not silent
    // Cached: asking again is the same file.
    const again = await studio.get(`/api/audits/clip?${q({ layer: 'drip', kind: 'ends', id: c.id })}`)
    expect(again.data.url).toBe(`/renders/audits/${path.basename(file).split('-').pop()}`)
  }, 120_000)

  test('Joins: each loop seam overlapped by the crossfade, plus the always-on handovers', async () => {
    const r = await studio.get(`/api/audits/reel?${q({ layer: 'bg', kind: 'joins' })}`)
    expect(r.status).toBe(200)
    const seam = r.data.clips.find((c) => c.id.startsWith('join:'))
    expect(seam.detail).toMatch(/crossfade 3 s/)
    expect(r.data.clips.filter((c) => c.id.startsWith('epoch:'))).toHaveLength(3)
    const { file } = await clipFile('bg', 'joins', seam.id)
    expect(durationOf(file)).toBeCloseTo(seam.seconds, 1)
    const epoch = await clipFile('bg', 'joins', 'epoch:1')
    expect(durationOf(epoch.file)).toBeCloseTo(6, 1)
    expect(levelDb(epoch.file)).toBeGreaterThan(-60)
  }, 180_000)

  test('Set evenness and Level: clips at their level as played; level clips are measured', async () => {
    const even = await studio.get(`/api/audits/reel?${q({ layer: 'drip', kind: 'evenness' })}`)
    expect(even.data.clips.every((c) => c.seconds <= 3)).toBe(true)
    const level = await studio.get(`/api/audits/reel?${q({ layer: 'necro_swarm', kind: 'level' })}`)
    expect(level.data.clips.map((c) => c.id).slice(0, 6)).toEqual(['level:0:without', 'level:0:with', 'level:1:without', 'level:1:with', 'level:1:down', 'level:1:up'])
    // The same stretch of mix with and without the layer: the layer adds to it.
    const without = await clipFile('necro_swarm', 'level', 'level:2:without')
    const clip = await clipFile('necro_swarm', 'level', 'level:2:with')
    expect(durationOf(clip.file)).toBeCloseTo(8, 1)
    expect(clip.lufs).toBeLessThan(-10)
    expect(clip.lufs).toBeGreaterThan(without.lufs)
    const up = await clipFile('necro_swarm', 'level', 'level:1:up')
    const down = await clipFile('necro_swarm', 'level', 'level:1:down')
    expect(up.lufs).toBeGreaterThan(down.lufs)
    // Across energy: low, mid and high in the mix, 20 s each.
    const energy = await studio.get(`/api/audits/reel?${q({ layer: 'necro_swarm', kind: 'energy' })}`)
    expect(energy.data.clips.map((c) => c.id)).toEqual(['ctx:0', 'ctx:1', 'ctx:2'])
    expect(durationOf((await clipFile('necro_swarm', 'energy', 'ctx:2')).file)).toBeCloseTo(20, 1)
  }, 180_000)

  test('the reference per tag is kept in audits.json, changes the checks, and resets no audit', async () => {
    await studio.post('/api/audits/record', { layer: 'necro_swarm', kind: 'level', state: 'passed' })
    const r = await studio.post('/api/audits/reference', { tag: 'necro', layer: 'necro_hunter' })
    expect(r.status).toBe(200)
    expect(JSON.parse(readFileSync(path.join(dir, 'audits.json'), 'utf8')).references).toEqual({ necro: 'necro_hunter' })
    const c = await studio.get('/api/audits/checks?layer=necro_swarm')
    expect(c.data.level.reference).toBe('necro_hunter')
    expect(c.data.warnings.find((w) => w.kind === 'level').text).toMatch(/necro_hunter \(reference/)
    const audits = (await studio.get('/api/audits')).data.layers.necro_swarm
    expect(audits.find((a) => a.kind === 'level').state).toBe('passed')
    // Recording keeps the references.
    await studio.post('/api/audits/record', { layer: 'drip', kind: 'ends', state: 'passed' })
    expect(JSON.parse(readFileSync(path.join(dir, 'audits.json'), 'utf8')).references).toEqual({ necro: 'necro_hunter' })
    await studio.post('/api/audits/reference', { tag: 'necro', layer: null })
    expect((await studio.get('/api/audits/checks?layer=necro_swarm')).data.level.reference).toBe(c.data.level.defaultReference)
  }, 120_000)

  test('Coming and going: real activations from the director, entering and leaving per transition, and cuts', async () => {
    // mus_hunter: slow transitions.
    const r = await studio.get('/api/audits/reel?layer=mus_hunter&kind=comings')
    expect(r.status, JSON.stringify(r.data)).toBe(200)
    const ids = r.data.clips.map((c) => c.id)
    expect(ids).toEqual(expect.arrayContaining(['come:enter:slow', 'come:leave:slow']))
    expect(r.data.clips.find((c) => c.id === 'come:enter:slow').detail).toMatch(/fade in [\d.]+ s \(slow\)/)
    expect(r.data.clips.every((c) => c.seconds > 0 && c.seconds <= 90)).toBe(true)
    // A layer that stops on a cut gets a cut clip (with the stingers) when the plan has one while it
    // plays. Which layer does depends on the project's content, so the first that has one counts.
    const layers = (await studio.get('/api/project')).data.layers
    const stoppers = Object.keys(layers).filter((n) => layers[n].onCut === 'stop' && layers[n].status === 'published')
    let cut = null
    for (const n of stoppers) {
      cut = (await studio.get(`/api/audits/reel?layer=${n}&kind=comings`)).data.clips?.find((c) => c.id === 'come:cut')
      if (cut) break
    }
    expect(cut, `none of ${stoppers.length} layers with onCut stop has a cut in the plan`).toBeTruthy()
    expect(cut.what).toMatch(/stingers/)
    // A stinger lands on the cut, then plays out; it has no entry of its own.
    const st = await studio.get('/api/audits/reel?layer=stinger&kind=comings')
    expect(st.data.clips.map((c) => c.id)).toEqual(['come:cut', 'come:leave:whole'])
    // Always on: nothing comes or goes.
    const bg = await studio.get('/api/audits/reel?layer=bg&kind=comings')
    expect(bg.data.clips).toEqual([])
    // The clip renders (and is cached).
    const c = await studio.get('/api/audits/clip?layer=mus_hunter&kind=comings&id=come:leave:slow')
    expect(c.status, JSON.stringify(c.data)).toBe(200)
    expect(c.data.url).toMatch(/\/renders\/audits\/.+\.wav$/)
    expect((await studio.get('/api/audits/clip?layer=mus_hunter&kind=comings&id=come:nope')).status).toBe(404)
  }, 300_000)

  test('counts for the matrix start measuring in the background and never block', async () => {
    const r = await studio.get('/api/audits/checks')
    expect(r.status).toBe(200)
    expect(typeof r.data.measuring).toBe('boolean')
    expect(typeof r.data.counts).toBe('object')
  })
})
