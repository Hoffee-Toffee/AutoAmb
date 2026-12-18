/**
 * The library by path (LIBRARY-SPEC.md): fingerprints, search (bin left out),
 * listed files that moved (found again by fingerprint) or are missing, and the
 * Studio's library routes (move, reject, import) on a self-contained project
 * whose own audio/ folder is the library, so the real library is never touched.
 */
import { describe, test, expect, afterAll, beforeAll } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { REPO, loadProject } from '../../src/project/load.js'
import { fingerprint, libraryIndex, searchLibrary, resolveListed, dropIndex, libraryFolders } from '../../src/utils/library.js'
import { loadAudioFiles, normalizeSets } from '../../src/utils/audio.js'
import { startStudio, removeCopy } from '../helpers/studioServer.js'

const FIX = path.join(REPO, 'tests/fixtures/audio')
const temps = []
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })))

/** A project whose audio/ folder holds a small library (with a bin). */
function makeProject() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autoamb-lib-'))
  temps.push(dir)
  for (const f of ['project.json', 'tags.json']) cpSync(path.join(REPO, 'projects/deadspace', f), path.join(dir, f))
  const lib = path.join(dir, 'audio')
  for (const [from, to] of [['drp/1320Hz_3s.wav', 'drips/drip a.wav'], ['amb/880Hz_10s.wav', 'rooms/hum.wav'], ['drp/1320Hz_3s.wav', 'bin/old drip.wav']]) {
    mkdirSync(path.dirname(path.join(lib, to)), { recursive: true })
    cpSync(path.join(FIX, from), path.join(lib, to))
  }
  mkdirSync(path.join(dir, 'layers'))
  const layer = { status: 'published', tags: [], sets: { main: { files: ['drips/drip a.wav', 'rooms/hum.wav'] } }, intensity: [{ at: 0, volume: 1, spacing: 5 }] }
  writeFileSync(path.join(dir, 'layers/test.json'), JSON.stringify(layer))
  return { dir, lib }
}

describe('library index and search', () => {
  test('the same bytes get the same id wherever they are; bin is left out unless asked', async () => {
    const { dir, lib } = makeProject()
    const a = await fingerprint(path.join(lib, 'drips/drip a.wav'))
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(await fingerprint(path.join(lib, 'bin/old drip.wav'))).toBe(a)
    expect(await fingerprint(path.join(lib, 'rooms/hum.wav'))).not.toBe(a)
    const index = await libraryIndex(lib, path.join(dir, 'cache'))
    expect(index.byId(a)).toEqual(['bin/old drip.wav', 'drips/drip a.wav'])
    expect(searchLibrary(index, 'drip').files.map((f) => f.path)).toEqual(['drips/drip a.wav'])
    expect(searchLibrary(index, 'drip', { hidden: true }).total).toBe(2)
    expect(searchLibrary(index, '', { under: 'bin' }).total).toBe(1) // searching inside bin reaches it
    expect(searchLibrary(index, 'WAV hum').files.map((f) => f.path)).toEqual(['rooms/hum.wav'])
    expect(libraryFolders(index).find((f) => f.path === 'bin')).toMatchObject({ files: 1, hidden: true })
  })

  test('a listed file that moved is found by its id; one that is gone is missing', async () => {
    const { dir, lib } = makeProject()
    const ids = { 'drips/drip a.wav': await fingerprint(path.join(lib, 'drips/drip a.wav')), 'rooms/hum.wav': await fingerprint(path.join(lib, 'rooms/hum.wav')) }
    mkdirSync(path.join(lib, 'water'))
    renameSync(path.join(lib, 'drips/drip a.wav'), path.join(lib, 'water/drip one.wav'))
    rmSync(path.join(lib, 'rooms/hum.wav'))
    dropIndex(lib)
    const r = await resolveListed(lib, path.join(dir, 'cache'), ['drips/drip a.wav', 'rooms/hum.wav'], ids)
    // The moved file is found at its new place, not the copy in bin.
    expect(r.moved).toEqual({ 'drips/drip a.wav': 'water/drip one.wav' })
    expect(r.missing).toEqual(['rooms/hum.wav'])
  })
})

