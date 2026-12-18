/**
 * Publish a project to a stream host: its content release, the project's config, cache and the audio
 * its layers use (HOSTING-SPEC §10). Only what changed is sent, slowly enough that the connection
 * stays usable, and a dropped connection resumes where it stopped. The host gets a new release next
 * to the one its streams are playing (scripts/host-release.js), and switches to it once every file is
 * checked. A running stream keeps the release it started with; the next deploy run (within 10
 * minutes) hands it over to the new one (ORACLE.md "Deploys"). A stream started after it plays it.
 *
 *   npm run host-sync -- --host ubuntu@168.138.11.219 [--limit 100] [--dry-run]
 *
 *   --host <user@host>  over ssh (your ssh keys or ~/.ssh/config, as for scp)
 *   --limit <KB/s>      upload cap (default 100, about 0.8 Mbit/s; 0: none)
 *   --dry-run           say what would be sent, send nothing
 *   --upload-only       send what's missing but don't switch to it: the host keeps playing its current
 *                       release. Run again without it to switch (nothing is sent again if the project
 *                       hasn't changed; a change in between means a new upload)
 *   --project <dir>     the project (default: as everywhere else)
 *   --root <dir>        the host's folder for this project (default ~/autoamb-content/<project>;
 *                       with --library, ~/autoamb-library)
 *   --library           the old library release: audio, cache and fonts only, for a project the host
 *                       runs from its checkout (the cache goes into the checkout's project)
 *   --repo <dir>        the host's checkout (default ~/AutoAmb)
 *   --keep <n>          releases kept on the host (default 3; never one a running stream reads)
 *   --local <dir>       a folder on this machine plays the host's library folder (to try it out)
 *   --any-code          switch even if the host doesn't run the code this was made with (it
 *                       waits for main's, up to 30 min; for a branch's, it sends without switching)
 *   --force             send even when a layer uses a file that isn't on this machine (it is left out)
 *
 * What it sends: the project's config (content releases), the files the layers use (as host-bundle),
 * <project>/cache, and the fonts stream.json uses that can't be in git (to ~/.fonts on the host,
 * never into the repo). The first content release of a project links what the host already has at
 * the same paths in ~/autoamb-library/current (or ~/autoamb-library), so moving a project costs nothing.
 * How: a manifest (path, size, id) goes first; the host hard-links every file it already has
 * into the new release and answers with what's missing. Those go in batches of about 16 MB, each a
 * tar made on the fly (the same bytes every time) and appended to the host's copy, so a retry
 * carries on from the byte the host has. The host files each batch by content in <root>/store, so
 * a batch that landed is never sent again, even if the project changes before the upload ends.
 * Every step is retried when the connection or the host drops (for up to 30 minutes), and a switch
 * whose answer was lost is checked rather than redone. Nothing is sent while a layer uses a file
 * that is missing here, unless --force. No rsync needed (this PC has none).
 */
import { execFileSync, spawn } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { fileURLToPath } from 'url'
import { fileId, manifestHash, tarStream, MANIFEST_VERSION, CONFIG_FILES, CONFIG_DIRS } from './host-release.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const RELEASE_SCRIPT = path.join(ROOT, 'scripts', 'host-release.js')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mb = (b) => `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`
const sha = (s) => createHash('sha1').update(s).digest('hex')
/** A word for a POSIX shell. */
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

/** Run a process: { code, stdout }. `input`: a Buffer, or an async iterable of Buffers. */
function run(cmd, args, input = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    const out = []
    child.stdout.on('data', (d) => out.push(d))
    child.on('error', reject)
    const exited = new Promise((r) => child.on('close', (code) => r(code)))
    const fed = input == null ? (child.stdin.end(), Promise.resolve()) : Buffer.isBuffer(input) ? (child.stdin.end(input), Promise.resolve()) : pipeline(Readable.from(input), child.stdin)
    Promise.allSettled([fed, exited]).then(([f, e]) => {
      const code = e.value
      if (code === 0 && f.status === 'rejected') return reject(f.reason)
      resolve({ code, stdout: Buffer.concat(out).toString('utf8') })
    })
  })
}

