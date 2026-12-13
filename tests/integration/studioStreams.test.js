/**
 * The Studio's Streams and project routes (STREAM-SPEC.md sections 4-5,
 * scaffolding): stream.json read-only, start/stop not built (501), the
 * project list. New project is tested in newProject.test.js (this route
 * writes into the real projects/ folder, so it isn't called here), and the
 * preview job (a full render) is left to a manual try.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import path from 'path'
import { readFileSync, writeFileSync } from 'fs'
import { REPO } from '../../src/project/load.js'
import { copyProject, startStudio, removeCopy } from '../helpers/studioServer.js'

const SRC = path.join(REPO, 'projects/deadspace')
let dir
let studio

describe('Studio: streams and projects', () => {
  beforeAll(async () => {
    dir = copyProject(SRC)
    studio = await startStudio(dir)
  }, 60_000)
  afterAll(async () => {
    await studio?.stop()
    if (dir) removeCopy(dir)
  })

  test('GET /api/streams: one card per stream, not running, with the checks', async () => {
    const r = await studio.get('/api/streams')
    expect(r.status).toBe(200)
    expect(r.data.source).toBe('stream.json')
    const project = path.basename(dir)
    expect(r.data.streams.map((s) => s.id)).toEqual([`${project}/main`, `${project}/debug`])
    const main = r.data.streams[0]
    expect(main).toMatchObject({ kind: 'normal', mode: 'loop', size: [1920, 1080], fps: 30, videoBitrate: '4500k' })
    expect(main.status.state).toBe('not running')
    expect(main.youtube.title).toBeTruthy()
    expect(r.data.visuals.layers).toHaveLength(2)
    expect(r.data.problems.filter((p) => p.level === 'error')).toEqual([])
    // the debug stream: loop mode, low resolution for testing from a slow upload (the user, 2026-12-09)
    expect(r.data.streams[1]).toMatchObject({ mode: 'loop', size: [854, 480], videoBitrate: '500k', audioBitrate: '128k' })
    // the secrets folder is named, never read
    expect(r.data.secretsDir).toMatch(/\.autoamb$/)
  })

  test('start needs a key and stop a running stream; a segment-mode preview is refused', async () => {
    // A segment-mode stream (written into this copy's stream.json).
    const file = path.join(dir, 'stream.json')
    const json = JSON.parse(readFileSync(file, 'utf8'))
    json.streams.debug = { ...json.streams.debug, kind: 'debug', mode: 'segments' }
    writeFileSync(file, JSON.stringify(json))
    // A page from another site can't change anything (its Origin), even with a body browsers send without asking.
    const cross = await fetch(`${studio.base}/api/projects/new`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{"name":"x"}' })
    expect(cross.status).toBe(403)
    // This copy's folder name is random, so keys.json never has a key for it: nothing can go live from a test.
    const start = await studio.post('/api/streams/start', { stream: 'main' })
    expect(start.status).toBe(400)
    expect(start.data.error).toMatch(/no stream key/)
    expect((await studio.post('/api/streams/stop', { stream: 'main' })).status).toBe(409)
    const p = await studio.post('/api/streams/preview', { stream: 'debug' })
    expect(p.status).toBe(400)
    expect(p.data.error).toMatch(/segment mode/)
  })

  test('the Picture: the loop key, geometry, text and font; not live', async () => {
    const r = await studio.get('/api/streams/picture?stream=main')
    expect(r.status).toBe(200)
    expect(r.data.key).toMatch(/^[0-9a-f]{16}$/)
    expect(r.data).toMatchObject({ size: [1920, 1080], fps: 30, loop: 120, live: null })
    expect(r.data.bar.barHeight).toBeGreaterThan(0)
    expect(r.data.text.lines.join()).not.toContain('{project}')
    expect(r.data.font.url).toContain('/stream-font/main')
    expect(r.data.layers.every((l) => l.url.startsWith('/stream-assets/'))).toBe(true)
    expect((await studio.get('/api/streams/picture?stream=../x')).status).toBe(400)
  })

  test('visuals are saved to stream.json only when the checks pass', async () => {
    const before = (await studio.get('/api/streams')).data.visuals
    const lines = ['one', 'two', 'three']
    // 3 × (0.6 + 30 + 0.6) doesn't divide 120: refused, with the fix
    const bad = await studio.put('/api/streams/visuals', { visuals: { ...before, bar: { text: { mode: 'rotate', lines, hold: 30 } } } })
    expect(bad.data.saved).toBe(false)
    expect(bad.data.problems.find((p) => p.level === 'error').message).toMatch(/each line/)
    // 3 × (1 + 38 + 1) = 120: saved
    const good = await studio.put('/api/streams/visuals', { visuals: { ...before, bar: { text: { mode: 'rotate', lines, hold: 38, fade: 1, transition: 'slide' } } } })
    expect(good.data.saved).toBe(true)
    expect(JSON.parse(readFileSync(path.join(dir, 'stream.json'), 'utf8')).visuals.bar.text).toMatchObject({ hold: 38, transition: 'slide' })
    // not valid against the schema: refused outright
    expect((await studio.put('/api/streams/visuals', { visuals: { ...before, bar: { text: { mode: 'sideways', lines } } } })).status).toBe(400)
  })

  test('fonts are listed with their names; runs are listed', async () => {
    const f = await studio.get('/api/streams/fonts')
    expect(f.data.fonts.some((x) => x.file === 'DejaVuSans-Bold.ttf' && x.name === 'DejaVu Sans Bold')).toBe(true)
    const r = await studio.get('/api/streams/runs?stream=main')
    expect(Array.isArray(r.data.runs)).toBe(true)
  })

  test('GET /api/projects lists the projects folder; without the launcher it cannot switch', async () => {
    const r = await studio.get('/api/projects')
    expect(r.status).toBe(200)
    expect(r.data.projects.map((p) => p.name)).toContain('deadspace')
    expect(r.data.canSwitch).toBe(false)
    expect((await studio.post('/api/projects/switch', { name: 'no-such-project' })).status).toBe(404)
    const s = await studio.post('/api/projects/switch', { name: 'deadspace' })
    expect(s.status).toBe(409)
    expect(s.data.error).toMatch(/launcher/)
    expect((await studio.get('/api/projects')).status).toBe(200) // still up
  })

  test('PUT /api/streams/youtube saves the YouTube details into stream.json', async () => {
    const yt = { title: '  New title ', description: 'Line one\nLine two', privacy: 'unlisted', category: 'Music' }
    const r = await studio.put('/api/streams/youtube', { stream: 'main', youtube: yt })
    expect(r.status).toBe(200)
    const saved = JSON.parse(readFileSync(path.join(dir, 'stream.json'), 'utf8')).streams.main.youtube
    expect(saved).toEqual({ ...yt, title: 'New title' })
    expect((await studio.get('/api/streams')).data.streams[0].youtube.title).toBe('New title')
    expect((await studio.put('/api/streams/youtube', { stream: 'main', youtube: { privacy: 'everyone' } })).status).toBe(400)
    expect((await studio.put('/api/streams/youtube', { stream: 'nope', youtube: {} })).status).toBe(404)
  })

  test('only preview files are served from out/stream', async () => {
    expect((await studio.get('/stream-files/deadspace/main/status.json')).status).toBe(404)
    expect((await studio.get('/stream-files/deadspace/main/..%2F..%2F..%2Fautoamb.local.json')).status).toBe(404)
  })
})
