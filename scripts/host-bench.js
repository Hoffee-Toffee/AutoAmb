/**
 * Measure a machine as a stream host and write a report to commit (LINUX.md).
 *
 *   npm run host-bench [-- --label oracle-a1] [--quick] [--streams 6] [--minutes 5]
 *                      [--stream main] [--project projects/deadspace] [--skip-bench]
 *                      [--upload-mbps 40]
 *
 *   --label        names the report (default: the host name)
 *   --quick        a short pass: 2-minute runs, up to 3 streams, video without "with audio"
 *   --streams n    the most streams to try at once (default 8); stops earlier on trouble
 *   --minutes n    length of each real-time run (default 5)
 *   --stream s     the stream in stream.json to run (default main)
 *   --skip-bench   leave out stream-bench (audio workers, video segments)
 *   --upload-mbps  the host's measured upload, noted in the report (it isn't measured here)
 *
 * Steps:
 *   1. The machine: OS, CPU, cores, CPU quota (cgroup), memory, disk, Node, FFmpeg
 *      (version, encoders, drawtext), the library and the layer caches.
 *   2. stream-bench: audio chunks with 1, 2, 4 … workers (up to the threads), and
 *      15 s video segments (STREAM-SPEC 1.3).
 *   3. The stream's loop, built (or found in the cache) and timed.
 *   4. Streams at once: k = 1, 2, 3 … real-time dry runs of the stream together
 *      (null output: rendered, encoded and discarded, nothing sent), CPU and memory
 *      sampled every 2 s. Stops after the first k with an underrun, a late start or
 *      an error, or with any stream's chunks rendering under 1.25x real time. The
 *      estimate comes from that render speed (CPU % is noted, but rendering ahead
 *      comes in bursts that fill every core, so it says little about headroom).
 *
 * Writes bench-reports/<label>-<YYYY-MM-DD-HHMM>.json and .md.
 */
import { spawn, spawnSync } from 'child_process'
import { existsSync, readFileSync, readdirSync } from 'fs'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const flag = (name) => process.argv.includes(`--${name}`)
if (arg('project')) process.env.AUTOAMB_PROJECT = path.resolve(ROOT, arg('project'))

const quick = flag('quick')
const minutes = parseFloat(arg('minutes', quick ? '2' : '5'))
const maxStreams = parseInt(arg('streams', quick ? '3' : '8'), 10)
const streamName = arg('stream', 'main')
const label = String(arg('label', os.hostname())).replace(/[^a-z0-9_-]+/gi, '-')
const started = new Date()
const stamp = `${started.toISOString().slice(0, 10)}-${started.toISOString().slice(11, 16).replace(':', '')}`
const REPORTS = path.join(ROOT, 'bench-reports')
const base = path.join(REPORTS, `${label}-${stamp}`)

/** The render speed each stream should keep (above 1x, with room for slow chunks). */
const SAFE_SPEED = 1.25
const say = (...a) => console.log(...a)
const step = (s) => say(`\n━━ ${s} ━━`)

const { default: mainConfig } = await import('../src/config.js')
const { ffmpegPath } = await import('../src/utils/ffmpeg.js')
const { readStreamConfig, streamSettings, streamOutDir } = await import('../src/stream/config.js')
const projectDir = mainConfig.project.dir
const projectArg = path.relative(ROOT, projectDir).split(path.sep).join('/') || projectDir

const report = {
  label,
  created: started.toISOString(),
  quick,
  settings: { minutes, maxStreams, stream: streamName, project: projectArg },
  git: git('rev-parse --short HEAD'),
  machine: null,
  preflight: { warnings: [] },
  bench: null,
  loop: null,
  concurrent: [],
  estimate: null,
}

function git(cmd) {
  const r = spawnSync('git', cmd.split(' '), { cwd: ROOT, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}
const readText = (f) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return null
  }
}

