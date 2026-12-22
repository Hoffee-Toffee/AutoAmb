/**
 * The Studio server's HTTP API (src/studio/server.js), end to end: the real
 * server runs as a child process over a temporary copy of projects/deadspace
 * (tests/helpers/studioServer.js), with the real audio library.
 *
 * The page relies on these routes to edit and audition a project, so:
 * - drafts are checked (/api/check) and saved (/api/save) safely: canonical
 *   format, conflicts on a stale base, nothing written when a draft has
 *   problems, every save kept in history;
 * - drafts play (/api/version, /api/chunk, /api/events, /api/window), and an
 *   unknown version says so (410) instead of playing something else;
 * - forecasts and "why" (/api/forecast, /api/why) describe the director sanely;
 * - the stamp changes after a save, and marks can be imported and updated.
 *
 * Tests run in order: read-only routes first, then saves, then marks.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'fs'
import path from 'path'
import { REPO } from '../../src/project/load.js'
import { formatJson } from '../../src/project/format.js'
import { copyProject, startStudio, removeCopy, cacheReason } from '../helpers/studioServer.js'

const SRC = path.join(REPO, 'projects/deadspace')
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'))
const NOW = Math.floor(Date.now() / 1000)

/** The format and data length of a WAV file (walks the RIFF chunks). */
function wavInfo(buf) {
  expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
  expect(buf.toString('ascii', 8, 12)).toBe('WAVE')
  let fmt = null
  let data = null
  for (let p = 12; p + 8 <= buf.length; ) {
    const id = buf.toString('ascii', p, p + 4)
    const size = buf.readUInt32LE(p + 4)
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(p + 10), rate: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) }
    if (id === 'data') {
      // ffmpeg writing to a pipe may leave the size unset; the rest of the file is the data then.
      data = size === 0xffffffff || p + 8 + size > buf.length ? buf.length - p - 8 : size
      break
    }
    p += 8 + size + (size % 2)
  }
  return { ...fmt, dataBytes: data }
}

let dir
let studio
let drip // drip.json as copied

beforeAll(async () => {
  dir = copyProject(SRC)
  drip = readJson(path.join(dir, 'layers/drip.json'))
  studio = await startStudio(dir)
}, 60_000)

afterAll(async () => {
  await studio?.stop()
  if (dir) removeCopy(dir)
})

describe('studio server: checking drafts', () => {
  test('a point naming an unknown set is a problem for that file', async () => {
    const bad = { ...drip, intensity: [...drip.intensity, { at: 1.5, volume: 1, on: ['nope'] }] }
    const r = await studio.post('/api/check', { files: { 'layers/drip.json': bad } })
    expect(r.status).toBe(200)
    expect(r.data.problems.length).toBeGreaterThan(0)
    expect(r.data.problems.every((p) => p.file === 'layers/drip.json')).toBe(true)
    expect(r.data.problems.map((p) => p.message).join('\n')).toMatch(/no set 'nope'/)
  }, 30_000)

  test('a body that is not JSON is 400, not 500', async () => {
    const res = await fetch(`${studio.base}/api/check`, { method: 'POST', body: '{bad' })
    expect(res.status).toBe(400)
  }, 30_000)

  test('a save that changes nothing writes nothing (no history entry)', async () => {
    const before = (await studio.get('/api/history')).data.length
    const r = await studio.post('/api/save', { files: { 'layers/ghost.json': null }, base: { 'layers/ghost.json': null } })
    expect(r.data).toMatchObject({ saved: true, id: null, unchanged: true })
    expect((await studio.get('/api/history')).data.length).toBe(before)
  }, 30_000)

  test('events need numeric times', async () => {
    const r = await studio.post('/api/events', { version: 'saved', what: { mode: 'solo', layer: 'drip', keys: [[0, 1]] }, from: 'x', to: 10 })
    expect(r.status).toBe(400)
  }, 30_000)

  test('a valid draft has no problems and compiles', async () => {
    const r = await studio.post('/api/check', { files: { 'layers/drip.json': { ...drip, volume: 0.8 } } })
    expect(r.status).toBe(200)
    expect(r.data).toEqual({ problems: [], error: null })
  }, 30_000)
})

