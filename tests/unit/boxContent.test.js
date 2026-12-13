/**
 * Several projects on a host (HOSTING-SPEC §10): stream slots that name a project (src/stream/slot.js),
 * and content releases, a whole project sent by host-sync that a stream runs as is.
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parseSlot, slotName, projectDirFor, contentRelease, projectId } from '../../src/stream/slot.js'
import { fileId, plan, safeRel } from '../../scripts/host-release.js'
import { sync } from '../../scripts/host-sync.js'
import { resolveLibrary } from '../../src/project/load.js'

describe('slots', () => {
  test('a slot names a stream, maybe a project and a second slot', () => {
    expect(parseSlot('main')).toEqual({ project: null, stream: 'main', slot: null })
    expect(parseSlot('debug:b')).toEqual({ project: null, stream: 'debug', slot: 'b' })
    expect(parseSlot('new-zealand.main')).toEqual({ project: 'new-zealand', stream: 'main', slot: null })
    expect(parseSlot('new-zealand.main:b')).toEqual({ project: 'new-zealand', stream: 'main', slot: 'b' })
    for (const bad of ['', 'a.b.c', 'a/b', 'main:', '.main', 'a b']) expect(parseSlot(bad)).toBeNull()
  })
  test("the host's default project keeps bare names", () => {
    expect(slotName('deadspace', 'debug', 'deadspace')).toBe('debug')
    expect(slotName('new-zealand', 'main', 'deadspace')).toBe('new-zealand.main')
  })
})

let tmp, src
const write = (rel, content) => {
  const f = path.join(src, ...rel.split('/'))
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, content)
  return f
}
const item = (rel) => {
  const file = path.join(src, ...rel.split('/'))
  const st = fs.statSync(file)
  return { rel, file, size: st.size, mtimeMs: st.mtimeMs, id: fileId(rel, file, st.size) }
}
const big = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) % 251))

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'box-content-'))
  src = path.join(tmp, 'pc')
})
afterEach(() => {
  delete process.env.AUTOAMB_CONTENT
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('content releases', () => {
  test('a release may hold the config, and nothing outside the project', () => {
    for (const ok of ['project.json', 'tags.json', 'files.json', 'stream.json', 'layers/a.json', 'stream/bg.jpg', 'audio/x/y.ogg', 'cache/c.json', 'fonts/f.ttf']) expect(safeRel(ok)).toBe(true)
    for (const bad of ['autoamb.local.json', 'history/1/a.json', '../x', 'layers/../../x', 'audio\\x.ogg', 'keys.json']) expect(safeRel(bad)).toBe(false)
  })

  test('a release is a project folder: its id comes from the manifest, and a slot finds it', async () => {
    const items = [
      write('project.json', JSON.stringify({ name: 'NZ', library: 'New Zealand' })),
      write('stream.json', '{}'),
      write('layers/birds.json', '{}'),
      write('audio/Birds/tui.mp3', big(9000, 3)),
      write('cache/birds_audio_cache.json', '{}'),
    ].map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    const root = path.join(tmp, 'content', 'nz-example')
    const res = await sync({ items, project: 'nz-example', local: root, content: true, limit: 0, log: () => {} })
    expect(res.files).toBe(5)

    const dir = fs.realpathSync(path.join(root, 'current'))
    expect(contentRelease(dir)).toEqual({ project: 'nz-example', root: fs.realpathSync(root), release: path.basename(dir) })
    expect(projectId(dir)).toBe('nz-example')
    expect(projectId(path.join(tmp, 'projects', 'deadspace'))).toBe('deadspace')
    // Its own audio/ is the library, wherever the project's library is mapped.
    expect(resolveLibrary(dir, 'New Zealand')).toBe(path.join(dir, 'audio'))

    process.env.AUTOAMB_CONTENT = path.join(tmp, 'content')
    expect(projectDirFor('nz-example', tmp)).toBe(dir)
    expect(projectDirFor('nothing', tmp)).toBeNull()
  })

  test("an audio folder holding only .gitignore isn't the project's library", () => {
    const dir = path.join(tmp, 'proj')
    fs.mkdirSync(path.join(dir, 'audio'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'audio', '.gitignore'), '*\n')
    process.env.AUTOAMB_LIBRARY = path.join(tmp, 'lib')
    try {
      expect(resolveLibrary(dir, 'x')).toBe(path.join(tmp, 'lib'))
    } finally {
      delete process.env.AUTOAMB_LIBRARY
    }
  })

  test('a seed folder (the old library) is linked, not sent again', () => {
    const items = [write('audio/a.ogg', big(5000, 1)), write('audio/b.ogg', big(6000, 2))].map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    const seed = path.join(tmp, 'library')
    fs.mkdirSync(path.join(seed, 'audio'), { recursive: true })
    fs.copyFileSync(items[0].file, path.join(seed, 'audio', 'a.ogg'))
    const root = path.join(tmp, 'content', 'p')
    fs.mkdirSync(root, { recursive: true })
    const manifest = { version: 1, project: 'p', files: Object.fromEntries(items.map((it) => [it.rel, { size: it.size, id: it.id }])) }
    const p = plan(root, manifest, { seeds: [seed] })
    expect(p.linked).toBe(1)
    expect(p.needed).toEqual(['audio/b.ogg'])
  })
})
