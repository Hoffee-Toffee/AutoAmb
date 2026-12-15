#!/usr/bin/env node
/**
 * Heartbeat: ping a monitor (Site24x7 heartbeat) only while every stream on this host is healthy, so a monitor
 * that stops hearing from the box raises an alert: box down, a stream stopped or stuck, dropouts, or YouTube not
 * getting the stream. Run every minute by autoamb-heartbeat.timer; it checks every time but pings at most every
 * HEARTBEAT_EVERY_S (default 360 s), and only if every check since the last ping was healthy. Site24x7's free plan
 * counts a ping within 5 min of the last as Trouble, and raises Trouble after 15 min without one (Down after 60).
 *
 *   node scripts/heartbeat.js            check, ping if healthy, print one line (the journal keeps it)
 *   node scripts/heartbeat.js --dry-run  check and print, never ping
 *
 * HEARTBEAT_URL is the monitor's ping URL (set in autoamb-heartbeat.service). Its {heartbeat_key} is filled from
 * ~/.autoamb/keys.json ("heartbeat_key"), so the key stays on the box and the URL is never printed. Without either,
 * it only checks.
 *
 * A stream is one with an enabled unit autoamb-stream@<slot> (a handover's two slots are one stream). Healthy:
 *   - a running process wrote its status.json (out/stream/<project>/<stream>/) in the last 60 s, saying live;
 *   - its underruns didn't go up since the last run (the same process);
 *   - YouTube (checked every 5 min, one call for all streams): the stream is active and its health isn't bad
 *     or noData. If the YouTube call itself fails (network, quota), that alone doesn't stop the ping.
 * The last result is kept in ~/.autoamb/heartbeat.json (the Studio's box card can show it).
 */
import { execFileSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const STATE_DIR = path.join(os.homedir(), '.autoamb')
const STATE = path.join(STATE_DIR, 'heartbeat.json')
const FRESH_S = 60
const EVERY_S = Number(process.env.HEARTBEAT_EVERY_S) || 360
const YOUTUBE_EVERY_S = 300
const dryRun = process.argv.includes('--dry-run')

const readJson = (f, d = null) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return d
  }
}
const sh = (...a) => execFileSync('systemctl', a, { encoding: 'utf8' }).trim()
const show = (unit, prop) => {
  try {
    return sh('show', '-p', prop, '--value', unit)
  } catch {
    return ''
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

const { parseSlot, projectId } = await import('../src/stream/slot.js')
const { defaultProjectDir } = await import('../src/project/load.js')
const defaultProject = projectId(defaultProjectDir())

/** The streams this host should be running: { id: "project/stream", runDir, units }, by enabled unit. */
function streams() {
  let units = []
  try {
    units = sh('list-units', '--all', '--plain', '--no-legend', 'autoamb-stream@*')
      .split('\n')
      .map((l) => l.split(/\s+/)[0])
      .filter(Boolean)
  } catch {}
  const byId = new Map()
  for (const u of units) {
    const s = parseSlot(u.replace(/^autoamb-stream@/, '').replace(/\.service$/, ''))
    if (!s) continue
    const project = s.project ?? defaultProject
    const id = `${project}/${s.stream}`
    const e = byId.get(id) ?? { id, runDir: path.join(ROOT, 'out', 'stream', project, s.stream), units: [], enabled: false }
    e.units.push(u)
    if (show(u, 'UnitFileState') === 'enabled') e.enabled = true
    byId.set(id, e)
  }
  return [...byId.values()].filter((e) => e.enabled)
}

/** Problems with one stream's process, from its status.json; updates last[id]. */
function checkProcess(s, last, now) {
  const st = readJson(path.join(s.runDir, 'status.json'))
  if (!st) return ['no status.json']
  const active = s.units.filter((u) => show(u, 'ActiveState') === 'active')
  if (!active.length) return ['no unit running']
  if (!alive(st.pid)) return ['its process is gone']
  const age = now - st.updated
  const out = []
  if (age > FRESH_S) out.push(`status ${Math.round(age)} s old`)
  if (st.state !== 'live') out.push(`state ${st.state}`)
  const prev = last[s.id]
  if (prev && prev.pid === st.pid && st.underruns > prev.underruns) out.push(`underruns ${prev.underruns} → ${st.underruns}`)
  last[s.id] = { pid: st.pid, underruns: st.underruns ?? 0 }
  return out
}

/** YouTube's view of each stream, by id: { status, health } (cached YOUTUBE_EVERY_S), or null if it can't say. */
async function youtubeView(ids, cache, now) {
  if (cache?.at && now - cache.at < YOUTUBE_EVERY_S) return cache
  const keys = readJson(path.join(STATE_DIR, 'keys.json'), {})
  const keyOf = (k) => (typeof k === 'string' ? k : k?.key ?? k?.streamKey ?? null)
  try {
    const { youtube } = await import('../src/stream/youtubeApi.js')
    const r = await youtube().call('GET', 'liveStreams', { part: 'cdn,status', mine: true, maxResults: 50 })
    const byKey = new Map(r.items.map((x) => [x.cdn?.ingestionInfo?.streamName, x.status]))
    const view = {}
    for (const id of ids) {
      const st = byKey.get(keyOf(keys[id]))
      view[id] = st ? { status: st.streamStatus, health: st.healthStatus?.status ?? null } : { status: 'no key', health: null }
    }
    return { at: now, view }
  } catch (e) {
    return { at: now, view: null, error: String(e.message ?? e).slice(0, 200) }
  }
}

const now = Date.now() / 1000
const prev = readJson(STATE, {})
const last = prev.last ?? {}
const list = streams()
const problems = {}
for (const s of list) {
  const p = checkProcess(s, last, now)
  if (p.length) problems[s.id] = p
}
const yt = await youtubeView(
  list.map((s) => s.id),
  prev.youtube,
  now,
)
if (yt.view) {
  for (const s of list) {
    const v = yt.view[s.id]
    if (!v) continue
    if (v.status !== 'active' || ['bad', 'noData'].includes(v.health)) (problems[s.id] ??= []).push(`YouTube: ${v.status}, ${v.health ?? 'no health'}`)
  }
}
if (!list.length) problems['(host)'] = ['no stream enabled']

const healthy = Object.keys(problems).length === 0
/** The ping URL with its key filled in, or null. */
function pingUrl() {
  const t = process.env.HEARTBEAT_URL
  if (!t) return null
  if (!t.includes('{heartbeat_key}')) return t
  const k = readJson(path.join(STATE_DIR, 'keys.json'), {}).heartbeat_key
  return typeof k === 'string' && k ? t.replace('{heartbeat_key}', encodeURIComponent(k)) : null
}
const url = pingUrl()
let pinged = false
let pingError = null
const lastPing = prev.lastPing ?? (prev.pinged ? prev.at : 0)
const lastBad = healthy ? prev.lastBad ?? 0 : now
const due = now - lastPing >= EVERY_S - 5 && now - lastBad >= EVERY_S - 5 // all clean since the last ping (5 s timer slack)
if (healthy && due && url && !dryRun) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    pinged = r.ok
    if (!r.ok) pingError = `HTTP ${r.status}`
  } catch (e) {
    pingError = e.name === 'TimeoutError' ? 'timed out' : 'network error' // never the message: it could hold the URL
  }
}

const summary = healthy
  ? `ok: ${list.map((s) => s.id).join(', ')}${pinged ? ', pinged' : !due ? '' : url && !dryRun ? `, ping failed (${pingError})` : ' (no ping: ' + (dryRun ? 'dry run' : 'no HEARTBEAT_URL or heartbeat_key') + ')'}`
  : `not pinging: ${Object.entries(problems)
      .map(([id, p]) => `${id}: ${p.join('; ')}`)
      .join(' | ')}`
console.log(summary + (yt.error ? ` [YouTube check failed: ${yt.error}]` : ''))

if (!dryRun) {
  writeFileSync(STATE, JSON.stringify({ at: now, healthy, pinged, lastPing: pinged ? now : lastPing, lastBad, problems, streams: list.map((s) => s.id), last, youtube: yt }, null, 2) + '\n')
}