describe('studio server: versions and chunks', () => {
  test('the unchanged project is the "saved" version; a draft gets a 16-hex key', async () => {
    const same = await studio.post('/api/version', { files: { 'layers/drip.json': drip } })
    expect(same.data).toEqual({ version: 'saved', error: null })
    const draft = await studio.post('/api/version', { files: { 'layers/drip.json': { ...drip, volume: 0.5 } } })
    expect(draft.data.version).toMatch(/^[0-9a-f]{16}$/)
    expect(draft.data.error).toBeNull()
  }, 30_000)

  test('a solo chunk is 2 s of 44.1 kHz stereo WAV', async () => {
    const what = { mode: 'solo', layer: 'drip', keys: [[0, 1]] }
    const r = await studio.post('/api/chunk', { version: 'saved', what, from: 0, seconds: 2 })
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('audio/wav')
    expect(Number(r.headers.get('x-render-ms'))).toBeGreaterThanOrEqual(0)
    const w = wavInfo(r.data)
    expect(w.rate).toBe(44100)
    expect(w.channels).toBe(2)
    expect([16, 32]).toContain(w.bits)
    expect(w.dataBytes).toBe(2 * 44100 * 2 * (w.bits / 8))
  }, 60_000)

  test('an unknown version is 410, not some other version', async () => {
    const r = await studio.post('/api/chunk', { version: '0123456789abcdef', what: { mode: 'mix' }, from: NOW, seconds: 2 })
    expect(r.status).toBe(410)
    expect(r.data.error).toMatch(/gone/)
  }, 30_000)
})

describe('studio server: events and the Listen window', () => {
  test('a solo shape lists its sounds inside the window', async () => {
    const what = { mode: 'solo', layer: 'drip', keys: [[0, 1]] }
    const r = await studio.post('/api/events', { version: 'saved', what, from: 0, to: 60 })
    expect(r.status).toBe(200)
    expect(r.data.length).toBeGreaterThan(0)
    for (const e of r.data) {
      expect(e.layer).toBe('drip')
      expect(Object.keys(drip.sets)).toContain(e.set)
      expect(typeof e.file).toBe('string')
      expect(e.duration).toBeGreaterThan(0)
      expect(e.peak).toBeGreaterThanOrEqual(0)
      // Sounds overlapping [0, 60): started before its end, ending after its start.
      expect(e.start).toBeLessThan(60)
      expect(e.start + e.duration).toBeGreaterThan(0)
    }
  }, 60_000)

  // Needs every layer measured (the whole mix): skipped without the cache, saying why.
  test.skipIf(cacheReason(SRC))('a 60 s window of the mix: lanes of sounds touching the window, a global point per time', async () => {
    const from = NOW
    const to = NOW + 60
    const r = await studio.post('/api/window', { version: 'saved', from, to })
    expect(r.status).toBe(200)
    const w = r.data
    expect(w.from).toBe(from)
    expect(w.to).toBe(to)
    expect(w.times.length).toBeGreaterThan(0)
    expect(w.global.length).toBe(w.times.length)
    expect(Object.keys(w.lanes).length).toBeGreaterThan(0)
    let events = 0
    for (const [name, lane] of Object.entries(w.lanes)) {
      expect(layers()).toHaveProperty(name)
      expect(lane.presence.length).toBe(w.times.length)
      for (const e of lane.events) {
        events++
        expect(e.start).toBeLessThan(to)
        expect(e.start + e.duration).toBeGreaterThan(from - 0.001)
      }
    }
    expect(events).toBeGreaterThan(0)
  }, 60_000)
})

