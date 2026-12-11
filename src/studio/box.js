/**
 * The box: the stream host (the Oracle VM) as the Studio sees it, over ssh. Its address is this
 * machine's setting, `box.host` in autoamb.local.json (e.g. "ubuntu@<ip>"), set from the Studio.
 *
 * - status: the box's deployed commit, library release, deploy timer and last result, and its
 *   streams (which slot runs, and each one's status.json).
 * - streams: start, stop, restart a stream's service (`sudo -n systemctl`, as the deploy does),
 *   and its journal.
 * - deploy: run the deploy check now (it hands streams over to new code or a new library release).
 * Audio goes by scripts/host-sync.js, run as a Studio job (server.js).
 *
 * Code and config reach the box by pushing `main` (ORACLE.md "Deploys"); the Studio doesn't push.
 */
import { execFileSync, spawn } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { REPO, localSettings } from '../project/load.js'

const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']
const STREAM_NAME = /^[a-z0-9_-]+$/i

export const boxHost = () => localSettings().box?.host ?? null

/** Set (or clear) the box's address in autoamb.local.json. */
export function setBoxHost(host) {
  const file = path.join(REPO, 'autoamb.local.json')
  const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (host) all.box = { ...(all.box ?? {}), host }
  else delete all.box
  writeFileSync(file, JSON.stringify(all, null, 2) + '\n')
}

/** Run a bash script on the box: { code, out, err }. */
export function onBox(script, { host = boxHost(), timeout = 30_000 } = {}) {
  if (!host) return Promise.reject(Object.assign(new Error('no box set: give its address (user@host) first'), { status: 400 }))
  return new Promise((resolve, reject) => {
    const p = spawn('ssh', [...SSH_OPTS, host, 'bash -s'], { windowsHide: true })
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
      if (code === 255) return reject(Object.assign(new Error(`can't reach the box (${host}): ${err.trim().split('\n').at(-1) || 'ssh failed'}`), { status: 502 }))
      resolve({ code, out, err })
    })
    p.stdin.end(script)
  })
}

const STATUS_SCRIPT = `
cd ~/AutoAmb 2>/dev/null || { echo "norepo=1"; exit 0; }
echo "commit=$(git log -1 --format='%H|%h|%cI|%s')"
echo "branch=$(git rev-parse --abbrev-ref HEAD)"
echo "library=$(readlink ~/autoamb-library/current 2>/dev/null)"
echo "bad=$(head -c 200 ~/.autoamb/deploy-bad 2>/dev/null | tr '\\n' ' ')"
ts() { [ -n "$1" ] && date -d "$1" +%s 2>/dev/null; }
echo "deploy=$(systemctl show autoamb-deploy -p ActiveState --value)|$(systemctl show autoamb-deploy -p Result --value)|$(ts "$(systemctl show autoamb-deploy -p ExecMainExitTimestamp --value)")"
echo "next=$(ts "$(systemctl show autoamb-deploy.timer -p NextElapseUSecRealtime --value)")"
systemctl list-units 'autoamb-stream@*' --all --plain --no-legend 2>/dev/null | awk '{print "unit=" $1 "|" $3 "|" $4}'
for f in out/stream/*/*/status.json; do [ -f "$f" ] && echo "status=$f|$(tr -d '\\n' < "$f")"; done
echo "now=$(date +%s)"
`

/** Parse the status script's lines. */
export function parseStatus(text) {
  const r = { commit: null, branch: null, library: null, bad: null, deploy: null, nextDeploy: null, units: [], streams: {}, now: null }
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
    else if (k === 'deploy' && v) {
      const [state, result, exited] = v.split('|')
      r.deploy = { state, result, exited: exited ? Number(exited) : null }
    } else if (k === 'next') r.nextDeploy = v ? Number(v) : null
    else if (k === 'unit') {
      const [unit, active, sub] = v.split('|')
      const m = /^autoamb-stream@(.+?)(:b)?\.service$/.exec(unit)
      if (m) r.units.push({ unit, stream: m[1], slot: m[2] ? 'b' : 'a', active, sub })
    } else if (k === 'status') {
      const j = v.indexOf('|')
      const name = v.slice(0, j).split('/').at(-2)
      try {
        r.streams[name] = JSON.parse(v.slice(j + 1))
      } catch {
        /* half-written */
      }
    } else if (k === 'now') r.now = Number(v)
  }
  return r
}

export async function boxStatus() {
  const { out } = await onBox(STATUS_SCRIPT)
  return { host: boxHost(), ...parseStatus(out) }
}

/** The units of a stream (both slots). */
const unitsOf = (name) => [`autoamb-stream@${name}.service`, `autoamb-stream@${name}:b.service`]

/**
 * Start, stop or restart a stream on the box. Start: the slot enabled for boot, else the first
 * (a deploy may have moved it to :b). Stop: both slots. Restart: the slot that's running.
 */
export async function boxStream(name, action) {
  if (!STREAM_NAME.test(name)) throw Object.assign(new Error('bad stream name'), { status: 400 })
  if (!['start', 'stop', 'restart'].includes(action)) throw Object.assign(new Error('action: start, stop or restart'), { status: 400 })
  const [a, b] = unitsOf(name)
  const pick = `u=${a}; systemctl is-enabled -q ${b} 2>/dev/null && u=${b}`
  const running = `u=; for x in ${a} ${b}; do systemctl is-active -q $x && u=$x; done`
  const script = {
    start: `${running}; [ -n "$u" ] && { echo "already running: $u"; exit 3; }; ${pick}; sudo -n systemctl reset-failed $u 2>/dev/null; sudo -n systemctl start --no-block $u && echo "started $u"`,
    stop: `sudo -n systemctl stop --no-block ${a} ${b} && echo "stopping ${name}"`,
    restart: `${running}; [ -z "$u" ] && { echo "not running"; exit 3; }; sudo -n systemctl restart --no-block $u && echo "restarting $u"`,
  }[action]
  const r = await onBox(script)
  if (r.code === 3) throw Object.assign(new Error(r.out.trim()), { status: 409 })
  if (r.code !== 0) throw Object.assign(new Error(`${action} failed: ${(r.err || r.out).trim().split('\n').at(-1)}`), { status: 502 })
  return { ok: true, said: r.out.trim() }
}

/** A stream's last journal lines on the box (both slots; keys are masked by stream.js). */
export async function boxLog(name, lines = 60) {
  if (!STREAM_NAME.test(name)) throw Object.assign(new Error('bad stream name'), { status: 400 })
  const [a, b] = unitsOf(name)
  const r = await onBox(`journalctl -u ${a} -u ${b} -n ${Math.min(400, Number(lines) || 60)} --no-pager -o short-iso 2>&1`)
  return { lines: r.out.split(/\r?\n/).filter((l) => l.trim()) }
}

/** The deploy's last run (its journal). */
export async function deployLog(lines = 40) {
  const r = await onBox(`journalctl -u autoamb-deploy -n ${Math.min(400, Number(lines) || 40)} --no-pager -o short-iso 2>&1`)
  return { lines: r.out.split(/\r?\n/).filter((l) => l.trim()) }
}

/** Run the deploy check now (new main, or a new library release). */
export async function deployNow() {
  const r = await onBox('sudo -n systemctl start --no-block autoamb-deploy && echo started')
  if (r.code !== 0) throw Object.assign(new Error(`couldn't start the deploy: ${(r.err || r.out).trim().split('\n').at(-1)}`), { status: 502 })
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