// ── 1. the machine ──
step('1/4 The machine')
// Under `taskset` (e.g. 2 cores to stand in for a smaller host) only the allowed CPUs count:
// the worker sweep, the CPU sampling and the per-stream estimate all use them.
const allowedCpus = (() => {
  const list = readText('/proc/self/status')?.match(/^Cpus_allowed_list:\s*(\S+)/m)?.[1]
  if (!list) return null
  const out = []
  for (const part of list.split(',')) {
    const [a, b] = part.split('-').map(Number)
    for (let c = a; c <= (b ?? a); c++) out.push(c)
  }
  return out.length && out.length < os.cpus().length ? out : null
})()
const cpus = allowedCpus ? allowedCpus.map((c) => os.cpus()[c]) : os.cpus()
const osRelease = readText('/etc/os-release')
const cgroupCpu = readText('/sys/fs/cgroup/cpu.max')?.trim() ?? null // "max 100000" or "<quota> <period>"
let quotaCores = null
if (cgroupCpu && !cgroupCpu.startsWith('max')) {
  const [q, p] = cgroupCpu.split(/\s+/).map(Number)
  if (q > 0 && p > 0) quotaCores = q / p
}
let diskFreeGb = null
try {
  const s = await fs.statfs(ROOT)
  diskFreeGb = +((s.bavail * s.bsize) / 1e9).toFixed(1)
} catch {
  /* older Node */
}
const ff = spawnSync(ffmpegPath, ['-hide_banner', '-version'], { encoding: 'utf8' })
const ffEncoders = spawnSync(ffmpegPath, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? ''
const ffFilters = spawnSync(ffmpegPath, ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout ?? ''
const hasEncoder = (e) => new RegExp(`\\s${e}\\s`).test(ffEncoders)
report.machine = {
  host: os.hostname(),
  platform: process.platform,
  arch: process.arch,
  os: osRelease?.match(/^PRETTY_NAME="?([^"\n]+)/m)?.[1] ?? `${os.type()} ${os.release()}`,
  kernel: os.release(),
  cpu: cpus[0]?.model?.trim() ?? null,
  threads: cpus.length,
  allowedCpus,
  mhz: cpus[0]?.speed ?? null,
  cgroupCpu,
  quotaCores,
  memoryGb: +(os.totalmem() / 2 ** 30).toFixed(1),
  diskFreeGb,
  node: process.version,
  ffmpeg: { path: ffmpegPath, version: ff.stdout?.split('\n')[0] ?? `not found (${ff.error?.message ?? ff.status})` },
  encoders: ['libx264', 'h264_qsv', 'h264_vaapi', 'h264_nvenc', 'h264_v4l2m2m', 'aac'].filter(hasEncoder),
  drawtext: /\sdrawtext\s/.test(ffFilters),
  uploadMbps: arg('upload-mbps') ? parseFloat(arg('upload-mbps')) : null,
}
const m = report.machine
say(`${m.os} (${m.arch}), ${m.cpu}, ${m.threads} threads${quotaCores ? `, CPU quota ${quotaCores} cores` : ''}, ${m.memoryGb} GB, ${diskFreeGb ?? '?'} GB free`)
say(`Node ${m.node}; ${m.ffmpeg.version}; encoders compiled in: ${m.encoders.join(', ') || 'none'}; drawtext ${m.drawtext ? 'yes' : 'NO'}`)

const warn = (w) => {
  report.preflight.warnings.push(w)
  say(`  ! ${w}`)
}
if (ff.status !== 0) {
  warn(`FFmpeg doesn't run (${ffmpegPath}). Install it or set FFMPEG_PATH (LINUX.md).`)
  await writeReport()
  process.exit(1)
}
if (!hasEncoder('libx264')) warn('FFmpeg has no libx264: the loop can\'t be built')
if (!m.drawtext) warn('FFmpeg has no drawtext filter (needs libfreetype): the bar text can\'t be drawn')
const audioDir = mainConfig.config.audioDir
if (!audioDir || !existsSync(audioDir)) {
  warn(`The library for ${projectArg} isn't here (${audioDir ?? 'not set'}). See LINUX.md, "The audio".`)
  await writeReport()
  process.exit(1)
}
const cacheDir = mainConfig.config.cacheDir
const layerCaches = existsSync(cacheDir) ? readdirSync(cacheDir).filter((f) => f.endsWith('_audio_cache.json')).length : 0
const layerCount = Object.keys(mainConfig.layers).length
report.preflight.library = audioDir
report.preflight.layerCaches = `${layerCaches} of ${layerCount}`
if (layerCaches < layerCount) warn(`Only ${layerCaches} of ${layerCount} layer caches: the first load measures the missing layers' files (slow, once)`)