describe('studio server: forecast and why', () => {
  const always = () =>
    Object.entries(layers())
      .filter(([, j]) => j.always)
      .map(([n]) => n)

  test('every always-on layer has a share of 1; stats are finite', async () => {
    const r = await studio.post('/api/forecast', { version: 'saved', from: NOW, hours: 6 })
    expect(r.status).toBe(200)
    const names = always()
    expect(names.length).toBeGreaterThan(0)
    for (const n of names) expect(r.data.shares[n]).toBe(1)
    for (const [k, x] of Object.entries(r.data.stats)) expect(Number.isFinite(x), k).toBe(true)
    for (const x of Object.values(r.data.shares)) expect(x).toBeGreaterThanOrEqual(0)
    expect(r.data.global.length).toBe(r.data.times.length)
  }, 60_000)

  test("a layer's pickWeight in a draft changes its expected share (and the shares)", async () => {
    const hunter = readJson(path.join(dir, 'layers/mus_hunter.json'))
    const saved = await studio.post('/api/forecast', { version: 'saved', from: NOW, hours: 6 })
    const { data: v } = await studio.post('/api/version', { files: { 'layers/mus_hunter.json': { ...hunter, pickWeight: 20 } } })
    expect(v.version).toMatch(/^[0-9a-f]{16}$/)
    const heavy = await studio.post('/api/forecast', { version: v.version, from: NOW, hours: 6 })
    expect(heavy.status).toBe(200)
    expect(heavy.data.expected.mus_hunter).toBeGreaterThan(saved.data.expected.mus_hunter)
    // Over 6 hours the director's own pick is random, so only ask that it changed.
    expect(heavy.data.shares).not.toEqual(saved.data.shares)
  }, 60_000)

  test('a director layer: its turns, and the turns it lost with known reasons', async () => {
    const r = await studio.post('/api/why', { version: 'saved', layer: 'mus_hunter', from: NOW, hours: 6 })
    expect(r.status).toBe(200)
    expect(r.data.kind).toBe('director')
    expect(r.data.share).toBeGreaterThanOrEqual(0)
    expect(r.data.share).toBeLessThanOrEqual(1)
    expect(Array.isArray(r.data.turns)).toBe(true)
    const known = ['order', 'busy', 'tag-limit', 'excluded', 'chance', 'intensity', 'pair']
    expect(Object.keys(r.data.lostCounts).every((k) => known.includes(k))).toBe(true)
    for (const x of Object.values(r.data.lostCounts)) expect(Number.isInteger(x)).toBe(true)
    // 'On but silent' is slow, so it's a separate request.
    expect(r.data.silent).toBeUndefined()
    const s = await studio.post('/api/why', { version: 'saved', layer: 'mus_hunter', from: NOW, hours: 6, part: 'silent' })
    expect(s.status).toBe(200)
    expect(Array.isArray(s.data.silent)).toBe(true)
    for (const g of s.data.silent) expect(g.end - g.start).toBeGreaterThanOrEqual(60)
  }, 60_000)

  test('an always-on layer: kind "always", share 1', async () => {
    const r = await studio.post('/api/why', { version: 'saved', layer: 'bg', from: NOW, hours: 6 })
    expect(r.status).toBe(200)
    expect(r.data.kind).toBe('always')
    expect(r.data.share).toBe(1)
    expect(r.data.silentChecked).toBe(1800)
    const s = await studio.post('/api/why', { version: 'saved', layer: 'bg', from: NOW, hours: 6, part: 'silent' })
    expect(s.data.silentChecked).toBe(1800)
    expect(Array.isArray(s.data.silent)).toBe(true)
  }, 60_000)

  test('the stinger: kind "cut", and each high that could cut with whether it played', async () => {
    const r = await studio.post('/api/why', { version: 'saved', layer: 'stinger', from: NOW, hours: 6 })
    expect(r.status).toBe(200)
    expect(r.data.kind).toBe('cut')
    expect(r.data.share).toBeGreaterThanOrEqual(0)
    expect(r.data.share).toBeLessThanOrEqual(1)
    expect(r.data.cuts.length).toBeGreaterThan(0)
    for (const c of r.data.cuts) {
      expect(c.time).toBeGreaterThanOrEqual(NOW)
      expect(c.played).toBe(c.reason === null)
    }
  }, 60_000)

  test('an unknown layer is 404', async () => {
    const r = await studio.post('/api/why', { version: 'saved', layer: 'no_such_layer', from: NOW, hours: 1 })
    expect(r.status).toBe(404)
  }, 30_000)
})

describe('studio server: saving drafts and history', () => {
  const NEW = { sets: { main: { files: ['drp/water_drips_04.ogg'] } }, intensity: [{ at: 0, volume: 1, spacing: 10 }] }
  const changed = () => ({ ...drip, volume: 0.9 })
  const file = (p) => path.join(dir, p)
  const ids = []

  test('two files at once: saved in the canonical format, and the stamp changes', async () => {
    const before = (await studio.get('/api/stamp')).data.key
    const r = await studio.post('/api/save', {
      files: { 'layers/drip.json': changed(), 'layers/test_new.json': NEW },
      base: { 'layers/drip.json': drip, 'layers/test_new.json': null },
      note: 'first save',
    })
    expect(r.data).toMatchObject({ saved: true })
    ids.push(r.data.id)
    expect(readFileSync(file('layers/drip.json'), 'utf8')).toBe(formatJson(changed()))
    expect(readFileSync(file('layers/test_new.json'), 'utf8')).toBe(formatJson(NEW))
    // The real project is never touched.
    expect(existsSync(path.join(SRC, 'layers/test_new.json'))).toBe(false)
    const after = (await studio.get('/api/stamp')).data.key
    expect(after).not.toBe(before)
  }, 60_000)

  test('a stale base is a conflict, and nothing is written', async () => {
    const r = await studio.post('/api/save', {
      files: { 'layers/drip.json': { ...drip, volume: 0.3 } },
      base: { 'layers/drip.json': drip }, // what was on disk before the first save
    })
    expect(r.data.saved).toBe(false)
    expect(r.data.conflicts).toEqual(['layers/drip.json'])
    expect(readFileSync(file('layers/drip.json'), 'utf8')).toBe(formatJson(changed()))
  }, 30_000)

  test('an invalid draft is not saved: problems, and nothing written', async () => {
    const bad = { ...changed(), intensity: [{ at: 0, volume: 1, on: ['nope'] }] }
    const r = await studio.post('/api/save', { files: { 'layers/drip.json': bad }, base: { 'layers/drip.json': changed() } })
    expect(r.data.saved).toBe(false)
    expect(r.data.problems.length).toBeGreaterThan(0)
    expect(readFileSync(file('layers/drip.json'), 'utf8')).toBe(formatJson(changed()))
  }, 30_000)

  test('null deletes a layer', async () => {
    const r = await studio.post('/api/save', {
      files: { 'layers/test_new.json': null },
      base: { 'layers/test_new.json': NEW },
      note: 'remove the test layer',
    })
    expect(r.data).toMatchObject({ saved: true })
    ids.push(r.data.id)
    expect(existsSync(file('layers/test_new.json'))).toBe(false)
  }, 30_000)

  test('history lists the saves newest first, with notes and the files kept', async () => {
    const r = await studio.get('/api/history')
    expect(r.status).toBe(200)
    expect(r.data.map((h) => h.id)).toEqual([...ids].reverse())
    const [second, first] = r.data
    expect(first.note).toBe('first save')
    expect(second.note).toBe('remove the test layer')
    expect(first.files).toEqual([
      { path: 'layers/drip.json', existed: true, deleted: false },
      { path: 'layers/test_new.json', existed: false, deleted: false },
    ])
    expect(second.files).toEqual([{ path: 'layers/test_new.json', existed: true, deleted: true }])
  }, 30_000)

  test('history/file gives a file as it was before a save (null if it was new)', async () => {
    const q = (id, p) => studio.get(`/api/history/file?id=${id}&path=${encodeURIComponent(p)}`)
    expect((await q(ids[0], 'layers/drip.json')).data.json).toEqual(drip)
    expect((await q(ids[0], 'layers/test_new.json')).data.json).toBeNull()
    expect((await q(ids[1], 'layers/test_new.json')).data.json).toEqual(NEW)
    expect((await q('../x', 'layers/drip.json')).status).toBe(400)
  }, 30_000)
})

