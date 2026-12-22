/**
 * The box: the stream host (the Oracle VM) as the Studio sees it, over ssh. Its address is this
 * machine's setting, `box.host` in autoamb.local.json (e.g. "ubuntu@<ip>"), set from the Studio.
 * HOSTING-SPEC §10: the Studio runs the box.
 *
 * - status: the box's engine (commit, deploys), its health (CPU, memory, disk, this month's upload),
 *   every project's content release, and every stream on it (which slot runs, status.json).
 * - streams: start (enabled for boot the first time), stop, restart, remove a stream's service
 *   (`sudo -n systemctl`, as the deploy does), and its journal. A stream is a project's: its unit is
 *   autoamb-stream@<project>.<stream>, or the bare stream for the box's default project
 *   (src/stream/slot.js).
 * - YouTube: on the box (keys stay there), through scripts/youtube-broadcast.js: state, make the
 *   key, show it (on request only), apply title / description / privacy / category, forget.
 * - deploy: run the deploy check now (new code from main, or a project's new content release).
 * Content goes by scripts/host-sync.js (a content release per project), run as a Studio job (server.js).
 *
 * With `box.key` set (a key file whose authorized_keys line runs only scripts/oracle/box.sh), status,
 * start / stop / restart, remove, YouTube (state, key, apply), logs and the deploy go through box.sh's
 * named commands instead of a script: that key can do nothing else. Show key and publishing still need a
 * full login (your own ssh key), since box.sh never prints a key and never takes files.
 */
import { execFileSync, spawn } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { REPO, localSettings } from '../project/load.js'
import { parseSlot, slotName } from '../stream/slot.js'

const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']
const NAME = /^[a-z0-9_-]+$/i

export const boxHost = () => localSettings().box?.host ?? null
/** The box's restricted key (box.sh), if this machine has one: autoamb.local.json box.key, "~/" allowed. */
export function boxKey() {
  const k = localSettings().box?.key
  return k ? k.replace(/^~(?=[\\/])/, os.homedir()) : null
}
/** Streams the box may run at once (autoamb.local.json box.maxStreams; 14 from the 13-12 measurements). */
export const boxMaxStreams = () => Number(localSettings().box?.maxStreams) || 14

/** Set (or clear) the box's address in autoamb.local.json. */
export function setBoxHost(host) {
  const file = path.join(REPO, 'autoamb.local.json')
  const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (host) all.box = { ...(all.box ?? {}), host }
  else delete all.box
  writeFileSync(file, JSON.stringify(all, null, 2) + '\n')
}

const httpErr = (status, message) => Object.assign(new Error(message), { status })
/** A word for the box's shell. */
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

/** Run a bash script on the box: { code, out, err }. */
export function onBox(script, { host = boxHost(), timeout = 30_000 } = {}) {
  return sshBox([host, 'bash -s'], script, { host, timeout })
}

/** The words box.sh is given for a command (each checked there too): only plain words go. */
export function boxWords(words) {
  for (const w of words) if (!/^[A-Za-z0-9][A-Za-z0-9._/:+=-]{0,20000}$/.test(String(w))) throw httpErr(400, `bad word for the box: ${String(w).slice(0, 40)}`)
  return words.join(' ')
}

/** A box.sh command over the restricted key: { code, out, err }. */
export function boxCmd(words, { host = boxHost(), timeout = 30_000 } = {}) {
  const key = boxKey()
  if (!key) return Promise.reject(httpErr(400, 'no restricted key set (box.key)'))
  return sshBox(['-i', key, '-o', 'IdentitiesOnly=yes', host, boxWords(words)], '', { host, timeout })
}

/** "<project>.<stream>", as box.sh names a stream. */
const dotted = async (project, stream) => {
  const p = project ?? (await defaultProject())
  if (!NAME.test(stream) || !p || !NAME.test(p)) throw httpErr(400, 'bad stream name')
  return `${p}.${stream}`
}

