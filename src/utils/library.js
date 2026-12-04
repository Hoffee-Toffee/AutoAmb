/**
 * The audio library as a set of files (LIBRARY-SPEC.md): every file is a path
 * relative to the library root ('nec/roar 01.ogg', forward slashes) plus a
 * fingerprint, so a file that was moved or renamed is found again.
 *
 *   fingerprint(file)          size + SHA-1 of the first and last 64 KB
 *   libraryIndex(root, cache)  every audio file under root: path → { id, size, mtimeMs },
 *                              kept in <cache>/library-index.json and refreshed by size + mtime
 *   searchLibrary(index, q)    plain text search (all words, any order), `bin` left out unless asked
 *
 * Nothing here changes the library itself.
 */
import { promises as fs, createReadStream } from 'fs'
import { createHash } from 'crypto'
import path from 'path'

export const AUDIO_EXT = /\.(ogg|mp3|wav|flac|m4a|opus)$/i
/** Folders that general searches leave out (they stay reachable when asked for). */
export const HIDDEN_FOLDERS = ['bin']
const EDGE = 64 * 1024
const INDEX_VERSION = 1

/** A library path in its stored form: forward slashes, no leading slash. */
export const toLibPath = (p) => p.split(path.sep).join('/').replace(/^\/+/, '')
/** The folder part of a library path ('' at the root). */
export const folderOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
/** The file name part of a library path. */
export const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1)

async function readRange(file, start, length) {
  if (length <= 0) return Buffer.alloc(0)
  const chunks = []
  await new Promise((resolve, reject) => {
    createReadStream(file, { start, end: start + length - 1 })
      .on('data', (c) => chunks.push(c))
      // 'close', not 'end': the file must be closed before anything may move it (Windows).
      .on('close', resolve)
      .on('error', reject)
  })
  return Buffer.concat(chunks)
}

/** A quick content fingerprint: the same bytes give the same id wherever the file is. */
export async function fingerprint(file, size) {
  const n = size ?? (await fs.stat(file)).size
  const h = createHash('sha1')
  h.update(String(n))
  h.update(await readRange(file, 0, Math.min(EDGE, n)))
  if (n > EDGE) h.update(await readRange(file, Math.max(EDGE, n - EDGE), Math.min(EDGE, n - EDGE)))
  return h.digest('hex').slice(0, 16)
}

/** Every audio file under `root` (recursively), as library paths. */
async function walk(root) {
  const out = []
  const visit = async (rel) => {
    let entries
    try {
      entries = await fs.readdir(path.join(root, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await visit(p)
      else if (e.isFile() && AUDIO_EXT.test(e.name)) out.push(p)
    }
  }
  await visit('')
  return out.sort()
}

/** Run `fn` over `items`, `n` at a time. */
async function pool(items, n, fn) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++])
  }))
}

const indexes = new Map()

/**
 * The library index: { root, files: Map(path → { id, size, mtimeMs }), byId(id) → paths }.
 * Only new or changed files (by size + mtime) are read. Indexes are shared per root;
 * pass `refresh` to look at the disk again.
 */
export async function libraryIndex(root, cacheDir, { refresh = false } = {}) {
  const known = indexes.get(root)
  if (known && !refresh) return known
  const cacheFile = cacheDir ? path.join(cacheDir, 'library-index.json') : null
  let saved = {}
  if (known) saved = Object.fromEntries(known.files)
  else if (cacheFile) {
    try {
      const parsed = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
      if (parsed.version === INDEX_VERSION && parsed.root === root) saved = parsed.files
    } catch {}
  }
  const paths = await walk(root)
  const files = new Map()
  let changed = Object.keys(saved).length !== paths.length
  await pool(paths, 16, async (p) => {
    const st = await fs.stat(path.join(root, p)).catch(() => null)
    if (!st) return
    const old = saved[p]
    if (old && old.size === st.size && old.mtimeMs === st.mtimeMs) {
      files.set(p, old)
      return
    }
    changed = true
    files.set(p, { id: await fingerprint(path.join(root, p), st.size), size: st.size, mtimeMs: st.mtimeMs })
  })
  const sorted = new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  const ids = new Map()
  for (const [p, f] of sorted) (ids.get(f.id) ?? ids.set(f.id, []).get(f.id)).push(p)
  const index = { root, files: sorted, byId: (id) => ids.get(id) ?? [] }
  indexes.set(root, index)
  if (cacheFile && changed) {
    await fs.mkdir(cacheDir, { recursive: true })
    await fs.writeFile(cacheFile, JSON.stringify({ version: INDEX_VERSION, root, files: Object.fromEntries(sorted) }))
  }
  return index
}

/** The shared index for a root as it is now (null if none was built). */
export const indexOfRoot = (root) => indexes.get(root) ?? null

/** Forget the shared index for a root (after the Studio moves files). */
export function dropIndex(root) {
  indexes.delete(root)
}

/** Whether a path is inside one of the hidden folders (bin). */
export const isHidden = (p) => HIDDEN_FOLDERS.some((h) => p === h || p.startsWith(`${h}/`))

/**
 * Plain text search: every word of `q` appears in the path (any order, any
 * case). `under`: only inside this folder ('' = the whole library). Hidden
 * folders (bin) are left out unless `under` is inside one or `hidden` is set.
 */
export function searchLibrary(index, q = '', { under = '', hidden = false, limit = 500 } = {}) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const prefix = under ? `${under.replace(/\/+$/, '')}/` : ''
  const showHidden = hidden || (under && isHidden(under))
  const out = []
  let total = 0
  for (const [p, f] of index.files) {
    if (prefix && !p.startsWith(prefix)) continue
    if (!showHidden && isHidden(p)) continue
    const low = p.toLowerCase()
    if (!words.every((w) => low.includes(w))) continue
    total++
    if (out.length < limit) out.push({ path: p, ...f })
  }
  return { total, files: out }
}

/** The folder tree: [{ path, files }] for every folder holding audio (counts include subfolders). */
export function libraryFolders(index) {
  const counts = new Map()
  for (const p of index.files.keys()) {
    let f = folderOf(p)
    while (true) {
      counts.set(f, (counts.get(f) ?? 0) + 1)
      if (!f) break
      f = folderOf(f)
    }
  }
  return [...counts].map(([p, files]) => ({ path: p, files, hidden: isHidden(p) })).sort((a, b) => (a.path < b.path ? -1 : 1))
}

/**
 * Where each listed file is now: { found: path → path, moved: { old: new }, missing: [old] }.
 * A listed path that isn't on disk is looked up by its id (from `ids`, path → id).
 */
export async function resolveListed(root, cacheDir, listed, ids = {}) {
  const found = new Map()
  const moved = {}
  const missing = []
  let index = null
  for (const p of listed) {
    if (found.has(p)) continue
    const st = await fs.stat(path.join(root, p)).catch(() => null)
    if (st?.isFile()) {
      found.set(p, p)
      continue
    }
    const id = ids[p]
    if (id) {
      index ??= await libraryIndex(root, cacheDir, { refresh: true })
      // Prefer a file outside bin that isn't listed itself (a reject in bin
      // may have the same bytes), then any outside bin, then bin.
      const all = index.byId(id)
      const now = all.find((q) => !isHidden(q) && !listed.includes(q)) ?? all.find((q) => !isHidden(q)) ?? all[0]
      if (now) {
        found.set(p, now)
        moved[p] = now
        continue
      }
    }
    missing.push(p)
  }
  return { found, moved, missing }
}
