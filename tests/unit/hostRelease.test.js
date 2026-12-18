/**
 * Library releases on a host (scripts/host-release.js) and the PC side that fills them
 * (scripts/host-sync.js), against a temp folder standing in for the host.
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fingerprint } from '../../src/utils/library.js'
import { fileId, tarStream, untar, plan, commit, prune, currentRelease, listReleases, manifestHash } from '../../scripts/host-release.js'
import { sync, transport } from '../../scripts/host-sync.js'

let tmp, src, host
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
const manifestOf = (items) => ({ version: 1, files: Object.fromEntries(items.map((it) => [it.rel, { size: it.size, id: it.id }])) })
const big = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) % 251))
const collect = async (gen) => {
  const parts = []
  for await (const b of gen) parts.push(b)
  return Buffer.concat(parts)
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-release-'))
  src = path.join(tmp, 'pc')
  host = path.join(tmp, 'host')
  fs.mkdirSync(host)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('ids and the tar', () => {
  test("an audio file's id is the library's fingerprint; other files hash all their bytes", async () => {
    const a = write('audio/x/long one.ogg', big(300_000, 1))
    expect(fileId('audio/x/long one.ogg', a)).toBe(await fingerprint(a))
    const c1 = write('cache/a.json', Buffer.concat([big(200_000, 2), Buffer.from('a'), big(200_000, 3)]))
    const before = fileId('cache/a.json', c1)
    write('cache/a.json', Buffer.concat([big(200_000, 2), Buffer.from('b'), big(200_000, 3)])) // same size, middle changed
    expect(fileId('cache/a.json', c1)).not.toBe(before)
  })

  test('the tar unpacks to the same files and times, and resumes from any byte', async () => {
    const items = [write('audio/a.ogg', big(1000, 1)), write('audio/some folder/ünï cödé ' + 'x'.repeat(120) + '.ogg', big(70_000, 2)), write('cache/c.json', '{}')]
      .map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    const tar = tarStream(items)
    const whole = await collect(tar.from(0))
    expect(whole.length).toBe(tar.size)
    for (const cut of [1, 511, 512, 1536, 40_000, tar.size - 1]) {
      expect(Buffer.concat([whole.subarray(0, cut), await collect(tar.from(cut))]).equals(whole)).toBe(true)
    }
    const file = path.join(tmp, 'x.tar')
    fs.writeFileSync(file, whole)
    const out = path.join(tmp, 'out')
    expect(untar(file, out).map((e) => e.rel)).toEqual(items.map((it) => it.rel))
    for (const it of items) {
      const got = path.join(out, ...it.rel.split('/'))
      expect(fs.readFileSync(got).equals(fs.readFileSync(it.file))).toBe(true)
      expect(Math.abs(fs.statSync(got).mtimeMs - it.mtimeMs)).toBeLessThan(2)
    }
  })
})

describe('releases', () => {
  const send = async (items, needed) => {
    const tar = tarStream(items.filter((it) => needed.includes(it.rel)))
    const file = path.join(host, 'incoming', 'up.tar')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, await collect(tar.from(0)))
    return file
  }

  test('only changed files are sent; the rest are hard links; the old release never changes', async () => {
    const one = [write('audio/a.ogg', big(5000, 1)), write('audio/b.ogg', big(6000, 2)), write('cache/l.json', '{"v":1}'), write('fonts/f.ttf', 'font')]
    let items = one.map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    let p = plan(host, manifestOf(items))
    expect(p.needed).toHaveLength(4)
    const cache = path.join(tmp, 'repo', 'cache')
    const fonts = path.join(tmp, 'fonts')
    const r1 = commit(host, manifestOf(items), { tar: await send(items, p.needed), cache, fonts, now: new Date('2026-12-01T00:00:00Z') })
    expect(currentRelease(host).name).toBe(r1.release)
    expect(fs.readFileSync(path.join(host, 'current', 'audio', 'b.ogg')).equals(big(6000, 2))).toBe(true)
    expect(fs.readFileSync(path.join(cache, 'l.json'), 'utf8')).toBe('{"v":1}')
    expect(fs.readFileSync(path.join(fonts, 'f.ttf'), 'utf8')).toBe('font')
    expect(plan(host, manifestOf(items))).toEqual({ upToDate: true, release: r1.release })

    // b changes, a moves to a new folder, the cache changes.
    fs.rmSync(path.join(src, 'audio', 'a.ogg'))
    write('audio/moved/a.ogg', big(5000, 1))
    write('audio/b.ogg', big(6000, 9))
    write('cache/l.json', '{"v":2}')
    items = ['audio/moved/a.ogg', 'audio/b.ogg', 'cache/l.json', 'fonts/f.ttf'].map(item)
    p = plan(host, manifestOf(items))
    expect(p.needed.sort()).toEqual(['audio/b.ogg', 'cache/l.json'])
    const r2 = commit(host, manifestOf(items), { tar: await send(items, p.needed), cache, fonts, now: new Date('2026-12-02T00:00:00Z') })
    const oldDir = path.join(host, 'releases', r1.release)
    const newDir = path.join(host, 'releases', r2.release)
    expect(currentRelease(host).name).toBe(r2.release)
    expect(fs.statSync(path.join(newDir, 'audio', 'moved', 'a.ogg')).nlink).toBe(2) // linked, not sent
    expect(fs.readFileSync(path.join(oldDir, 'audio', 'b.ogg')).equals(big(6000, 2))).toBe(true) // untouched
    expect(fs.readFileSync(path.join(newDir, 'audio', 'b.ogg')).equals(big(6000, 9))).toBe(true)
    expect(fs.readFileSync(path.join(cache, 'l.json'), 'utf8')).toBe('{"v":2}')
  })

  test('a file that arrives wrong is refused, removed and asked for again', async () => {
    const items = [write('audio/a.ogg', big(5000, 1))].map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    plan(host, manifestOf(items))
    write('audio/a.ogg', big(5000, 7)) // changed after the manifest was made: the id no longer matches
    const tarFile = await send(items, ['audio/a.ogg'])
    expect(() => commit(host, manifestOf(items), { tar: tarFile })).toThrow(/audio\/a\.ogg/)
    expect(currentRelease(host)).toBeNull()
    expect(plan(host, manifestOf(items)).needed).toEqual(['audio/a.ogg'])
  })

  test("a hand-unpacked host-bundle seeds the first release (nothing sent that's already there)", () => {
    fs.mkdirSync(path.join(host, 'audio'), { recursive: true })
    fs.writeFileSync(path.join(host, 'audio', 'a.ogg'), big(5000, 1))
    fs.writeFileSync(path.join(host, 'audio', 'b.ogg'), big(5000, 3)) // differs from the PC's
    const items = [write('audio/a.ogg', big(5000, 1)), write('audio/b.ogg', big(5000, 2))].map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    expect(plan(host, manifestOf(items)).needed).toEqual(['audio/b.ogg'])
  })

  test('pruning keeps the newest, the current one and any a running stream reads', () => {
    const names = ['20261201-000000-aaaa', '20261202-000000-bbbb', '20261203-000000-cccc', '20261204-000000-dddd']
    for (const n of names) {
      fs.mkdirSync(path.join(host, 'releases', n, 'audio'), { recursive: true })
      fs.writeFileSync(path.join(host, 'releases', n, 'manifest.json'), '{"files":{}}')
    }
    const runs = path.join(tmp, 'runs', 'deadspace', 'main')
    fs.mkdirSync(runs, { recursive: true })
    fs.writeFileSync(path.join(runs, 'status.json'), JSON.stringify({ pid: 4242, library: path.join(host, 'releases', names[0], 'audio') }))
    expect(prune(host, { keep: 2, runs: path.join(tmp, 'runs'), isAlive: (pid) => pid === 4242 })).toEqual([names[1]])
    expect(listReleases(host).map((r) => r.name)).toEqual([names[3], names[2], names[0]])
  })
})

describe('host-sync against a local folder', () => {
  test('sends what is missing, resumes a cut upload, and is then up to date', async () => {
    const items = [write('audio/a.ogg', big(50_000, 1)), write('audio/b.ogg', big(80_000, 2)), write('cache/l.json', '{}')]
      .map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    const log = []
    // An upload cut short: the host already has the first 30 000 bytes of the tar.
    const first = await sync({ items, project: 'p', local: host, dryRun: true, log: () => {} })
    expect(first.needed).toHaveLength(3)
    const tar = tarStream(items)
    const { createHash } = await import('crypto')
    const tarName = `${createHash('sha1').update(JSON.stringify(items.map((it) => [it.rel, it.size, it.id, it.mtimeMs]))).digest('hex').slice(0, 12)}.tar`
    fs.writeFileSync(path.join(host, 'incoming', tarName), (await collect(tar.from(0))).subarray(0, 30_000))

    const res = await sync({ items, project: 'p', local: host, limit: 0, log: (m) => log.push(m) })
    expect(log.join('\n')).toMatch(/Resuming/)
    expect(res.files).toBe(3)
    expect(fs.readFileSync(path.join(host, 'current', 'audio', 'b.ogg')).equals(big(80_000, 2))).toBe(true)
    expect(fs.readdirSync(path.join(host, 'incoming')).filter((n) => n.endsWith('.tar'))).toEqual([])
    const again = await sync({ items, project: 'p', local: host, log: () => {} })
    expect(again.upToDate).toBe(true)
    expect(manifestHash(currentRelease(host).manifest)).toBe(manifestHash(manifestOf(items)))
  })

  test('--upload-only sends but keeps the current release; the next run switches without sending again', async () => {
    const one = [write('audio/a.ogg', big(50_000, 1))].map((f) => item(path.relative(src, f).split(path.sep).join('/')))
    await sync({ items: one, project: 'p', local: host, limit: 0, log: () => {} })
    const before = currentRelease(host).name
    const items = [...one, write('audio/c.ogg', big(60_000, 3))].map((f) => (typeof f === 'string' ? item(path.relative(src, f).split(path.sep).join('/')) : f))
    const sent = await sync({ items, project: 'p', local: host, limit: 0, uploadOnly: true, log: () => {} })
    expect(sent.uploaded).toBe(true)
    expect(currentRelease(host).name).toBe(before)
    const log = []
    const res = await sync({ items, project: 'p', local: host, limit: 0, log: (m) => log.push(m) })
    expect(log.join('\n')).not.toMatch(/Resuming|Sending/)
    expect(currentRelease(host).name).not.toBe(before)
    expect(res.files).toBe(2)
    expect(fs.readFileSync(path.join(host, 'current', 'audio', 'c.ogg')).equals(big(60_000, 3))).toBe(true)
  })

  test('a change after an upload sends only the changed file: received batches are kept by content', async () => {
    const rel = (f) => item(path.relative(src, f).split(path.sep).join('/'))
    const audio = [write('audio/a.ogg', big(50_000, 1)), write('audio/b.ogg', big(80_000, 2))].map(rel)
    const first = [...audio, rel(write('stream.json', '{"v":1}'))]
    // Small batches: each file is its own, as a big upload's would be.
    await sync({ items: first, project: 'p', local: host, limit: 0, uploadOnly: true, batchBytes: 1, log: () => {} })
    expect(fs.readdirSync(path.join(host, 'store'))).toHaveLength(3)
    // The project changes before the switch (as a font's date did on 18-12).
    const second = [...audio, rel(write('stream.json', '{"v":2}'))]
    const log = []
    const res = await sync({ items: second, project: 'p', local: host, limit: 0, batchBytes: 1, log: (m) => log.push(m) })
    expect(log.join('\n')).toMatch(/to send: 1 file\(s\)/)
    expect(res.files).toBe(3)
    expect(fs.readFileSync(path.join(host, 'current', 'stream.json'), 'utf8')).toBe('{"v":2}')
    // The store is emptied of what the release now holds.
    expect(fs.readdirSync(path.join(host, 'store')).filter((n) => !n.startsWith('.'))).toEqual([expect.stringMatching(/^7-/)])
  })

  test('a host that drops every call once, cuts uploads short and loses the switch\'s answer: the sync still lands', async () => {
    const rel = (f) => item(path.relative(src, f).split(path.sep).join('/'))
    const items = [write('audio/a.ogg', big(50_000, 1)), write('audio/b.ogg', big(80_000, 2)), write('stream.json', '{}')].map(rel)
    const real = transport({ local: host })
    const seen = new Map()
    const once = (k) => {
      const n = (seen.get(k) ?? 0) + 1
      seen.set(k, n)
      return n === 1
    }
    const down = () => Object.assign(new Error('ssh: connect to host: Connection refused'), { code: 255 })
    const flaky = {
      ...real,
      async write(r, buf) {
        if (once(`write ${r}`)) throw down()
        return real.write(r, buf)
      },
      async release(args) {
        if (once(`release ${args[0]}`)) throw down()
        if (args[0] === 'commit' && once('commit answer')) {
          await real.release(args) // it switches, but the answer is lost
          throw down()
        }
        return real.release(args)
      },
      async append(r, chunks) {
        if (!once(`append ${r}`)) return real.append(r, chunks)
        // Half of it arrives, then the connection drops.
        const all = []
        for await (const c of chunks) all.push(c)
        const buf = Buffer.concat(all)
        await real.append(r, [buf.subarray(0, buf.length >> 1)])
        throw down()
      },
    }
    const log = []
    const res = await sync({ items, project: 'p', local: host, via: flaky, limit: 0, batchBytes: 60_000, retryWait: 1, log: (m) => log.push(m) })
    expect(log.join('\n')).toMatch(/trying again/)
    expect(res.files).toBe(3)
    expect(fs.readFileSync(path.join(host, 'current', 'audio', 'b.ogg')).equals(big(80_000, 2))).toBe(true)
    expect(currentRelease(host).manifest.files['stream.json']).toBeTruthy()
  })

  test('switches only once the host runs the code: waits for main, not for a branch', async () => {
    const rel = (f) => item(path.relative(src, f).split(path.sep).join('/'))
    const items = [write('audio/a.ogg', big(5000, 1)), write('stream.json', '{"v":1}')].map(rel)
    const real = transport({ local: host })
    let checks = 0
    const deployedOnThird = { ...real, hasCode: async () => ++checks >= 3 }
    const log = []
    const opts = { items, project: 'p', local: host, limit: 0, retryWait: 1, codePoll: 1, log: (m) => log.push(m) }
    // On a branch: sent, not switched, and says why.
    const branch = await sync({ ...opts, via: { ...real, hasCode: async () => false }, code: { sha: 'b'.repeat(40), onMain: false } })
    expect(branch).toMatchObject({ uploaded: true, waitingFor: 'b'.repeat(40) })
    expect(fs.existsSync(path.join(host, 'current'))).toBe(false)
    expect(log.join('\n')).toMatch(/not on main yet/)
    // On main: waits until the host has deployed it, then switches (nothing sent again).
    const res = await sync({ ...opts, via: deployedOnThird, code: { sha: 'a'.repeat(40), onMain: true } })
    expect(checks).toBe(3)
    expect(res.files).toBe(2)
    expect(log.join('\n')).toMatch(/waiting for it/)
    expect(log.join('\n')).toMatch(/to send: 0 file|has 2 of them/)
  })

  test('batches: in order, about the given size, a big file on its own', async () => {
    const { batches } = await import('../../scripts/host-sync.js')
    const it = (n, size) => ({ rel: n, size })
    expect(batches([it('a', 5), it('b', 5), it('c', 20), it('d', 1)], 10).map((b) => b.map((x) => x.rel))).toEqual([['a', 'b'], ['c'], ['d']])
  })
})