describe('studio server: marks', () => {
  test("marks come in from out/marks into the project copy's marks.json", async () => {
    expect(existsSync(path.join(dir, 'marks.json'))).toBe(false)
    const r = await studio.get('/api/marks')
    expect(r.status).toBe(200)
    expect(existsSync(path.join(dir, 'marks.json'))).toBe(true)
    const onDisk = readJson(path.join(dir, 'marks.json')).marks
    expect(onDisk.length).toBe(r.data.length)
    for (const m of r.data) {
      expect(m.id).toMatch(/^\d+$/)
      expect(['open', 'fixed', 'file-problem', 'wont-fix']).toContain(m.state)
    }
  }, 30_000)

  test('update changes state and comment; an invalid state is 400, an unknown id 404', async () => {
    const marks = (await studio.get('/api/marks')).data
    if (!marks.length) return // no marks pulled on this PC: nothing to update
    const id = marks[0].id
    const r = await studio.post('/api/marks/update', { id, state: 'wont-fix', comment: 'checked in a test' })
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ id, state: 'wont-fix', comment: 'checked in a test', fixedIn: null })
    const saved = readJson(path.join(dir, 'marks.json')).marks.find((m) => m.id === id)
    expect(saved).toMatchObject({ state: 'wont-fix', comment: 'checked in a test' })
    expect((await studio.post('/api/marks/update', { id, state: 'maybe' })).status).toBe(400)
    expect((await studio.post('/api/marks/update', { id: 'nope', state: 'open' })).status).toBe(404)
  }, 30_000)
})

/** The copy's layers as { name: json }. */
function layers() {
  const d = path.join(dir, 'layers')
  return Object.fromEntries(readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), readJson(path.join(d, f))]))
}

describe('studio server: a tab for another project', () => {
  // A tab left open across a project switch (the server restarts on the same address) must not
  // save into the project the Studio is on now (17-12: DS's bench layer landed in NZ).
  const send = (route, body, project) =>
    fetch(`${studio.base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AutoAmb-Project': project }, body: JSON.stringify(body) })
  test('a change from a page for another project is refused and nothing is written', async () => {
    const res = await send('/api/save', { files: { 'layers/stray.json': { ...drip, notes: 'from another project' } }, base: { 'layers/stray.json': null } }, 'some-other-project')
    expect(res.status).toBe(409)
    const data = await res.json()
    expect(data.wrongProject).toBe(true)
    expect(data.error).toMatch(/Reload the page/)
    expect(existsSync(path.join(dir, 'layers/stray.json'))).toBe(false)
  })
  test('the page for this project (or a request that names none) goes through', async () => {
    const own = path.basename(dir).replace(/[^\w.-]/g, '')
    expect((await send('/api/check', { files: { 'layers/drip.json': drip } }, own)).status).toBe(200)
    expect((await studio.post('/api/check', { files: { 'layers/drip.json': drip } })).status).toBe(200)
  })
})
