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
 *
 * What it sends: the project's config (content releases), the files the layers use (as host-bundle),
 * <project>/cache, and the fonts stream.json uses that can't be in git (to ~/.fonts on the host,
 * never into the repo). The first content release of a project links what the host already has at
 * the same paths in ~/autoamb-library/current (or ~/autoamb-library), so moving a project costs nothing.
 * How: a manifest (path, size, id) goes first; the host hard-links every file it already has
 * into the new release and answers with what's missing; those go as one tar, made on the fly
 * (the same bytes every time), appended to the host's copy, so a retry carries on from the byte
 * the host has. No rsync needed (this PC has none).
 */
import { spawn } from 'child_process'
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
export function transport({ host = null, local = null, root = '~/autoamb-library' }) {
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
  for (const rel of filesUnder(cacheDir)) items.push({ rel: `cache/${rel}`, file: path.join(cacheDir, ...rel.split('/')) })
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
  return { items, problems }
}

/**
 * Sync: plan on the host, send what's missing (resuming, capped, retried), commit.
 * Returns the host's commit answer (or the plan, with --dry-run / when up to date).
 */
export async function sync({ items, project, host, local, root = '~/autoamb-library', content = false, seeds = [], repo = '~/AutoAmb', limit = 100, keep = 3, dryRun = false, uploadOnly = false, retryWait = 15_000, maxFailures = 20, log = console.log }) {
  const t = transport({ host, local, root })
  const manifest = { version: MANIFEST_VERSION, project, files: Object.fromEntries(items.map((it) => [it.rel, { size: it.size, id: it.id }])) }
  const hash = manifestHash(manifest)
  const total = items.reduce((s, it) => s + it.size, 0)
  log(`${items.length} files, ${mb(total)} (release ${hash}) → ${t.where}`)
  await t.write('host-release.mjs', fs.readFileSync(RELEASE_SCRIPT))
  const manifestRel = `incoming/${hash}.json`
  await t.write(manifestRel, Buffer.from(JSON.stringify(manifest)))

  const planArgs = ['plan', '--manifest', manifestRel, ...seeds.flatMap((s) => ['--seed', s])]
  let plan = await t.release(planArgs)
  if (plan.upToDate) {
    log(`Up to date: the host's current release (${plan.release}) has these files.`)
    return plan
  }
  const byRel = new Map(items.map((it) => [it.rel, it]))
  const needed = plan.needed.map((rel) => byRel.get(rel))
  const tar = tarStream(needed)
  const tarName = `${sha(JSON.stringify(needed.map((it) => [it.rel, it.size, it.id, it.mtimeMs]))).slice(0, 12)}.tar`
  const tarRel = `incoming/${tarName}`
  const neededBytes = needed.reduce((s, it) => s + it.size, 0)
  log(`The host has ${plan.linked + plan.kept} of them already; to send: ${needed.length} file(s), ${mb(neededBytes)}`)
  if (dryRun) {
    for (const it of needed.slice(0, 50)) log(`  ${it.rel} (${mb(it.size)})`)
    if (needed.length > 50) log(`  … and ${needed.length - 50} more`)
    return plan
  }

  if (needed.length) {
    const rate = limit > 0 ? limit * 1000 : 0
    let failures = 0
    for (;;) {
      let offset = plan.incoming?.[tarName] ?? 0
      if (offset > tar.size) {
        await t.release(['discard', '--tar', tarRel])
        offset = 0
      }
      if (offset === tar.size) break
      const left = tar.size - offset
      log(`${offset ? 'Resuming' : 'Sending'}: ${mb(left)} to go${rate ? ` at up to ${limit} KB/s (about ${Math.ceil(left / rate / 60)} min)` : ''}`)
      const progress = { sent: 0 }
      const shown = setInterval(() => {
        const done = offset + progress.sent
        log(`  ${mb(done)} of ${mb(tar.size)} (${((done / tar.size) * 100).toFixed(0)} %)`)
      }, 30_000)
      try {
        await t.append(tarRel, throttle(tar.from(offset), rate, progress))
      } catch (err) {
        log(`  ${err.message}`)
      } finally {
        clearInterval(shown)
      }
      failures = progress.sent > 0 ? 0 : failures + 1
      plan = await t.release(planArgs).catch((err) => {
        log(`  ${err.message}`)
        return plan
      })
      if ((plan.incoming?.[tarName] ?? 0) === tar.size) break
      if (failures > maxFailures) throw new Error(`gave up after ${maxFailures} tries in a row with no progress; run it again to carry on`)
      log(`  trying again in ${retryWait / 1000} s`)
      await sleep(retryWait)
    }
  }

  if (uploadOnly) {
    log(`Sent; not switched to it (--upload-only). Run again without --upload-only to switch.`)
    return { ...plan, uploaded: true }
  }
  const projectDir = `${repo.replace(/\/+$/, '')}/projects/${project}`
  const res = await t.release([
    'commit', '--manifest', manifestRel, ...(needed.length ? ['--tar', tarRel] : []),
    ...(local ? [] : [...(content ? [] : ['--cache', `${projectDir}/cache`]), '--fonts', '~/.fonts', '--runs', `${repo.replace(/\/+$/, '')}/out/stream`]),
    '--keep', String(keep),
  ])
  log(`Release ${res.release} is current: ${res.files} files, ${mb(res.bytes)}${res.pruned.length ? `; removed ${res.pruned.join(', ')}` : ''}`)
  return res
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
  const { items, problems } = await hostManifest(projectDir, { content })
  for (const p of problems) console.log(`  note: ${p}`)
  try {
    const res = await sync({
      items, project, host, local, content, root,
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
