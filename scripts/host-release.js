/**
 * The host side of `npm run host-sync` (scripts/host-sync.js): releases, so updating a host's
 * content never changes files a running stream reads, and only changed files are sent.
 *
 * Two kinds (HOSTING-SPEC §10):
 *   - a content release (the default): a whole project, its config (project.json, tags.json,
 *     files.json, stream.json, layers/, stream/), cache/ and the audio/ its layers use. The release
 *     folder is a project folder: a stream runs it as is (src/stream/slot.js). <root> is
 *     ~/autoamb-content/<project>.
 *   - a library release (--library; a project still in the host's checkout): audio/, cache/ and
 *     fonts/ only. <root> is ~/autoamb-library.
 *
 * Node built-ins only: host-sync copies this file to <root>/host-release.mjs and runs it there, so
 * it works whatever the host's checkout is. It also runs on a local folder (host-sync --local).
 *
 * <root>:
 *   releases/<id>/          the files (as above; fonts/ too) and manifest.json
 *   releases/.new-<hash>/   a release being made: kept, so an interrupted sync carries on
 *   current -> releases/<id>  the release in use (a library release: autoamb.local.json points at
 *                           <root>/current/audio)
 *   incoming/<name>.tar     a batch of files as it arrives (appended to, so an upload resumes)
 *   store/<size>-<id>       files received (receive), kept by content until a release holds them
 * Unchanged files are hard links to the same file in an older release (or the hand-unpacked
 * <root>/audio, cache, fonts of a host-bundle, or the same path under a --seed folder, e.g. another
 * root's current release), so a release costs only the disk of what changed.
 * A file is never written in place: a changed one is a new file, so a hard-linked old release
 * (which a running stream may be reading) never changes.
 *
 *   node host-release.mjs plan   --manifest <file> [--seed <dir>]…   link what's unchanged; say what to send
 *   node host-release.mjs commit --manifest <file> [--tar <file>] [--cache <dir>] [--fonts <dir>]
 *                                [--runs <dir>] [--keep 3]
 *       unpack what was sent, check every file, switch `current` (atomically), copy the cache
 *       into the project and the fonts to ~/.fonts, prune old releases
 *   node host-release.mjs receive --manifest <file> --tar <file>   unpack an uploaded batch into store/,
 *                                     kept by content, so any later release can link it
 *   node host-release.mjs discard --tar <file>        drop a broken upload
 *   (all take --root <dir>; relative file paths are inside it; answers are JSON on stdout)
 *
 * Pruning keeps the newest --keep releases, the current one, and any release a running stream
 * reads (status.json `library` under --runs, with a live pid).
 */
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

export const MANIFEST_VERSION = 1
const EDGE = 64 * 1024
const BLOCK = 512

/** `~/x` → the home folder's x. */
export const expandHome = (p) => (p === '~' ? os.homedir() : p?.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p)

/**
 * A file's id: audio uses the library's fingerprint (size + SHA-1 of the first and last 64 KB,
 * src/utils/library.js; quick on large files), everything else (caches, fonts) a SHA-1 of it all.
 */
export function fileId(rel, file, size = fs.statSync(file).size) {
  const h = createHash('sha1')
  const fd = fs.openSync(file, 'r')
  try {
    const read = (start, length) => {
      const b = Buffer.alloc(length)
      let got = 0
      while (got < length) {
        const n = fs.readSync(fd, b, got, length - got, start + got)
        if (!n) break
        got += n
      }
      return b.subarray(0, got)
    }
    if (rel.startsWith('audio/')) {
      h.update(String(size))
      h.update(read(0, Math.min(EDGE, size)))
      if (size > EDGE) h.update(read(Math.max(EDGE, size - EDGE), Math.min(EDGE, size - EDGE)))
    } else {
      for (let at = 0; at < size; at += 1 << 20) h.update(read(at, Math.min(1 << 20, size - at)))
    }
  } finally {
    fs.closeSync(fd)
  }
  return h.digest('hex').slice(0, 16)
}