let stream
try {
  stream = streamSettings(readStreamConfig(projectDir).config, streamName)
} catch (err) {
  warn(`stream '${streamName}': ${err.message}`)
  await writeReport()
  process.exit(1)
}
const kbps = (b) => parseInt(String(b), 10) * (/m$/i.test(String(b)) ? 1000 : 1)
const streamKbps = kbps(stream.videoBitrate) + kbps(stream.audioBitrate)
report.settings.streamSettings = { size: stream.size, fps: stream.fps, videoBitrate: stream.videoBitrate, audioBitrate: stream.audioBitrate, mode: stream.mode }
report.settings.egressGbPerMonth = +((streamKbps * 1000 * 86400 * 30) / 8 / 1e9).toFixed(0)
say(`Stream ${streamName}: ${stream.size.join('×')} ${stream.fps} fps, ${stream.videoBitrate} + ${stream.audioBitrate} ≈ ${report.settings.egressGbPerMonth} GB a month sent per stream`)
await writeReport()

// ── 2. stream-bench ──
if (!flag('skip-bench')) {
  step('2/4 stream-bench (audio workers, video segments)')
  const threads = quotaCores ? Math.max(1, Math.round(quotaCores)) : cpus.length
  const workers = [...new Set([1, 2, 4, 8, 16].filter((n) => n <= threads).concat(threads >= 2 ? [threads] : []))].sort((a, b) => a - b)
  const json = path.join(ROOT, 'out/stream/bench', `host-bench-${process.pid}.json`)
  await fs.mkdir(path.dirname(json), { recursive: true })
  const args = [path.join(ROOT, 'scripts/stream-bench.js'), '--project', projectDir, '--workers', workers.join(','), '--json', json, ...(quick ? ['--quick'] : [])]
  const r = await runNode(args, { echo: true })
  report.bench = { exitCode: r.code, log: r.out.slice(-6000) }
  try {
    Object.assign(report.bench, JSON.parse(await fs.readFile(json, 'utf8')))
    await fs.unlink(json)
  } catch {
    warn('stream-bench wrote no results (see bench.log in the report)')
  }
  await writeReport()
} else say('\n(2/4 stream-bench skipped)')

// ── 3. the loop ──
step(`3/4 The loop for ${streamName}`)
{
  const t0 = performance.now()
  const r = await runNode([path.join(ROOT, 'scripts/stream.js'), '--project', projectDir, '--stream', streamName, '--build-only'], { echo: true })
  const wall = (performance.now() - t0) / 1000
  const built = /Loop built in (\d+) s/.exec(r.out)
  report.loop = { exitCode: r.code, cached: /Loop cached/.test(r.out), buildSeconds: built ? Number(built[1]) : null, wallSeconds: +wall.toFixed(1), log: r.out.slice(-2000) }
  if (r.code !== 0) {
    warn('The loop build failed: no stream can run (see loop.log in the report)')
    await writeReport()
    process.exit(1)
  }
  if (report.loop.cached) say('(the loop was already cached: delete out/stream/<project>/loop-*.mp4 to time a fresh build)')
  await writeReport()
}

