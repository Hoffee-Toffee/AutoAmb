/**
 * Runs the Studio server (src/studio/server.js) as a child process over a
 * temporary copy of a project, for integration tests of its HTTP API.
 *
 * The copy holds project.json, tags.json and layers/*.json, so saves, history
 * and marks are written to the copy, never the real project. Its cache/ (file
 * measurements, read-only otherwise) is copied too: without it the server
 * measures the whole library with FFmpeg again, which takes many minutes.
 * The audio library is still found by name (local settings) and only read.
 */
import { spawn } from 'child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { REPO } from '../../src/project/load.js'

/** Copy a project's own files (and its measurement cache) to a new temp dir. */
export function copyProject(src, { cache = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autoamb-studio-'))
  for (const f of ['project.json', 'tags.json']) cpSync(path.join(src, f), path.join(dir, f))
  // The listed files' fingerprints, so moved files are found again.
  if (existsSync(path.join(src, 'files.json'))) cpSync(path.join(src, 'files.json'), path.join(dir, 'files.json'))
  mkdirSync(path.join(dir, 'layers'))
  for (const f of readdirSync(path.join(src, 'layers')).filter((f) => f.endsWith('.json'))) {
    cpSync(path.join(src, 'layers', f), path.join(dir, 'layers', f))
  }
  // Its streams (stream.json and the images in stream/).
  if (existsSync(path.join(src, 'stream.json'))) cpSync(path.join(src, 'stream.json'), path.join(dir, 'stream.json'))
  if (existsSync(path.join(src, 'stream'))) cpSync(path.join(src, 'stream'), path.join(dir, 'stream'), { recursive: true })
  if (cache && existsSync(path.join(src, 'cache'))) cpSync(path.join(src, 'cache'), path.join(dir, 'cache'), { recursive: true })
  return dir
}

/**
 * The published layers of a project that have no measurement cache (cache/<layer>_audio_cache.json). The
 * cache is content, not in git (a fresh checkout or worktree has none, and new layers have none
 * until the Studio measures them): the reels and the mix then measure their files first, which
 * takes many minutes. Tests that need measurements skip with this as the reason.
 */
export function uncachedLayers(src) {
  // Published layers only: the mix and the reels measure those (unpublished ones on demand).
  const layers = readdirSync(path.join(src, 'layers')).filter((f) => f.endsWith('.json') && JSON.parse(readFileSync(path.join(src, 'layers', f), 'utf8')).status === 'published').map((f) => f.slice(0, -5))
  return layers.filter((l) => !existsSync(path.join(src, 'cache', `${l}_audio_cache.json`)))
}
export const cacheReason = (src) => {
  const missing = uncachedLayers(src)
  // A few new layers measure in seconds; a fresh checkout (none cached) takes many minutes.
  if (missing.length <= 5) return null
  return `${missing.length} layer(s) of ${path.basename(src)} have no measurement cache (e.g. ${missing.slice(0, 3).join(', ')}): open the project in the Studio once to measure them, then run these tests`
}

const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer()
    s.once('error', () => resolve(false))
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
  })

async function freePort() {
  for (let i = 0; i < 50; i++) {
    const port = 5190 + Math.floor(Math.random() * 800)
    if (await portFree(port)) return port
  }
  throw new Error('no free port in 5190-5989')
}

/**
 * Start the server on `project` and wait until GET /api/stamp answers.
 * Returns { base, port, get, post, put, stop, log }.
 */
export async function startStudio(project, { timeout = 30_000 } = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, [path.join(REPO, 'src/studio/server.js'), '--port', String(port), '--project', project], {
    cwd: REPO,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = []
  child.stdout.on('data', (b) => log.push(String(b)))
  child.stderr.on('data', (b) => log.push(String(b)))
  let exited = null
  child.on('exit', (code) => (exited = code))

  const base = `http://127.0.0.1:${port}`
  const request = async (method, route, body) => {
    const res = await fetch(base + route, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const type = res.headers.get('content-type') ?? ''
    const data = type.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, headers: res.headers, data }
  }

  const until = Date.now() + timeout
  for (;;) {
    if (exited !== null) throw new Error(`studio server exited (${exited}):\n${log.join('')}`)
    try {
      const r = await request('GET', '/api/stamp')
      if (r.status === 200) break
    } catch {}
    if (Date.now() > until) {
      child.kill()
      throw new Error(`studio server didn't answer in ${timeout} ms:\n${log.join('')}`)
    }
    await new Promise((r) => setTimeout(r, 200))
  }

  return {
    base,
    port,
    log,
    get: (route) => request('GET', route),
    post: (route, body) => request('POST', route, body),
    put: (route, body) => request('PUT', route, body),
    stop: () =>
      new Promise((resolve) => {
        if (exited !== null) return resolve()
        child.once('exit', () => resolve())
        child.kill()
      }),
  }
}

/** Remove a temp project copy (retrying: Windows may hold a file briefly after the server exits). */
export function removeCopy(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