const sortedEntries = (files) => Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
const sha = (s) => createHash('sha1').update(s).digest('hex')

/** A manifest's hash: the same files (path, size, id) give the same hash. */
export const manifestHash = (m) => sha(JSON.stringify(sortedEntries(m.files).map(([p, f]) => [p, f.size, f.id]))).slice(0, 12)

/** Whether two manifests hold the same files. */
export const sameFiles = (a, b) => Boolean(a && b) && manifestHash(a) === manifestHash(b)

/** The project files a content release carries besides audio/, cache/ and fonts/. */
export const CONFIG_FILES = ['project.json', 'tags.json', 'files.json', 'fixes.json', 'fileSettings.json', 'stream.json']
export const CONFIG_DIRS = ['layers', 'stream']

/** A manifest path is safe: relative, forward slashes, no `..`, and one a release may hold. */
export const safeRel = (rel) =>
  (/^(audio|cache|fonts|layers|stream)\/./.test(rel) || CONFIG_FILES.includes(rel)) && !rel.split('/').some((s) => s === '' || s === '.' || s === '..') && !rel.includes('\\')

// ── tar (ustar, with a pax header for each file's exact path and mtime) ──

function header(name, size, type, mtime = 0) {
  const b = Buffer.alloc(BLOCK)
  b.write(name.slice(0, 99), 0, 'ascii')
  b.write('0000644\0', 100, 'ascii')
  b.write('0000000\0', 108, 'ascii')
  b.write('0000000\0', 116, 'ascii')
  b.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  b.write(`${Math.floor(mtime).toString(8).padStart(11, '0')}\0`, 136, 'ascii')
  b.write('        ', 148, 'ascii')
  b.write(type, 156, 'ascii')
  b.write('ustar\0' + '00', 257, 'ascii')
  let sum = 0
  for (const x of b) sum += x
  b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return b
}