// ── 4. streams at once ──
step(`4/4 Streams at once: real-time dry runs of ${minutes} min, up to ${maxStreams}`)
const runsDir = path.join(streamOutDir(projectDir, streamName), 'runs')
for (let k = 1; k <= maxStreams; k++) {
  say(`\n${k} stream(s) at once…`)
  const sampler = startSampler()
  const t0 = performance.now()
  const procs = Array.from({ length: k }, (_, j) => {
    const tag = `hb${process.pid}-${k}-${j + 1}`
    const p = runNode([path.join(ROOT, 'scripts/stream.js'), '--project', projectDir, '--stream', streamName, '--minutes', String(minutes), '--discard', '--tag', tag], { echo: j === 0, prefix: `  [1/${k}] ` })
    return p.then((r) => ({ ...r, tag }))
  })
  const done = await Promise.all(procs)
  const samples = sampler.stop()
  const runs = done.map((r) => {
    const file = existsSync(runsDir) ? readdirSync(runsDir).find((f) => f.endsWith(`-${r.tag}.json`)) : null
    let log = null
    try {
      log = file ? JSON.parse(readFileSync(path.join(runsDir, file), 'utf8')) : null
    } catch {
      /* unreadable */
    }
    const res = log?.result
    return {
      start: log?.start ?? null,
      exitCode: r.code,
      underruns: res?.underruns ?? null,
      stalledSeconds: res?.stalledSeconds ?? null,
      lateStart: res?.lateStart ?? null,
      renderSpeed: res?.renderSpeed != null ? +res.renderSpeed.toFixed(2) : null,
      startupSeconds: res?.startupSeconds != null ? +res.startupSeconds.toFixed(1) : null,
      error: r.code !== 0 ? (log?.error ?? r.out.slice(-800)) : null,
    }
  })
  // Steady: from one chunk after the streams' start T (before it, the lead renders ahead flat out).
  const steadyFrom = Math.max(...runs.map((r) => r.start ?? 0)) + 15
  const level = {
    streams: k,
    wallMinutes: +((performance.now() - t0) / 60000).toFixed(1),
    cpu: summarizeSamples(samples),
    steady: summarizeSamples(samples.filter((x) => x.t >= steadyFrom)),
    runs,
    // A start up to 1 s late is the writer's own jitter, not trouble.
    ok: runs.every((r) => r.exitCode === 0 && r.underruns === 0 && !(r.lateStart > 1)),
  }
  report.concurrent.push(level)
  const c = level.steady
  say(
    `  → ${level.ok ? 'kept up' : 'TROUBLE'}: CPU while streaming ${c.meanBusyPct}% mean (p95 ${c.p95BusyPct}%; with the lead ${level.cpu.meanBusyPct}%)` +
      `${c.meanStealPct != null ? `, steal ${c.meanStealPct}%` : ''}, memory used +${level.cpu.memUsedDeltaMb} MB, underruns ${runs.map((r) => r.underruns ?? '?').join('/')}, render ${runs.map((r) => r.renderSpeed ?? '?').join('/')}x`,
  )
  await writeReport()
  if (!level.ok) break
  // Rendering ahead comes in bursts that fill every core, so CPU % says little about headroom. Each
  // chunk's render speed under this load does: near 1x, one more stream would fall behind.
  const slowest = Math.min(...runs.map((r) => r.renderSpeed ?? 0))
  if (slowest < SAFE_SPEED) {
    say(`  render speed down to ${slowest}x (under ${SAFE_SPEED}x): stopping here`)
    break
  }
}

// ── the estimate ──
// From the most streams that kept up: k streams each rendering at s x is k·s streams' worth of
// rendering; keeping SAFE_SPEED x per stream (room for busy chunks) fits k·s / SAFE_SPEED.
// The base is the most streams that kept up AND still rendered at SAFE_SPEED or better: a count with no
// underruns can still render under real time (the lead hides it for a 5-minute run; oracle-a1 had 5
// streams at 0.57x). If a higher count was measured (and fell short), that measured count is the answer:
// rendering doesn't scale linearly (all streams render on the same chunk grid, so their bursts coincide).
const slowestOf = (l) => Math.min(...l.runs.map((r) => r.renderSpeed ?? 0))
const ok = report.concurrent.filter((l) => l.ok)
const best = ok.filter((l) => slowestOf(l) >= SAFE_SPEED).at(-1) ?? ok.at(-1)
if (best) {
  const slowest = slowestOf(best)
  const triedMore = report.concurrent.some((l) => l.streams > best.streams)
  report.estimate = {
    streams: triedMore && slowest >= SAFE_SPEED
      ? best.streams
      : Math.max(best.streams > 0 && slowest >= SAFE_SPEED ? 1 : 0, Math.floor((best.streams * slowest) / SAFE_SPEED)),
    fromStreams: best.streams,
    renderSpeedThere: slowest,
    coresPerStream: +(((best.steady.meanBusyPct / 100) * (quotaCores ?? cpus.length)) / best.streams).toFixed(2),
    egressGbPerMonthPerStream: report.settings.egressGbPerMonth,
    uploadStreams: m.uploadMbps ? Math.floor((m.uploadMbps * 0.7 * 1000) / streamKbps) : null,
  }
}
await writeReport()
const send = /^oracle-(?!sim)/.test(label)
  ? 'Oracle VM reports stay off GitHub (gitignored): copy them home with scp (ORACLE.md step 5).'
  : 'Commit bench-reports/ and push (LINUX.md, "Send the report back").'
say(`\nReport: ${path.relative(ROOT, base)}.md (and .json). ${send}`)

// ── helpers ──