function sshBox(args, input, { host, timeout }) {
  if (!host) return Promise.reject(httpErr(400, 'no box set: give its address (user@host) first'))
  return new Promise((resolve, reject) => {
    const p = spawn('ssh', [...SSH_OPTS, ...args], { windowsHide: true })
    let out = ''
    let err = ''
    const timer = setTimeout(() => p.kill(), timeout)
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      if (code === 255) return reject(httpErr(502, `can't reach the box (${host}): ${err.trim().split('\n').at(-1) || 'ssh failed'}`))
      resolve({ code, out, err })
    })
    p.stdin.end(input)
  })
}

const STATUS_SCRIPT = `
cd ~/AutoAmb 2>/dev/null || { echo "norepo=1"; exit 0; }
echo "commit=$(git log -1 --format='%H|%h|%cI|%s')"
echo "branch=$(git rev-parse --abbrev-ref HEAD)"
echo "library=$(readlink ~/autoamb-library/current 2>/dev/null)"
echo "bad=$(head -c 200 ~/.autoamb/deploy-bad 2>/dev/null | tr '\\n' ' ')"
echo "projects=$([ -f src/stream/slot.js ] && echo 1)"
echo "default=$(node --input-type=module -e 'import path from "path"; const { defaultProjectDir } = await import(path.resolve("src/project/load.js")); console.log(path.basename(defaultProjectDir()))' 2>/dev/null)"
ts() { [ -n "$1" ] && date -d "$1" +%s 2>/dev/null; }
echo "deploy=$(systemctl show autoamb-deploy -p ActiveState --value)|$(systemctl show autoamb-deploy -p Result --value)|$(ts "$(systemctl show autoamb-deploy -p ExecMainExitTimestamp --value)")"
echo "next=$(ts "$(systemctl show autoamb-deploy.timer -p NextElapseUSecRealtime --value)")"
# The memory a unit's processes hold (RSS): the cgroup's own figure counts the decode cache's file pages too.
rss() { local p; p=$(tr '\\n' , < /sys/fs/cgroup$(systemctl show -p ControlGroup --value $1)/cgroup.procs 2>/dev/null); [ -n "$p" ] && ps -o rss= -p "\${p%,}" | awk '{s += $1} END {print s * 1024}'; }
for u in $(systemctl list-units 'autoamb-stream@*' --all --plain --no-legend 2>/dev/null | awk '{print $1}'); do
  echo "unit=$u|$(systemctl show -p ActiveState --value $u)|$(systemctl show -p SubState --value $u)|$(systemctl is-enabled $u 2>/dev/null)|$(rss $u)|$(systemctl show -p CPUUsageNSec --value $u)|$(ts "$(systemctl show -p ActiveEnterTimestamp --value $u)")"
done
# enabled for boot: the instances' links (list-unit-files shows only the template)
ls /etc/systemd/system/multi-user.target.wants/ 2>/dev/null | grep -E '^autoamb-stream@.+\\.service$' | sed 's/^/enabled=/'
for f in out/stream/*/*/status.json; do [ -f "$f" ] && echo "status=$f|$(tr -d '\\n' < "$f")"; done
for d in ~/autoamb-content/*/; do [ -e "$d/current" ] && echo "content=$(basename "$d")|$(basename "$(readlink -f "$d/current")")"; done
echo "cores=$(nproc)"
echo "load=$(cut -d' ' -f1-3 /proc/loadavg)"
echo "mem=$(awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{print t "|" a}' /proc/meminfo)"
echo "disk=$(df -Pk ~ | awk 'NR==2{print $2 "|" $4}')"
# This month's upload from the egress watcher's state (read only: running it would take a sample).
echo "egress=$(node -e 'const s = require(process.env.HOME + "/.autoamb/egress.json"); const x = s.samples || []; const a = x[Math.max(0, x.length - 13)], b = x[x.length - 1]; console.log(JSON.stringify({ month: s.month, sent: s.total, rate: a && b && b.t > a.t ? (b.total - a.total) / ((b.t - a.t) / 1000) : null }))' 2>/dev/null)"
echo "now=$(date +%s)"
`