describe('layers that list files', () => {
  test('play the listed files in order, from any folders; moved ones from their new place', async () => {
    const { dir, lib } = makeProject()
    writeFileSync(path.join(dir, 'files.json'), JSON.stringify({ 'drips/drip a.wav': await fingerprint(path.join(lib, 'drips/drip a.wav')) }))
    const cfg = loadProject(dir)
    expect(cfg.config.audioDir).toBe(lib)
    const layer = cfg.layers.test
    let f = await loadAudioFiles('test', { ...layer, sets: normalizeSets(layer.sets) }, cfg.config)
    expect(f.validFiles.main).toEqual(['drips/drip a.wav', 'rooms/hum.wav'])
    expect(f.durations.main.map((d) => Math.round(d))).toEqual([3, 10])
    renameSync(path.join(lib, 'drips/drip a.wav'), path.join(lib, 'drips/drip b.wav'))
    dropIndex(lib)
    f = await loadAudioFiles('test', { ...layer, sets: normalizeSets(layer.sets) }, loadProject(dir).config)
    expect(f.validFiles.main).toEqual(['drips/drip b.wav', 'rooms/hum.wav'])
    expect(f.moved).toEqual({ 'drips/drip a.wav': 'drips/drip b.wav' })
    expect(f.missing).toEqual([])
  })
})