/** Run `node <args>`; resolves { code, out }. `echo` prints its lines as they come. */
function runNode(args, { echo = false, prefix = '  ' } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env: process.env })
    let out = ''
    const take = (d) => {
      const s = d.toString()
      out += s
      if (out.length > 200000) out = out.slice(-100000)
      if (echo) process.stdout.write(s.replace(/^(?=.)/gm, prefix))
    }
    p.stdout.on('data', take)
    p.stderr.on('data', take)
    p.on('error', (err) => resolve({ code: -1, out: out + err.message }))
    p.on('close', (code) => resolve({ code, out }))
  })
}

/** CPU (and steal, on Linux) and memory, every 2 s. */
function startSampler() {
  const samples = []
  const memUsed = () => {
    const mi = readText('/proc/meminfo')
    const avail = mi && /MemAvailable:\s+(\d+)/.exec(mi)
    return avail ? os.totalmem() - Number(avail[1]) * 1024 : os.totalmem() - os.freemem()
  }
  const cpuNow = () => {
    const st = readText('/proc/stat')
    if (st) {
      // The "cpu" line (all CPUs), or the allowed CPUs' own lines under taskset.
      const lines = st.split('\n')
      const rows = allowedCpus ? lines.filter((l) => allowedCpus.includes(Number(/^cpu(\d+)\s/.exec(l)?.[1] ?? -1))) : [lines[0]]
      let total = 0
      let idle = 0
      let steal = 0
      for (const row of rows) {
        const f = row.trim().split(/\s+/).slice(1).map(Number) // user nice system idle iowait irq softirq steal
        idle += f[3] + (f[4] ?? 0)
        steal += f[7] ?? 0
        total += f.slice(0, 8).reduce((a, b) => a + b, 0)
      }
      return { total, idle, steal }
    }
    let total = 0
    let idle = 0
    for (const c of os.cpus()) {
      const t = c.times
      total += t.user + t.nice + t.sys + t.idle + t.irq
      idle += t.idle
    }
    return { total, idle, steal: null }
  }
  const mem0 = memUsed()
  let prev = cpuNow()
  const timer = setInterval(() => {
    const now = cpuNow()
    const dt = now.total - prev.total
    if (dt > 0) {
      samples.push({
        t: Date.now() / 1000,
        busy: 1 - (now.idle - prev.idle) / dt,
        steal: now.steal != null ? (now.steal - prev.steal) / dt : null,
        mem: memUsed() - mem0,
      })
    }
    prev = now
  }, 2000)
  return {
    stop() {
      clearInterval(timer)
      return samples
    },
  }
}

function summarizeSamples(samples) {
  const pct = (x) => +(x * 100).toFixed(1)
  const busy = samples.map((s) => s.busy).sort((a, b) => a - b)
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)
  const steal = samples.map((s) => s.steal).filter((s) => s != null)
  return {
    samples: samples.length,
    meanBusyPct: pct(mean(busy)),
    p95BusyPct: pct(busy[Math.floor(busy.length * 0.95)] ?? 0),
    maxBusyPct: pct(busy.at(-1) ?? 0),
    meanStealPct: steal.length ? pct(mean(steal)) : null,
    memUsedDeltaMb: Math.round(Math.max(0, ...samples.map((s) => s.mem)) / 2 ** 20),
  }
}

async function writeReport() {
  await fs.mkdir(REPORTS, { recursive: true })
  await fs.writeFile(`${base}.json`, JSON.stringify(report, null, 2) + '\n')
  await fs.writeFile(`${base}.md`, markdown(report))
}