const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v))

/** Parse the status script's lines. */
export function parseStatus(text) {
  const r = {
    commit: null, branch: null, library: null, bad: null, deploy: null, nextDeploy: null, projects: false, defaultProject: null,
    units: [], enabled: [], streams: {}, content: {}, health: null, now: null,
  }
  const h = {}
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=')
    if (i < 0) continue
    const k = line.slice(0, i)
    const v = line.slice(i + 1)
    if (k === 'norepo') r.error = 'no ~/AutoAmb checkout on the box'
    else if (k === 'commit' && v) {
      const [hash, short, at, ...subject] = v.split('|')
      r.commit = { hash, short, at, subject: subject.join('|') }
    } else if (k === 'branch') r.branch = v || null
    else if (k === 'library') r.library = v ? path.posix.basename(v) : null
    else if (k === 'bad') r.bad = v.trim() || null
    else if (k === 'projects') r.projects = v.trim() === '1'
    else if (k === 'default') r.defaultProject = v.trim() || null
    else if (k === 'deploy' && v) {
      const [state, result, exited] = v.split('|')
      r.deploy = { state, result, exited: num(exited) }
    } else if (k === 'next') r.nextDeploy = num(v)
    else if (k === 'unit') {
      const [unit, active, sub, enabled, mem, cpu, since] = v.split('|')
      const m = /^autoamb-stream@(.+?)\.service$/.exec(unit)
      const slot = m && parseSlot(m[1])
      if (slot) r.units.push({ unit, project: slot.project, stream: slot.stream, slot: slot.slot === 'b' ? 'b' : 'a', active, sub, enabled: enabled === 'enabled', memory: num(mem), cpuNs: num(cpu), since: num(since) })
    } else if (k === 'enabled') r.enabled.push(v.trim())
    else if (k === 'status') {
      const j = v.indexOf('|')
      const parts = v.slice(0, j).split('/')
      try {
        r.streams[`${parts.at(-3)}/${parts.at(-2)}`] = JSON.parse(v.slice(j + 1))
      } catch {
        /* half-written */
      }
    } else if (k === 'content') {
      const [project, release] = v.split('|')
      r.content[project] = release || null
    } else if (k === 'cores') h.cores = num(v)
    else if (k === 'load') h.load = v.trim().split(/\s+/).map(Number)
    else if (k === 'mem') {
      const [t, a] = v.split('|').map(num)
      if (t) Object.assign(h, { memoryTotal: t * 1024, memoryAvailable: a * 1024 })
    } else if (k === 'disk') {
      const [t, a] = v.split('|').map(num)
      if (t) Object.assign(h, { diskTotal: t * 1024, diskFree: a * 1024 })
    } else if (k === 'egress' && v.trim()) {
      try {
        h.egress = JSON.parse(v)
      } catch {
        /* not JSON */
      }
    } else if (k === 'now') r.now = num(v)
  }
  // Units of the default project carry no project: name it, so every unit and status is "<project>/<stream>".
  for (const u of r.units) u.project ??= r.defaultProject
  if (Object.keys(h).length) r.health = h
  r.list = streamList(r)
  return r
}

/**
 * Every stream on the box, one entry per (project, stream): its units (both slots), the running one,
 * whether it starts at boot, its status.json, and its project's content release.
 */