describe('studio library routes', () => {
  let p, studio
  beforeAll(async () => {
    p = makeProject()
    studio = await startStudio(p.dir)
  }, 60_000)
  afterAll(async () => {
    await studio?.stop()
    removeCopy(p.dir)
  })

  test('folders and search', async () => {
    const f = await studio.get('/api/lib/folders')
    expect(f.data.files).toBe(3)
    expect(f.data.folders.map((x) => x.path)).toEqual(['', 'bin', 'drips', 'rooms'])
    const s = await studio.get('/api/lib/search?q=drip')
    expect(s.data.files.map((x) => x.path)).toEqual(['drips/drip a.wav'])
  }, 30_000)

  test('quiet regions and the seam (FILES-SPEC.md sections 2 and 5)', async () => {
    const q = await studio.get('/api/quiet?path=rooms/hum.wav&loops=1')
    expect(q.status).toBe(200)
    // A steady tone: no quiet regions, no built-in fades; measured once, kept by fingerprint.
    expect(q.data).toMatchObject({ regions: [], head: 0, tail: 0, autoCrossfade: 0, thresholdDb: 12, minLength: 1, loops: true })
    expect(q.data.duration).toBeCloseTo(10, 1)
    expect(existsSync(path.join(p.dir, 'cache/envelopes', `${q.data.id}.json`))).toBe(true)
    expect((await studio.get('/api/quiet?path=rooms/hum.wav&threshold=x')).status).toBe(400)
    expect((await studio.get('/api/quiet?path=rooms/none.wav')).status).toBe(404)
    // The 4 s around the join, as WAV.
    const s = await studio.get('/api/seam?path=rooms/hum.wav')
    expect(s.status).toBe(200)
    expect(s.headers.get('content-type')).toBe('audio/wav')
    expect(s.headers.get('x-seam-join')).toBe('2')
    expect(s.data.toString('ascii', 0, 4)).toBe('RIFF')
    expect(s.data.length).toBeGreaterThan(4 * 44100 * 4 * 0.95)
    expect((await studio.get('/api/seam?path=rooms/hum.wav&crossfade=-1')).status).toBe(400)
    // One listen path (R4): as it plays. Untouched, in no set: the file itself.
    const plain = await studio.get('/api/listen/file?path=rooms/hum.wav')
    expect(plain.status).toBe(200)
    expect(plain.data.equals(readFileSync(path.join(p.lib, 'rooms/hum.wav')))).toBe(true)
    // With its own trim and fade: the part it plays, as WAV, starting where the part starts.
    writeFileSync(path.join(p.dir, 'fileSettings.json'), JSON.stringify({ 'rooms/hum.wav': { trimStart: 2, trimEnd: 3, fadeIn: 1 } }))
    const part = await studio.get('/api/listen/file?path=rooms/hum.wav&layer=test&set=main')
    expect(part.status).toBe(200)
    expect(part.headers.get('x-listen-from')).toBe('2')
    expect(part.data.toString('ascii', 0, 4)).toBe('RIFF')
    expect(part.data.length).toBeGreaterThan(5 * 44100 * 2 * 0.9)
    expect(part.data.length).toBeLessThan(5 * 44100 * 4 * 2 * 1.1)
    // Looping: about a minute of repeats, 5 s apart with no overlap.
    const loop = await studio.get('/api/listen/file?path=rooms/hum.wav&loop=0')
    expect(loop.status).toBe(200)
    expect(Number(loop.headers.get('x-loop-period'))).toBeCloseTo(5, 1)
    expect((await studio.get('/api/listen/file?path=rooms/hum.wav&layer=nope')).status).toBe(404)
    expect((await studio.get('/api/listen/file?path=rooms/hum.wav&loop=x')).status).toBe(400)
    rmSync(path.join(p.dir, 'fileSettings.json'))
    // A draft's file settings are heard (by version) and saved like any project file
    const own = { 'rooms/hum.wav': { trimStart: 4 } }
    const v = await studio.post('/api/version', { files: { 'fileSettings.json': own } })
    expect(v.status).toBe(200)
    expect(v.data.version).not.toBe('saved')
    const drafted = await studio.get(`/api/listen/file?path=rooms/hum.wav&version=${v.data.version}`)
    expect(drafted.headers.get('x-listen-from')).toBe('4')
    const saved = await studio.post('/api/save', { files: { 'fileSettings.json': own }, base: { 'fileSettings.json': null } })
    expect(saved.data).toMatchObject({ saved: true })
    expect(JSON.parse(readFileSync(path.join(p.dir, 'fileSettings.json'), 'utf8'))).toEqual(own)
    expect((await studio.post('/api/save', { files: { 'fileSettings.json': null }, base: { 'fileSettings.json': own } })).data).toMatchObject({ saved: true })
    expect(existsSync(path.join(p.dir, 'fileSettings.json'))).toBe(false)
    // no file: the page gets null, and a base of {} (an older page) is the same as none, not a conflict
    expect((await studio.get('/api/project')).data.fileSettings).toBeNull()
    expect((await studio.post('/api/save', { files: { 'fileSettings.json': own }, base: { 'fileSettings.json': {} } })).data).toMatchObject({ saved: true })
    expect((await studio.post('/api/save', { files: { 'fileSettings.json': {} }, base: { 'fileSettings.json': own } })).data).toMatchObject({ saved: true })
    expect(existsSync(path.join(p.dir, 'fileSettings.json'))).toBe(false)
  }, 30_000)

  test('saving records the listed files’ ids; a move keeps them under the new path', async () => {
    const layer = JSON.parse(readFileSync(path.join(p.dir, 'layers/test.json'), 'utf8'))
    const r = await studio.post('/api/save', { files: { 'layers/test.json': { ...layer, volume: 0.9 } }, base: { 'layers/test.json': layer } })
    expect(r.data.saved).toBe(true)
    const ids = JSON.parse(readFileSync(path.join(p.dir, 'files.json'), 'utf8'))
    expect(Object.keys(ids)).toEqual(['drips/drip a.wav', 'rooms/hum.wav'])
    const m = await studio.post('/api/lib/move', { from: 'drips', to: 'water/drips' })
    expect(m.data).toEqual({ moved: { 'drips/drip a.wav': 'water/drips/drip a.wav' } })
    expect(existsSync(path.join(p.lib, 'water/drips/drip a.wav'))).toBe(true)
    const after = JSON.parse(readFileSync(path.join(p.dir, 'files.json'), 'utf8'))
    expect(after['water/drips/drip a.wav']).toBe(ids['drips/drip a.wav'])
    // The saved layer still lists the old path: it's reported as moved, not missing.
    const info = await studio.post('/api/lib/info', { paths: ['drips/drip a.wav'] })
    expect(info.data['drips/drip a.wav']).toMatchObject({ exists: false, movedTo: 'water/drips/drip a.wav' })
    expect((await studio.post('/api/lib/move', { from: 'rooms/hum.wav', to: '../outside.wav' })).status).toBe(400)
  }, 30_000)

  test('reject moves files into bin, never deletes', async () => {
    const r = await studio.post('/api/lib/reject', { paths: ['rooms/hum.wav'] })
    expect(r.data.moved).toEqual({ 'rooms/hum.wav': 'bin/rooms/hum.wav' })
    expect(existsSync(path.join(p.lib, 'bin/rooms/hum.wav'))).toBe(true)
    expect(existsSync(path.join(p.lib, 'rooms/hum.wav'))).toBe(false)
  }, 30_000)

  test('import: exact copies are shown first; a new file is written', async () => {
    const same = readFileSync(path.join(FIX, 'drp/1320Hz_3s.wav')).toString('base64')
    const r = await studio.post('/api/lib/import', { folder: 'new', name: 'again.wav', data: same })
    expect(r.data.written).toBe(false)
    expect(r.data.exact).toContain('water/drips/drip a.wav')
    expect(existsSync(path.join(p.lib, 'new/again.wav'))).toBe(false)
    const forced = await studio.post('/api/lib/import', { folder: 'new', name: 'again.wav', data: same, force: true })
    expect(forced.data.written).toBe(true)
    expect(existsSync(path.join(p.lib, 'new/again.wav'))).toBe(true)
    expect((await studio.post('/api/lib/import', { folder: 'new', name: 'notes.txt', data: same })).status).toBe(400)
  }, 60_000)
})
