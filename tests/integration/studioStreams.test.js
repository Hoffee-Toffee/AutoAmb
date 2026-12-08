/**
 * The Studio's Streams and project routes (STREAM-SPEC.md sections 4-5,
 * scaffolding): stream.json read-only, start/stop not built (501), the
 * project list. New project is tested in newProject.test.js (this route
 * writes into the real projects/ folder, so it isn't called here), and the
 * preview job (a full render) is left to a manual try.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import path from 'path'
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
    expect(r.data.problems.map((p) => p.message).join()).toMatch(/segment mode is not built yet/)
    // the secrets folder is named, never read
    expect(r.data.secretsDir).toMatch(/\.autoamb$/)
  })

  test('start and stop are not built (501); a segment-mode preview is refused', async () => {
    // A page from another site can't change anything (its Origin), even with a body browsers send without asking.
    const cross = await fetch(`${studio.base}/api/projects/new`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{"name":"x"}' })
    expect(cross.status).toBe(403)
    expect((await studio.post('/api/streams/start', { stream: 'main' })).status).toBe(501)
    expect((await studio.post('/api/streams/stop', { stream: 'main' })).status).toBe(501)
    const p = await studio.post('/api/streams/preview', { stream: 'debug' })
    expect(p.status).toBe(400)
    expect(p.data.error).toMatch(/segment mode/)
  })

  test('GET /api/projects lists the projects folder and says switching is not built', async () => {
    const r = await studio.get('/api/projects')
    expect(r.status).toBe(200)
    expect(r.data.projects.map((p) => p.name)).toContain('deadspace')
    expect(r.data.switching).toMatch(/not built/)
  })

  test('only preview files are served from out/stream', async () => {
    expect((await studio.get('/stream-files/deadspace/main/status.json')).status).toBe(404)
    expect((await studio.get('/stream-files/deadspace/main/..%2F..%2F..%2Fautoamb.local.json')).status).toBe(404)
  })
})