/** A pax record: "<len> key=value\n", where len counts the whole record. */
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`
  let len = Buffer.byteLength(body) + 1
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body)
  return `${len}${body}`
}

const pad = (n) => (BLOCK - (n % BLOCK)) % BLOCK

/**
 * A tar of these files, made on the fly and the same bytes every time (so an upload can resume
 * at any byte): items [{ rel, file, size, mtimeMs }]. Returns { size, from(offset) }: an async
 * generator of the tar's bytes from `offset`.
 */
export function tarStream(items) {
  const parts = [] // { size, bytes?: Buffer, file?: string }
  for (const it of items) {
    const pax = Buffer.from(paxRecord('path', it.rel) + paxRecord('mtime', (it.mtimeMs / 1000).toFixed(6)), 'utf8')
    const head = Buffer.concat([header('PaxHeader', pax.length, 'x'), pax, Buffer.alloc(pad(pax.length)), header(it.rel.replace(/[^\x20-\x7e]/g, '_'), it.size, '0', it.mtimeMs / 1000)])
    parts.push({ size: head.length, bytes: head })
    parts.push({ size: it.size, file: it.file })
    if (pad(it.size)) parts.push({ size: pad(it.size), bytes: Buffer.alloc(pad(it.size)) })
  }
  parts.push({ size: BLOCK * 2, bytes: Buffer.alloc(BLOCK * 2) })
  const size = parts.reduce((s, p) => s + p.size, 0)
  async function* from(offset = 0) {
    let at = 0
    for (const p of parts) {
      const end = at + p.size
      if (end > offset) {
        const skip = Math.max(0, offset - at)
        if (p.bytes) yield p.bytes.subarray(skip)
        else {
          const fd = await fs.promises.open(p.file, 'r')
          try {
            for (let pos = skip; pos < p.size; ) {
              const want = Math.min(64 * 1024, p.size - pos)
              const b = Buffer.alloc(want)
              const { bytesRead } = await fd.read(b, 0, want, pos)
              if (bytesRead !== want) throw new Error(`${p.file} changed while sending (shorter than ${p.size} bytes): run the sync again`)
              yield b
              pos += want
            }
          } finally {
            await fd.close()
          }
        }
      }
      at = end
    }
  }
  return { size, from }
}

/** Unpack a tar made by tarStream into `dir`: [{ rel, size }]. Each file is written new (never in place). */
export function untar(file, dir, accept = () => true) {
  const fd = fs.openSync(file, 'r')
  const out = []
  try {
    const block = Buffer.alloc(BLOCK)
    let pos = 0
    let pax = {}
    const read = (b, at) => fs.readSync(fd, b, 0, b.length, at)
    while (read(block, pos) === BLOCK) {
      if (block.every((x) => x === 0)) break
      const field = (s, n) => block.toString('ascii', s, s + n).replace(/\0.*$/s, '').trim()
      const size = parseInt(field(124, 12), 8) || 0
      const type = field(156, 1) || '0'
      pos += BLOCK
      const body = Buffer.alloc(size)
      if (type === 'x') {
        read(body, pos)
        pax = {}
        for (let at = 0; at < body.length; ) {
          const sp = body.indexOf(0x20, at)
          const len = parseInt(body.toString('ascii', at, sp), 10)
          if (!(sp > at && len > 0)) break
          const kv = body.toString('utf8', sp + 1, at + len - 1) // without the newline
          const eq = kv.indexOf('=')
          pax[kv.slice(0, eq)] = kv.slice(eq + 1)
          at += len
        }
      } else if (type === '0') {
        const prefix = field(345, 155)
        const rel = pax.path ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
        if (!safeRel(rel)) throw new Error(`unsafe path in the upload: ${rel}`)
        if (accept(rel)) {
          const dest = path.join(dir, ...rel.split('/'))
          fs.mkdirSync(path.dirname(dest), { recursive: true })
          const tmp = `${dest}.part-${process.pid}`
          const w = fs.openSync(tmp, 'w')
          try {
            const buf = Buffer.alloc(Math.min(size, 1 << 20))
            for (let done = 0; done < size; ) {
              const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - done), pos + done)
              if (!n) throw new Error(`the upload ends inside ${rel}`)
              fs.writeSync(w, buf, 0, n)
              done += n
            }
          } finally {
            fs.closeSync(w)
          }
          const mtime = pax.mtime != null ? Number(pax.mtime) : parseInt(field(136, 12), 8)
          fs.utimesSync(tmp, mtime, mtime)
          fs.rmSync(dest, { force: true }) // a hard link to an older release: unlink, never write into it
          fs.renameSync(tmp, dest)
          out.push({ rel, size })
        }
        pax = {}
      } else pax = {}
      pos += size + pad(size)
    }
  } finally {
    fs.closeSync(fd)
  }
  return out
}

// ── releases ──

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export const releasesDir = (root) => path.join(root, 'releases')
export const currentLink = (root) => path.join(root, 'current')

/** The release `current` points at: its folder (real path) and name, or null. */
export function currentRelease(root) {
  try {
    const dir = fs.realpathSync(currentLink(root))
    return { dir, name: path.basename(dir), manifest: readJson(path.join(dir, 'manifest.json')) }
  } catch {
    return null
  }
}

/** Complete releases, newest first: [{ name, dir, manifest }]. */
export function listReleases(root) {
  const d = releasesDir(root)
  if (!fs.existsSync(d)) return []
  return fs
    .readdirSync(d)
    .filter((n) => !n.startsWith('.') && fs.existsSync(path.join(d, n, 'manifest.json')))
    .sort()
    .reverse()
    .map((name) => ({ name, dir: path.join(d, name), manifest: readJson(path.join(d, name, 'manifest.json')) }))
}

const partialDir = (root, hash) => path.join(releasesDir(root), `.new-${hash}`)
/** Files received but not yet in a release, by content: store/<size>-<id>. */
export const storeDir = (root) => path.join(root, 'store')
const storeKey = (size, id) => `${size}-${id}`
const sizeOf = (file) => {
  try {
    const st = fs.statSync(file)
    return st.isFile() ? st.size : null
  } catch {
    return null
  }
}

/**
 * Get a release for `manifest` ready to receive files: unchanged files are hard-linked from the
 * current release (by path), any release or the hand-unpacked bundle (by content). Returns
 * { upToDate } when the current release has these files already, else { hash, needed: [rel],
 * linked, kept, incoming: { name: bytes } }.
 */
export function plan(root, manifest, { seeds = [] } = {}) {
  const cur = currentRelease(root)
  if (cur?.manifest && sameFiles(cur.manifest, manifest)) return { upToDate: true, release: cur.name }
  const hash = manifestHash(manifest)
  const dir = partialDir(root, hash)
  fs.mkdirSync(dir, { recursive: true })
  // Every file we have, by content: the current release first, then the others.
  const releases = listReleases(root).sort((a, b) => (a.name === cur?.name ? -1 : b.name === cur?.name ? 1 : 0))
  const byContent = new Map()
  // Files that arrived in earlier uploads (receive), whatever release they were sent for.
  const store = storeDir(root)
  if (fs.existsSync(store)) {
    for (const n of fs.readdirSync(store)) {
      const m = /^(\d+)-([0-9a-f]+)$/.exec(n)
      if (m) byContent.set(`${m[1]}:${m[2]}`, path.join(store, n))
    }
  }
  for (const r of releases) {
    for (const [rel, f] of Object.entries(r.manifest?.files ?? {})) {
      const key = `${f.size}:${f.id}`
      if (!byContent.has(key)) byContent.set(key, path.join(r.dir, ...rel.split('/')))
    }
  }
  const needed = []
  let linked = 0
  let kept = 0
  for (const [rel, f] of sortedEntries(manifest.files)) {
    if (!safeRel(rel)) throw new Error(`unsafe path in the manifest: ${rel}`)
    const dest = path.join(dir, ...rel.split('/'))
    const have = sizeOf(dest)
    if (have === f.size) {
      kept++ // checked at commit
      continue
    }
    if (have != null) fs.rmSync(dest, { force: true })
    let src = byContent.get(`${f.size}:${f.id}`)
    if (src && sizeOf(src) !== f.size) src = null
    // The hand-unpacked bundle (<root>/audio, cache, fonts): same path, same content.
    // The hand-unpacked bundle, or a seed folder (another root's release): same path, same content.
    for (const base of [root, ...seeds]) {
      if (src) break
      const there = path.join(base, ...rel.split('/'))
      if (sizeOf(there) === f.size && fileId(rel, there, f.size) === f.id) src = there
    }
    if (src) {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.linkSync(src, dest)
      linked++
    } else needed.push(rel)
  }
  const incomingDir = path.join(root, 'incoming')
  const incoming = {}
  if (fs.existsSync(incomingDir)) for (const n of fs.readdirSync(incomingDir)) if (n.endsWith('.tar')) incoming[n] = sizeOf(path.join(incomingDir, n))
  return { hash, needed, linked, kept, incoming }
}

/** Point `current` at releases/<name>, atomically on Linux (a new link renamed over the old). */
export function switchCurrent(root, name) {
  const link = currentLink(root)
  const tmp = path.join(root, `.current-${process.pid}`)
  const st = fs.lstatSync(link, { throwIfNoEntry: false })
  if (st && !st.isSymbolicLink()) throw new Error(`${link} is a real folder, not a link: move it away first`)
  fs.rmSync(tmp, { force: true })
  if (process.platform === 'win32') {
    fs.symlinkSync(path.join(releasesDir(root), name), tmp, 'junction')
    if (st) fs.unlinkSync(link) // Windows can't rename over a junction
  } else fs.symlinkSync(path.join('releases', name), tmp)
  fs.renameSync(tmp, link)
}

/** True if a process with this pid exists. */
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** Library folders running streams read: `library` of each status.json under `runs` with a live pid. */
export function librariesInUse(runs, isAlive = alive) {
  const out = []
  const visit = (d, depth) => {
    let entries
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isDirectory() && depth < 4) visit(path.join(d, e.name), depth + 1)
      else if (e.name === 'status.json') {
        const s = readJson(path.join(d, e.name))
        if (s?.library && isAlive(s.pid)) out.push(s.library)
      }
    }
  }
  if (runs) visit(runs, 0)
  return out
}

/** Delete releases past the newest `keep`, except the current one and any a running stream reads. */
export function prune(root, { keep = 3, runs = null, isAlive = alive } = {}) {
  const cur = currentRelease(root)?.name
  const inUse = librariesInUse(runs, isAlive).map((l) => {
    try {
      return fs.realpathSync(l)
    } catch {
      return l
    }
  })
  const pruned = []
  listReleases(root).forEach((r, i) => {
    if (i < keep || r.name === cur) return
    const real = fs.realpathSync(r.dir)
    if (inUse.some((l) => l === real || l.startsWith(real + path.sep))) return
    fs.rmSync(r.dir, { recursive: true, force: true })
    pruned.push(r.name)
  })
  return pruned
}

/** Copy every file of `from` into `to` (made if missing); files written new, not in place. */
function copyInto(from, to) {
  if (!fs.existsSync(from)) return 0
  let n = 0
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name)
    const dest = path.join(to, e.name)
    if (e.isDirectory()) n += copyInto(src, dest)
    else {
      fs.mkdirSync(to, { recursive: true })
      const tmp = `${dest}.part-${process.pid}`
      fs.copyFileSync(src, tmp)
      fs.renameSync(tmp, dest)
      n++
    }
  }
  return n
}

/**
 * Unpack an uploaded batch (a tar of whole files) into the store, each kept by its content, so a
 * later release finds it whatever else changed. A file whose content doesn't match the manifest is
 * dropped (sent again). The tar is removed. Returns { stored, dropped }.
 */
export function receive(root, manifest, tar) {
  // Already received (a repeat after a dropped answer): nothing to do.
  if (!tar || !fs.existsSync(tar)) return { stored: 0, dropped: [] }
  const store = storeDir(root)
  const tmp = path.join(store, `.in-${process.pid}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp, { recursive: true })
  let stored = 0
  const dropped = []
  try {
    const got = untar(tar, tmp, (rel) => rel in manifest.files)
    for (const { rel } of got) {
      const f = manifest.files[rel]
      const file = path.join(tmp, ...rel.split('/'))
      const size = sizeOf(file)
      if (size !== f.size || fileId(rel, file, size) !== f.id) {
        dropped.push(rel)
        continue
      }
      const dest = path.join(store, storeKey(f.size, f.id))
      if (sizeOf(dest) === f.size) continue
      fs.renameSync(file, dest)
      stored++
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.rmSync(tar, { force: true })
  }
  return { stored, dropped }
}