export function streamList(r) {
  const by = new Map()
  const entry = (project, stream) => {
    const id = `${project ?? '?'}/${stream}`
    if (!by.has(id)) by.set(id, { id, project, stream, units: [], running: null, enabled: false, status: r.streams[id] ?? null, release: project ? r.content[project] ?? null : null })
    return by.get(id)
  }
  for (const u of r.units) {
    const e = entry(u.project, u.stream)
    e.units.push(u)
    if (u.active === 'active' || u.active === 'activating') e.running = u
    if (u.enabled) e.enabled = true
  }
  for (const f of r.enabled) {
    const m = /^autoamb-stream@(.+?)\.service$/.exec(f)
    const slot = m && parseSlot(m[1])
    if (slot) entry(slot.project ?? r.defaultProject, slot.stream).enabled = true
  }
  return [...by.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
}

let lastDefault = null
export async function boxStatus() {
  const { out } = boxKey() ? await boxCmd(['studio-status'], { timeout: 45_000 }) : await onBox(STATUS_SCRIPT, { timeout: 45_000 })
  const r = parseStatus(out)
  if (r.defaultProject) lastDefault = r.defaultProject
  return { host: boxHost(), maxStreams: boxMaxStreams(), ...r }
}
/** The box's default project (its bare unit names), asked once. */
async function defaultProject() {
  if (!lastDefault) await boxStatus()
  return lastDefault
}

/** A stream's slot name on the box, its two units, and its run folder. */
async function unitsOf(project, stream) {
  if (!NAME.test(stream) || (project && !NAME.test(project))) throw httpErr(400, 'bad stream name')
  const slot = slotName(project, stream, await defaultProject())
  return { slot, a: `autoamb-stream@${slot}.service`, b: `autoamb-stream@${slot}:b.service`, runDir: `out/stream/${project}/${stream}` }
}

/**
 * Start, stop or restart a stream on the box. Start: the slot enabled for boot, else the first (a
 * deploy may have moved it to :b), enabled for boot if neither is. Stop: both slots (it stays enabled,
 * so a reboot brings it back; Remove takes it off). Restart: the slot that's running.
 */
export async function boxStream(project, stream, action) {
  if (!['start', 'stop', 'restart'].includes(action)) throw httpErr(400, 'action: start, stop or restart')
  if (boxKey()) {
    const r = await boxCmd(['stream', action, await dotted(project, stream)])
    if (r.code === 3) throw httpErr(409, r.out.trim())
    if (r.code !== 0) throw httpErr(502, `${action} failed: ${(r.err || r.out).trim().split('\n').at(-1)}`)
    return { ok: true, said: r.out.trim() }
  }
  const { a, b } = await unitsOf(project, stream)
  const pick = `u=${a}; systemctl is-enabled -q ${b} 2>/dev/null && u=${b}`
  const running = `u=; for x in ${a} ${b}; do systemctl is-active -q $x && u=$x; done`
  const enable = `systemctl is-enabled -q ${a} 2>/dev/null || systemctl is-enabled -q ${b} 2>/dev/null || sudo -n systemctl enable -q $u`
  const script = {
    start: `${running}; [ -n "$u" ] && { echo "already running: $u"; exit 3; }; ${pick}; ${enable}; sudo -n systemctl reset-failed $u 2>/dev/null; sudo -n systemctl start --no-block $u && echo "started $u"`,
    stop: `sudo -n systemctl stop --no-block ${a} ${b} && echo "stopping ${project}/${stream}"`,
    restart: `${running}; [ -z "$u" ] && { echo "not running"; exit 3; }; sudo -n systemctl restart --no-block $u && echo "restarting $u"`,
  }[action]
  const r = await onBox(script)
  if (r.code === 3) throw httpErr(409, r.out.trim())
  if (r.code !== 0) throw httpErr(502, `${action} failed: ${(r.err || r.out).trim().split('\n').at(-1)}`)
  return { ok: true, said: r.out.trim() }
}

/**
 * Take a stream off the box: stop and disable both slots, take it off YouTube (its broadcast ended,
 * the video kept unlisted or deleted, the YouTube stream deleted, the key removed), and remove its
 * run folder. `removeContent`: also the project's content release, if no other stream of it is left.
 */
export async function boxRemove(project, stream, { deleteVideo = false, removeContent = false } = {}) {
  if (boxKey()) {
    const r = await boxCmd(['remove', await dotted(project, stream), ...(deleteVideo ? ['video'] : []), ...(removeContent ? ['content'] : [])], { timeout: 90_000 })
    if (r.code !== 0) throw httpErr(502, `remove failed: ${(r.err || r.out).trim().split('\n').at(-1)}`)
    return { ok: true, said: r.out.trim() }
  }
  const { slot, a, b, runDir } = await unitsOf(project, stream)
  const dflt = await defaultProject()
  const script = `
cd ~/AutoAmb || exit 1
sudo -n systemctl disable -q --now ${a} ${b} 2>/dev/null; sudo -n systemctl reset-failed ${a} ${b} 2>/dev/null
echo "stopped and disabled ${slot}"
node scripts/youtube-broadcast.js forget --stream ${q(slot)} ${deleteVideo ? '--delete' : ''} 2>&1 | tail -5
rm -rf ${q(runDir)} && echo "removed ${runDir}"
${removeContent ? `left=$(ls /etc/systemd/system/multi-user.target.wants/ 2>/dev/null | grep -cE ${q(`^autoamb-stream@(${project}\\.${project === dflt ? '|[^.]+(:b)?\\.service$' : ''})`)})
if [ "$left" = 0 ] && [ -d ~/autoamb-content/${q(project)} ]; then rm -rf ~/autoamb-content/${q(project)} && echo "removed ${project}'s content"; else echo "kept ${project}'s content (other streams use it)"; fi` : ''}
`
  const r = await onBox(script, { timeout: 90_000 })
  if (r.code !== 0) throw httpErr(502, `remove failed: ${(r.err || r.out).trim().split('\n').at(-1)}`)
  return { ok: true, said: r.out.trim() }
}

/** youtube-broadcast on the box for a stream: { code, out, err }. */
async function youtubeOnBox(project, stream, cmd, args = []) {
  // Over the restricted key: state, key (never --show) and apply (its fields as one base64 JSON word).
  if (boxKey() && !args.includes('--show')) {
    const extra = []
    if (cmd === 'apply') {
      const fields = {}
      for (let i = 0; i < args.length; i += 2) fields[args[i].replace(/^--/, '')] = args[i + 1]
      extra.push(Buffer.from(JSON.stringify(fields)).toString('base64'))
    }
    return boxCmd(['youtube', cmd, await dotted(project, stream), ...extra], { timeout: 60_000 })
  }
  const { slot } = await unitsOf(project, stream)
  return onBox(`cd ~/AutoAmb && node scripts/youtube-broadcast.js ${cmd} --stream ${q(slot)} ${args.map(q).join(' ')}`, { timeout: 60_000 })
}
const lastLine = (s) => s.trim().split('\n').at(-1) ?? ''
const failed = (cmd, r) => httpErr(502, lastLine(r.err) || lastLine(r.out) || `youtube-broadcast ${cmd} failed`)

/** A stream's YouTube state (JSON from youtube-broadcast state): kept a minute, to spare the quota. */
const ytCache = new Map()
export async function boxYoutubeState(project, stream, { fresh = false } = {}) {
  const k = `${project}/${stream}`
  const hit = ytCache.get(k)
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.value
  const r = await youtubeOnBox(project, stream, 'state')
  if (r.code !== 0) throw failed('state', r)
  const value = JSON.parse(lastLine(r.out))
  ytCache.set(k, { at: Date.now(), value })
  return value
}

/**
 * YouTube actions on the box: 'key' (make the stream's key if it has none), 'show-key' (the key
 * itself, for the user's own use: never logged or kept here), 'apply' (fields: title, description,
 * privacy, category, onto the current broadcast and its video).
 */
export async function boxYoutube(project, stream, action, fields = {}) {
  ytCache.delete(`${project}/${stream}`)
  if (action === 'key' || action === 'show-key') {
    const r = await youtubeOnBox(project, stream, 'key', action === 'show-key' ? ['--show'] : [])
    if (r.code !== 0) throw failed('key', r)
    return action === 'show-key' ? { key: lastLine(r.out) } : { said: lastLine(r.out) }
  }
  if (action === 'apply') {
    const args = []
    for (const f of ['title', 'description', 'privacy', 'category']) if (typeof fields[f] === 'string' && fields[f] !== '') args.push(`--${f}`, fields[f])
    const r = await youtubeOnBox(project, stream, 'apply', args)
    if (r.code !== 0) throw failed('apply', r)
    return { said: lastLine(r.out) }
  }
  throw httpErr(400, 'action: key, show-key or apply')
}

/**
 * Send this PC's YouTube sign-in (the token file's text) to the box, where youtube-broadcast uses it:
 * box.sh youtube-token reads it from stdin, saves it mode 600 and answers with the channel it signs in as.
 * Over the restricted key, or the full login running the same box.sh command. Never logged or returned.
 */
export async function boxSendToken(text) {
  if (!text) throw httpErr(400, 'this PC has no YouTube sign-in yet')
  const host = boxHost()
  const args = boxKey()
    ? ['-i', boxKey(), '-o', 'IdentitiesOnly=yes', host, 'youtube-token']
    : [host, 'SSH_ORIGINAL_COMMAND=youtube-token bash ~/AutoAmb/scripts/oracle/box.sh']
  const r = await sshBox(args, text, { host, timeout: 60_000 })
  if (r.code !== 0) throw httpErr(502, `couldn't send the sign-in: ${lastLine(r.out) || lastLine(r.err) || 'ssh failed'}`)
  return { said: lastLine(r.out) }
}

/** A stream's last journal lines on the box (both slots; keys are masked by stream.js). */
export async function boxLog(project, stream, lines = 60) {
  if (boxKey()) {
    const r = await boxCmd(['logs', await dotted(project, stream), String(Math.min(400, Number(lines) || 60))])
    return { lines: r.out.split(/\r?\n/).filter((l) => l.trim()) }
  }
  const { a, b } = await unitsOf(project, stream)
  const r = await onBox(`journalctl -u ${a} -u ${b} -n ${Math.min(400, Number(lines) || 60)} --no-pager -o short-iso 2>&1`)
  return { lines: r.out.split(/\r?\n/).filter((l) => l.trim()) }
}

/** The deploy's last run (its journal). */
export async function deployLog(lines = 40) {
  if (boxKey()) {
    const r = await boxCmd(['deploy', String(Math.min(400, Number(lines) || 40))])
    return { lines: r.out.split(/\r?\n/).filter((l) => l.trim()) }
  }
  const r = await onBox(`journalctl -u autoamb-deploy -n ${Math.min(400, Number(lines) || 40)} --no-pager -o short-iso 2>&1`)
  return { lines: r.out.split(/\r?\n/).filter((l) => l.trim()) }
}

/** Run the deploy check now (new main, or a new content release). */
export async function deployNow() {
  if (boxKey()) {
    const r = await boxCmd(['deploy-now'])
    if (r.code !== 0) throw httpErr(502, `couldn't start the deploy: ${(r.err || r.out).trim().split('\n').at(-1)}`)
    return { ok: true }
  }
  const r = await onBox('sudo -n systemctl start --no-block autoamb-deploy && echo started')
  if (r.code !== 0) throw httpErr(502, `couldn't start the deploy: ${(r.err || r.out).trim().split('\n').at(-1)}`)
  return { ok: true }
}

/** This checkout's HEAD and origin/main (as last fetched), to compare with what the box runs. */
export function localGit() {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim()
    } catch {
      return null
    }
  }
  return { branch: git('rev-parse', '--abbrev-ref', 'HEAD'), head: git('rev-parse', 'HEAD'), main: git('rev-parse', 'origin/main') }
}