function markdown(r) {
  const m = r.machine ?? {}
  const L = []
  L.push(`# Host bench: ${r.label}`, '')
  L.push(`${r.created} · AutoAmb ${r.git ?? '?'} · project ${r.settings.project}, stream ${r.settings.stream}${r.quick ? ' · quick' : ''}`, '')
  L.push('## Machine', '')
  L.push(`- ${m.os} (${m.arch}), kernel ${m.kernel}`)
  L.push(`- CPU: ${m.cpu}, ${m.threads} threads${m.allowedCpus ? ` (pinned with taskset to CPUs ${m.allowedCpus.join(',')})` : ''}${m.quotaCores ? `, cgroup quota ${m.quotaCores} cores` : ''}`)
  L.push(`- Memory ${m.memoryGb} GB, disk free ${m.diskFreeGb ?? '?'} GB`)
  L.push(`- Node ${m.node}; ${m.ffmpeg?.version}; encoders compiled in: ${m.encoders?.join(', ') || 'none'}; drawtext: ${m.drawtext ? 'yes' : 'no'}`)
  if (m.uploadMbps) L.push(`- Upload (measured by hand): ${m.uploadMbps} Mbps`)
  const s = r.settings.streamSettings
  if (s) L.push(`- Stream: ${s.size.join('×')} ${s.fps} fps, ${s.videoBitrate} + ${s.audioBitrate}, ${s.mode} mode: ~${r.settings.egressGbPerMonth} GB a month sent`)
  if (r.preflight.warnings.length) L.push('', '**Warnings:**', '', ...r.preflight.warnings.map((w) => `- ${w}`))
  if (r.bench?.audio?.length) {
    L.push('', '## Audio chunks (stream-bench)', '', '| Workers | Speed |', '|---|---|')
    for (const a of r.bench.audio) L.push(`| ${a.workers} | ${a.speed.toFixed(2)}x |`)
  }
  if (r.bench?.video?.length) {
    L.push('', '## Video segments (stream-bench, 15 s)', '', '| Case | Encoder | Alone | With audio | Audio meanwhile |', '|---|---|---|---|---|')
    for (const v of r.bench.video) L.push(`| ${v.case} | ${v.encoder} | ${v.alone.toFixed(2)}x | ${v.withAudio?.toFixed(2) ?? '–'}x | ${v.audioSpeedMeanwhile?.toFixed(2) ?? '–'}x |`)
  }
  if (r.bench && r.bench.exitCode !== 0) L.push('', `stream-bench exited ${r.bench.exitCode}; its log is in the .json.`)
  if (r.loop) L.push('', '## Loop', '', r.loop.exitCode !== 0 ? `Failed (exit ${r.loop.exitCode}); log in the .json.` : r.loop.cached ? 'Already cached (not timed).' : `Built in ${r.loop.buildSeconds ?? '?'} s (wall ${r.loop.wallSeconds} s).`)
  if (r.concurrent.length) {
    L.push('', `## Streams at once (${r.settings.minutes} min real-time dry runs)`, '')
    L.push('CPU is the whole machine over the steady part (from one chunk after the start); "with lead" includes the minute of rendering ahead before it.', '')
    L.push('| Streams | Kept up | CPU mean | CPU p95 | CPU with lead | Steal | Memory + | Underruns | Render speed | Late start |', '|---|---|---|---|---|---|---|---|---|---|')
    for (const l of r.concurrent) {
      const c = l.steady
      L.push(
        `| ${l.streams} | ${l.ok ? 'yes' : '**no**'} | ${c.meanBusyPct}% | ${c.p95BusyPct}% | ${l.cpu.meanBusyPct}% | ${c.meanStealPct ?? '–'}${c.meanStealPct != null ? '%' : ''} | ${l.cpu.memUsedDeltaMb} MB | ` +
          `${l.runs.map((x) => x.underruns ?? '?').join(' / ')} | ${l.runs.map((x) => (x.renderSpeed ?? '?') + 'x').join(' / ')} | ${l.runs.map((x) => (x.lateStart ? x.lateStart.toFixed(1) + ' s' : '0')).join(' / ')} |`,
      )
    }
    const errs = r.concurrent.flatMap((l) => l.runs.filter((x) => x.error).map((x) => `${l.streams} at once: ${String(x.error).split('\n').filter(Boolean).slice(-3).join(' ⏎ ')}`))
    if (errs.length) L.push('', '**Errors:**', '', ...errs.map((e) => `- ${e}`))
  }
  if (r.estimate) {
    const e = r.estimate
    L.push('', '## Estimate', '')
    L.push(`- About **${e.streams} stream(s)** at once, each still rendering at ${SAFE_SPEED}x or better (from ${e.fromStreams} at once, which rendered at ${e.renderSpeedThere}x each).`)
    L.push(`- CPU per stream while streaming: about ${e.coresPerStream} cores (the whole machine's CPU, so other programs count too).`)
    L.push(`- Each stream sends ~${e.egressGbPerMonthPerStream} GB a month.${e.uploadStreams != null ? ` At 70 % of the ${m.uploadMbps} Mbps upload: ${e.uploadStreams} stream(s).` : ''}`)
  }
  return L.join('\n') + '\n'
}