/** Remove stored files a release now holds (hard links: the release keeps them), and any older than `days`. */
export function pruneStore(root, { days = 14, now = Date.now() } = {}) {
  const store = storeDir(root)
  if (!fs.existsSync(store)) return 0
  const held = new Set()
  for (const r of listReleases(root)) for (const f of Object.values(r.manifest?.files ?? {})) held.add(storeKey(f.size, f.id))
  let n = 0
  for (const name of fs.readdirSync(store)) {
    const file = path.join(store, name)
    let st
    try {
      st = fs.statSync(file)
    } catch {
      continue
    }
    if (held.has(name) || now - st.mtimeMs > days * 86400e3) {
      fs.rmSync(file, { recursive: true, force: true })
      n++
    }
  }
  return n
}

/**
 * Finish the release for `manifest`: unpack the upload (if any), check every file's size and
 * id, then switch `current` to it, copy its cache and fonts where they're read, and prune.
 * Throws (removing the bad files, so the next sync sends them again) if anything is wrong.
 */
export function commit(root, manifest, { tar = null, cache = null, fonts = null, runs = null, keep = 3, now = new Date() } = {}) {
  const hash = manifestHash(manifest)
  const dir = partialDir(root, hash)
  if (!fs.existsSync(dir)) throw new Error(`no release being made for ${hash}: run plan first`)
  const unpacked = tar ? untar(tar, dir, (rel) => rel in manifest.files) : []
  const bad = []
  let bytes = 0
  for (const [rel, f] of sortedEntries(manifest.files)) {
    const file = path.join(dir, ...rel.split('/'))
    const size = sizeOf(file)
    if (size !== f.size || fileId(rel, file, size) !== f.id) {
      bad.push(rel)
      fs.rmSync(file, { force: true })
    } else bytes += size
  }
  if (tar) fs.rmSync(tar, { force: true }) // sent again if needed; its files are in the release now
  if (bad.length) throw new Error(`${bad.length} file(s) missing or not as sent (run the sync again): ${bad.slice(0, 10).join(', ')}${bad.length > 10 ? ' …' : ''}`)
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, version: MANIFEST_VERSION, hash, made: now.toISOString() }, null, 1))
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const name = `${stamp}-${hash.slice(0, 8)}`
  const final = path.join(releasesDir(root), name)
  fs.renameSync(dir, final)
  switchCurrent(root, name)
  const cacheFiles = cache ? copyInto(path.join(final, 'cache'), cache) : 0
  const fontFiles = fonts ? copyInto(path.join(final, 'fonts'), fonts) : 0
  const pruned = prune(root, { keep, runs })
  pruneStore(root)
  return { release: name, files: Object.keys(manifest.files).length, bytes, unpacked: unpacked.length, cacheFiles, fontFiles, pruned }
}