/**
 * The host, over ssh, or a local folder standing in for it (`local`): run host-release there,
 * write a file, append to one. Paths are inside the library folder.
 */
export function transport({ host = null, local = null, root = '~/autoamb-library', repo = '~/AutoAmb' }) {
  if (local) {
    const dir = path.resolve(local)
    const at = (rel) => path.join(dir, ...rel.split('/'))
    return {
      where: dir,
      root: dir,
      async release(args) {
        const r = await run(process.execPath, [at('host-release.mjs'), ...args, '--root', dir])
        if (r.code !== 0) throw new Error(`host-release ${args[0]} failed`)
        return JSON.parse(r.stdout)
      },
      async write(rel, buf) {
        fs.mkdirSync(path.dirname(at(rel)), { recursive: true })
        fs.writeFileSync(at(rel), buf)
      },
      async append(rel, chunks) {
        fs.mkdirSync(path.dirname(at(rel)), { recursive: true })
        await pipeline(Readable.from(chunks), fs.createWriteStream(at(rel), { flags: 'a' }))
      },
    }
  }
  // ~/x: the shell expands the ~ (quoted, it wouldn't).
  const sh = (p) => (p.startsWith('~/') ? `~/${q(p.slice(2))}` : q(p))
  const ssh = (command, input) => run('ssh', ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', host, command], input)
  const file = (rel) => `${sh(root)}/${q(rel)}`
  return {
    where: `${host}:${root}`,
    root,
    async release(args) {
      const r = await ssh(`node ${sh(root)}/host-release.mjs ${[...args, '--root', root].map(q).join(' ')}`)
      if (r.code !== 0) throw new Error(`host-release ${args[0]} failed on ${host} (exit ${r.code})`)
      return JSON.parse(r.stdout)
    },
    async write(rel, buf) {
      const r = await ssh(`mkdir -p "$(dirname ${file(rel)})" && cat > ${file(rel)}`, buf)
      if (r.code !== 0) throw new Error(`couldn't write ${rel} on ${host} (ssh exit ${r.code})`)
    },
    async append(rel, chunks) {
      const r = await ssh(`mkdir -p "$(dirname ${file(rel)})" && cat >> ${file(rel)}`, chunks)
      if (r.code !== 0) throw new Error(`the upload stopped (ssh exit ${r.code})`)
    },
    /** Whether the host's checkout runs commit `sha` (or a later one). */
    async hasCode(sha) {
      const r = await ssh(`git -C ${sh(repo)} merge-base --is-ancestor ${q(sha)} HEAD`)
      if (r.code === 255) throw new Error(`ssh to ${host} failed`)
      return r.code === 0
    },
    /** Starts the host's deploy now (it moves the streams to the new release) instead of within 10 minutes. */
    async deployNow() {
      const r = await ssh('sudo -n systemctl start --no-block autoamb-deploy.service')
      return r.code === 0
    },
  }
}

/** Bytes from `gen`, at most `bytesPerSecond` (0: as fast as it goes), counting into `progress.sent`. */
export async function* throttle(gen, bytesPerSecond, progress = { sent: 0 }) {
  const t0 = Date.now()
  let n = 0
  for await (const b of gen) {
    for (let i = 0; i < b.length; i += 16 * 1024) {
      const piece = b.subarray(i, i + 16 * 1024)
      n += piece.length
      if (bytesPerSecond > 0) {
        const wait = t0 + (n / bytesPerSecond) * 1000 - Date.now()
        if (wait > 0) await sleep(wait)
      }
      progress.sent += piece.length
      yield piece
    }
  }
}

/** The files to send for a project: [{ rel, file, size, mtimeMs, id }] (sorted), and problems. */
export async function hostManifest(projectDir, { content = true } = {}) {
  const { loadProject } = await import('../src/project/load.js')
  const { hostFonts, usedAudio, filesUnder } = await import('./host-files.js')
  const mainConfig = loadProject(projectDir)
  const { files: audio, problems } = await usedAudio(mainConfig)
  const items = []
  for (const [rel, file] of audio) items.push({ rel: `audio/${rel}`, file })
  const cacheDir = path.join(projectDir, 'cache')
  // A layer's cache only while the layer exists (a deleted layer's would be sent for nothing).
  const layerNames = new Set(Object.keys(mainConfig.layers ?? {}))
  for (const rel of filesUnder(cacheDir)) {
    const m = /^([^/]+)_audio_cache\.json$/.exec(rel)
    if (m && !layerNames.has(m[1])) continue
    items.push({ rel: `cache/${rel}`, file: path.join(cacheDir, ...rel.split('/')) })
  }
  const fonts = hostFonts(projectDir)
  for (const name of fonts.missing) problems.push(`font ${name} isn't on this machine: the host falls back, as here`)
  for (const file of fonts.files) items.push({ rel: `fonts/${path.basename(file)}`, file })
  if (content) {
    for (const name of CONFIG_FILES) if (fs.existsSync(path.join(projectDir, name))) items.push({ rel: name, file: path.join(projectDir, name) })
    for (const d of CONFIG_DIRS) for (const rel of filesUnder(path.join(projectDir, d))) items.push({ rel: `${d}/${rel}`, file: path.join(projectDir, d, ...rel.split('/')) })
    if (!fs.existsSync(path.join(projectDir, 'project.json'))) problems.push('no project.json: not a project folder')
  }
  for (const it of items) {
    const st = fs.statSync(it.file)
    it.size = st.size
    it.mtimeMs = st.mtimeMs
    it.id = fileId(it.rel, it.file, it.size)
  }
  items.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  // Blocking: a layer that plays files the project doesn't have (the host would refuse the release).
  const blocking = problems.filter((p) => / not found \(left out\)$/.test(p))
  return { items, problems, blocking }
}

/** How long a sync waits for a host that stopped answering (a restart, a dropped connection) before giving up. */
export const PATIENCE_MS = 30 * 60e3

/**
 * Run a step on the host again until it works: the host may restart or the connection drop at any
 * moment. Waits retryWait, doubling to 2 min; gives up after `patience` without a success.
 */
export async function retrying(what, fn, { log = console.log, retryWait = 15_000, patience = PATIENCE_MS } = {}) {
  const t0 = Date.now()
  let wait = retryWait
  for (;;) {
    try {
      return await fn()
    } catch (err) {
      if (Date.now() - t0 + wait > patience) throw new Error(`${what}: ${err.message}; gave up after ${Math.round((Date.now() - t0) / 60e3)} min (run it again to carry on)`)
      log(`  ${what}: ${err.message}; trying again in ${Math.round(wait / 1000)} s`)
      await sleep(wait)
      wait = Math.min(wait * 2, 120_000)
    }
  }
}

/** Size of an upload batch: unpacked on the host as soon as it's in. */
export const BATCH_BYTES = 16e6

/** The files in order, cut into batches of about `bytes` (a bigger file is a batch of its own). */
export function batches(items, bytes = BATCH_BYTES) {
  const out = []
  let cur = []
  let size = 0
  for (const it of items) {
    if (cur.length && size + it.size > bytes) {
      out.push(cur)
      cur = []
      size = 0
    }
    cur.push(it)
    size += it.size
  }
  if (cur.length) out.push(cur)
  return out
}

/** Append one batch's tar to the host's copy, resuming from what it has; retried while it makes progress. */
async function sendTar({ t, tarRel, tar, plan, planArgs, rate, progress, log, retryWait, patience }) {
  const name = tarRel.split('/').pop()
  let stuckSince = null
  let wait = retryWait
  let have = plan.incoming?.[name] ?? 0
  for (;;) {
    if (have > tar.size) {
      await retrying('discard', () => t.release(['discard', '--tar', tarRel]), { log, retryWait, patience })
      have = 0
    }
    if (have === tar.size) return
    if (have || progress.sent === 0) log(`${have ? 'Resuming' : 'Sending'}: ${mb(progress.total - progress.sent)} to go${rate ? ` at up to ${rate / 1000} KB/s` : ''}`)
    const before = progress.sent
    const shown = setInterval(() => {
      const secs = (Date.now() - progress.at) / 1000
      const speed = progress.sent / Math.max(1, secs)
      const left = progress.total - progress.sent
      log(`  ${mb(progress.sent)} of ${mb(progress.total)} (${((progress.sent / Math.max(1, progress.total)) * 100).toFixed(0)} %)${speed > 0 ? `, about ${Math.ceil(left / speed / 60)} min to go at ${Math.round(speed / 1000)} KB/s` : ''}`)
    }, 30_000)
    try {
      await t.append(tarRel, throttle(tar.from(have), rate, progress))
    } catch (err) {
      log(`  ${err.message}`)
    } finally {
      clearInterval(shown)
    }
    if (progress.sent > before) {
      stuckSince = null
      wait = retryWait
    } else stuckSince ??= Date.now()
    // What the host really has (it may be down: then wait and ask again).
    const p = await retrying('checking the upload', () => t.release(planArgs), { log, retryWait, patience })
    have = p.incoming?.[name] ?? 0
    if (have === tar.size) return
    if (stuckSince && Date.now() - stuckSince > patience) throw new Error(`no progress for ${Math.round(patience / 60e3)} min; run it again to carry on`)
    log(`  trying again in ${Math.round(wait / 1000)} s`)
    await sleep(wait)
    wait = Math.min(wait * 2, 120_000)
  }
}

/**
 * Sync: plan on the host, send what's missing (resuming, capped, retried), commit.
 * Returns the host's commit answer (or the plan, with --dry-run / when up to date).
 */
export async function sync({ items, project, host, local, root = '~/autoamb-library', content = false, seeds = [], repo = '~/AutoAmb', limit = 100, keep = 3, dryRun = false, uploadOnly = false, code = null, codeWait = 30 * 60_000, codePoll = 60_000, batchBytes = BATCH_BYTES, retryWait = 15_000, patience = PATIENCE_MS, log = console.log, via = null }) {
  const t = via ?? transport({ host, local, root, repo })
  const step = (what, fn) => retrying(what, fn, { log, retryWait, patience })
  const manifest = { version: MANIFEST_VERSION, project, files: Object.fromEntries(items.map((it) => [it.rel, { size: it.size, id: it.id }])) }
  const hash = manifestHash(manifest)
  const total = items.reduce((s, it) => s + it.size, 0)
  log(`${items.length} files, ${mb(total)} (release ${hash}) → ${t.where}`)
  await step('sending host-release', () => t.write('host-release.mjs', fs.readFileSync(RELEASE_SCRIPT)))
  const manifestRel = `incoming/${hash}.json`
  const putManifest = () => step('sending the manifest', () => t.write(manifestRel, Buffer.from(JSON.stringify(manifest))))
  await putManifest()

  const planArgs = ['plan', '--manifest', manifestRel, ...seeds.flatMap((s) => ['--seed', s])]
  let plan = await step('planning', () => t.release(planArgs))
  if (plan.upToDate) {
    log(`Up to date: the host's current release (${plan.release}) has these files.`)
    return plan
  }
  const byRel = new Map(items.map((it) => [it.rel, it]))
  let needed = plan.needed.map((rel) => byRel.get(rel))
  const neededBytes = needed.reduce((s, it) => s + it.size, 0)
  log(`The host has ${plan.linked + plan.kept} of them already; to send: ${needed.length} file(s), ${mb(neededBytes)}`)
  if (dryRun) {
    for (const it of needed.slice(0, 50)) log(`  ${it.rel} (${mb(it.size)})`)
    if (needed.length > 50) log(`  … and ${needed.length - 50} more`)
    return plan
  }

  // Sent in batches; each is unpacked into the host's store as soon as it's in, kept by content, so
  // an upload cut short or a project changed meanwhile never sends a received file again.
  const rate = limit > 0 ? limit * 1000 : 0
  const progress = { sent: 0, total: neededBytes, at: Date.now() }
  for (let round = 0; needed.length; round++) {
    if (round > 3) throw new Error('the host still lacks files after several rounds; run it again')
    for (const batch of batches(needed, batchBytes)) {
      const tar = tarStream(batch)
      const tarRel = `incoming/${sha(JSON.stringify(batch.map((it) => [it.rel, it.size, it.id, it.mtimeMs]))).slice(0, 12)}.tar`
      await sendTar({ t, tarRel, tar, plan, planArgs, rate, progress, log, retryWait, patience })
      // Safe to repeat: a tar already unpacked (and removed) receives nothing.
      const got = await step('unpacking', () => t.release(['receive', '--manifest', manifestRel, '--tar', tarRel]))
      if (got.dropped?.length) log(`  ${got.dropped.length} file(s) arrived wrong and will be sent again: ${got.dropped.slice(0, 3).join(', ')}`)
    }
    plan = await step('planning', () => t.release(planArgs))
    if (plan.upToDate) break
    needed = plan.needed.map((rel) => byRel.get(rel))
  }

  // The host switches only once it runs the code this was made with (code: { sha, onMain }), so
  // content never goes live on code that can't read it. Code on main reaches the host within 10
  // minutes (its deploy), so that is waited for; code that isn't on main isn't.
  if (code && t.hasCode && !uploadOnly) {
    const short = code.sha.slice(0, 7)
    const check = () => step("checking the host's code", () => t.hasCode(code.sha))
    let has = await check()
    if (!has && code.onMain) {
      log(`The host doesn't run ${short} yet (it's on main, so it gets it within 10 minutes): waiting for it…`)
      for (const until = Date.now() + codeWait; !has && Date.now() < until; ) {
        await sleep(codePoll)
        has = await check()
      }
    }
    if (!has) {
      log(`Sent; not switched to it: the host doesn't run the code this was made with (${short}${code.onMain ? '' : ', not on main yet'}). Run again once it does: nothing is sent again.`)
      return { ...plan, uploaded: true, waitingFor: code.sha }
    }
  }
  if (uploadOnly) {
    log(`Sent; not switched to it (--upload-only). Run again without --upload-only to switch: it sends nothing it has.`)
    return { ...plan, uploaded: true }
  }
  const projectDir = `${repo.replace(/\/+$/, '')}/projects/${project}`
  const commitArgs = [
    'commit', '--manifest', manifestRel,
    ...(local ? [] : [...(content ? [] : ['--cache', `${projectDir}/cache`]), '--fonts', '~/.fonts', '--runs', `${repo.replace(/\/+$/, '')}/out/stream`]),
    '--keep', String(keep),
  ]
  const res = await step('switching', async () => {
    try {
      return await t.release(commitArgs)
    } catch (err) {
      // The switch may have happened with its answer lost: then the host's current release has
      // these files (the manifest is gone with it, so it's sent again to ask).
      const p = await (async () => {
        await t.write(manifestRel, Buffer.from(JSON.stringify(manifest)))
        return t.release(planArgs)
      })().catch(() => null)
      if (p?.upToDate) return { release: p.release, files: items.length, bytes: total, pruned: [] }
      throw err
    }
  })
  log(`Release ${res.release} is current: ${res.files} files, ${mb(res.bytes)}${res.pruned.length ? `; removed ${res.pruned.join(', ')}` : ''}`)
  // The streams move at the host's next deploy run; started now, it builds what the release needs
  // (the loop) and hands over without the wait. A failure only means the 10-minute timer does it.
  if (t.deployNow) {
    const started = await t.deployNow().catch(() => false)
    log(started ? 'The host is moving its streams to it now (builds the loop first if the picture changed).' : 'The host moves its streams to it within 10 minutes.')
  }
  return res
}

/**
 * The code a release made here needs on the host: { sha, onMain }. If the engine (src/) here is
 * main's as of where this branch left it, that main commit; if this branch changed it, this commit,
 * on main or not yet. Null outside git (no check).
 */
export function codeNeeded({ cwd = ROOT, log = console.log } = {}) {
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const ok = (...a) => { try { git(...a); return true } catch { return false } }
  try {
    try { git('fetch', '-q', 'origin', 'main') } catch {}
    const head = git('rev-parse', 'HEAD')
    if (!ok('diff', '--quiet', 'HEAD', '--', 'src')) log('Note: src/ has changes not committed here; the host runs without them.')
    const base = git('merge-base', 'HEAD', 'origin/main')
    if (ok('diff', '--quiet', base, head, '--', 'src')) return { sha: base, onMain: true }
    return { sha: head, onMain: ok('merge-base', '--is-ancestor', head, 'origin/main') }
  } catch {
    return null
  }
}

const self = fileURLToPath(import.meta.url)
if (process.argv[1] && path.resolve(process.argv[1]) === self) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? process.argv[i + 1] : fallback
  }
  const host = arg('host')
  const local = arg('local')
  if (!host && !local) {
    console.error('npm run host-sync -- --host <user@host>   (or --local <folder> to try it)')
    process.exit(1)
  }
  const { defaultProjectDir } = await import('../src/project/load.js')
  const projectDir = path.resolve(ROOT, arg('project', defaultProjectDir()))
  const project = path.basename(projectDir)
  const content = !process.argv.includes('--library')
  const root = arg('root', content ? `~/autoamb-content/${project}` : '~/autoamb-library')
  console.log(`Reading ${project}: ${content ? 'its config, ' : ''}the files its layers use, its cache and fonts…`)
  const { items, problems, blocking } = await hostManifest(projectDir, { content })
  for (const p of problems.filter((x) => !blocking.includes(x))) console.log(`  note: ${p}`)
  if (blocking.length && !process.argv.includes('--force')) {
    console.error(`Not sent: ${blocking.length} file(s) a layer plays aren't in the project, and the host would refuse the release:`)
    for (const p of blocking.slice(0, 20)) console.error(`  ${p}`)
    console.error('Fix the layers (or send anyway with --force).')
    process.exit(1)
  }
  const code = local || process.argv.includes('--any-code') ? null : codeNeeded()
  try {
    const res = await sync({
      items, project, host, local, content, root, code,
      seeds: content && !local ? ['~/autoamb-library/current', '~/autoamb-library'] : [],
      repo: arg('repo', '~/AutoAmb'),
      limit: Number(arg('limit', 100)),
      keep: parseInt(arg('keep', '3'), 10),
      dryRun: process.argv.includes('--dry-run'),
      uploadOnly: process.argv.includes('--upload-only'),
    })
    if (res.release && !res.upToDate && !res.uploaded && !process.argv.includes('--dry-run')) {
      console.log(content
        ? `Its running streams move to it at the next deploy check (every 10 min); a stream started now plays it (autoamb-stream@${project}.<stream>).`
        : `Streams move to it at the next deploy check (every 10 min), if the host's autoamb.local.json points at ${root}/current/audio (LINUX.md step 3).`)
    }
  } catch (err) {
    console.error(`host-sync: ${err.message}`)
    process.exit(1)
  }
}