// ── command line ──

function main(argv) {
  const opt = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 ? argv[i + 1] : fallback
  }
  const root = path.resolve(expandHome(opt('root', '~/autoamb-library')))
  const seeds = argv.flatMap((a, i) => (a === '--seed' && argv[i + 1] ? [path.resolve(expandHome(argv[i + 1]))] : [])).filter((d) => fs.existsSync(d))
  const inRoot = (p) => (p == null ? null : path.resolve(root, expandHome(p)))
  const cmd = argv[0]
  const manifest = () => {
    const m = readJson(inRoot(opt('manifest')))
    if (!m?.files) throw new Error('--manifest: no manifest there')
    return m
  }
  // The uploaded manifest is done with once a release has these files.
  const done = (r) => (fs.rmSync(inRoot(opt('manifest')), { force: true }), r)
  if (cmd === 'plan') {
    const r = plan(root, manifest(), { seeds })
    return r.upToDate ? done(r) : r
  }
  if (cmd === 'commit')
    return done(commit(root, manifest(), { tar: inRoot(opt('tar')), cache: inRoot(opt('cache')), fonts: inRoot(opt('fonts')), runs: inRoot(opt('runs')), keep: parseInt(opt('keep', '3'), 10) }))
  if (cmd === 'receive') return receive(root, manifest(), inRoot(opt('tar')))
  if (cmd === 'discard') {
    fs.rmSync(inRoot(opt('tar')), { force: true })
    return { discarded: true }
  }
  if (cmd === 'current') return { release: currentRelease(root)?.name ?? null }
  throw new Error(`unknown command ${cmd ?? '(none)'}: plan, receive, commit, discard or current`)
}

const self = fileURLToPath(import.meta.url)
if (process.argv[1] && path.resolve(process.argv[1]) === self) {
  try {
    process.stdout.write(JSON.stringify(main(process.argv.slice(2))) + '\n')
  } catch (err) {
    console.error(`host-release: ${err.message}`)
    process.exit(1)
  }
}
