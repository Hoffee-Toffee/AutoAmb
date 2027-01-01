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
 *   - it didn't restart since the last run (systemd's NRestarts went up: a crash or a dropped connection
 *     it couldn't reconnect, ~1 min off air), and didn't reconnect to YouTube in-process (a few seconds
 *     off air: rough, like an underrun);
 *   - YouTube (checked every 5 min, one call for all streams): the stream is active and its health isn't bad
 *     or noData. If the YouTube call itself fails (network, quota), that alone doesn't stop the ping.
 * Off air (no process, stale status, YouTube not active or noData) stops the ping at once. Rough but on air
 * (underruns going up, YouTube's health "bad": a few seconds' send stall to YouTube, which the stream rides out)
 * stops it only after ROUGH_GRACE_S (default 600 s) of it without a break, so a blip isn't an alert; the
 * metrics still count it for the weekly report.
 * The last result is kept in ~/.autoamb/heartbeat.json (the Studio's box card can show it).
 *
 * Each run also writes a sample for the weekly report (scripts/report.js, src/host/metrics.js) to
 * ~/.autoamb/metrics/<UTC date>.jsonl: each stream's verdict, process, underruns and restarts, the box's CPU,
 * memory and data out, and from YouTube (with the 5-minute check) each stream's live viewers, views and likes and
 * the channel's subscribers. Samples older than KEEP_DAYS are deleted.
 *
 * Websites: ~/.autoamb/sites.json ({ "<name>": "<url>" }) are each fetched every 5 min, for the weekly report only:
 * they never change the verdict or the ping.
 */
import { execFileSync } from 'child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const STATE_DIR = path.join(os.homedir(), '.autoamb')
const STATE = path.join(STATE_DIR, 'heartbeat.json')
const FRESH_S = 60
const EVERY_S = Number(process.env.HEARTBEAT_EVERY_S) || 360
const YOUTUBE_EVERY_S = 300
const METRICS_DIR = path.join(STATE_DIR, 'metrics')
const KEEP_DAYS = 60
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

/** A number from YouTube's string counts, or null. */
const n0 = (s) => (s === undefined || s === null ? null : Number(s))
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
  if (prev && prev.pid === st.pid && (st.reconnects ?? 0) > (prev.reconnects ?? 0)) out.push(`reconnected to YouTube (${st.reconnects - (prev.reconnects ?? 0)}x)`)
  // NRestarts counts systemd's restarts of a unit (a handover starts the other slot, which isn't one).
  const restarts = s.units.reduce((a, u) => a + (Number(show(u, 'NRestarts')) || 0), 0)
  if (prev?.restarts != null && restarts > prev.restarts) out.push(`restarted (${restarts - prev.restarts}x since the last check)`)
  last[s.id] = { pid: st.pid, underruns: st.underruns ?? 0, reconnects: st.reconnects ?? 0, restarts }
  return out
}

/**
 * What YouTube says of a stream's video that a copyright claim or a wrong setting would change (claims
 * themselves aren't in the API for a channel like ours; YouTube emails them): its privacy, the
 * countries it's blocked in, a rejection, made for kids, embeddable.
 */
function videoChecks(x) {
  const r = x.contentDetails?.regionRestriction
  return {
    privacy: x.status?.privacyStatus ?? null,
    blocked: r?.blocked?.length ?? 0,
    onlyIn: r?.allowed ? r.allowed.length : null,
    rejected: x.status?.uploadStatus === 'rejected' ? x.status.rejectionReason ?? 'rejected' : null,
    kids: x.status?.madeForKids ?? null,
    embeddable: x.status?.embeddable ?? null,
  }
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
    // For the weekly report: each live broadcast's viewers, views and likes, and the channel's subscribers.
    // A failure here only leaves the numbers out; it never changes the verdict.
    let subs = null
    try {
      const yt = youtube()
      const keyOfStream = new Map(r.items.map((x) => [x.id, x.cdn?.ingestionInfo?.streamName]))
      const idOfKey = new Map(ids.map((id) => [keyOf(keys[id]), id]))
      const b = await yt.call('GET', 'liveBroadcasts', { part: 'id,contentDetails', broadcastStatus: 'active', broadcastType: 'all', maxResults: 50 })
      const idOfVideo = new Map(b.items.map((x) => [x.id, idOfKey.get(keyOfStream.get(x.contentDetails?.boundStreamId))]).filter(([, id]) => id))
      if (idOfVideo.size) {
        const v = await yt.call('GET', 'videos', { part: 'statistics,liveStreamingDetails,status,contentDetails', id: [...idOfVideo.keys()].join(',') })
        for (const x of v.items) {
          const id = idOfVideo.get(x.id)
          Object.assign(view[id], { video: x.id, viewers: n0(x.liveStreamingDetails?.concurrentViewers) ?? 0, views: n0(x.statistics?.viewCount), likes: n0(x.statistics?.likeCount), checks: videoChecks(x) })
        }
      }
      const c = await yt.call('GET', 'channels', { part: 'statistics', mine: true })
      subs = n0(c.items?.[0]?.statistics?.subscriberCount)
    } catch {}
    return { at: now, view, subs }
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

// Rough but on air (underruns, YouTube health "bad") counts only after ROUGH_GRACE_S of it without a break.
const ROUGH_GRACE_S = Number(process.env.ROUGH_GRACE_S ?? 600)
const isRough = (p) => /^underruns /.test(p) || /^reconnected to YouTube/.test(p) || /^YouTube: active, bad$/.test(p)
const roughSince = {}
const rough = []
for (const [id, p] of Object.entries(problems)) {
  if (!p.every(isRough)) continue
  roughSince[id] = prev.roughSince?.[id] ?? now
  if (now - roughSince[id] < ROUGH_GRACE_S) {
    rough.push(`${id}: ${p.join('; ')} (rough for ${Math.round((now - roughSince[id]) / 60)} min, on air)`)
    delete problems[id]
  } else problems[id] = [...p, `rough for ${Math.round((now - roughSince[id]) / 60)} min`]
}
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
  ? `ok: ${list.map((s) => s.id).join(', ')}${pinged ? ', pinged' : !due ? '' : url && !dryRun ? `, ping failed (${pingError})` : ' (no ping: ' + (dryRun ? 'dry run' : 'no HEARTBEAT_URL or heartbeat_key') + ')'}${rough.length ? ` | ${rough.join(' | ')}` : ''}`
  : `not pinging: ${Object.entries(problems)
      .map(([id, p]) => `${id}: ${p.join('; ')}`)
      .join(' | ')}`
console.log(summary + (yt.error ? ` [YouTube check failed: ${yt.error}]` : ''))

/** This run as a sample for the weekly report (src/host/metrics.js), with YouTube's numbers if just asked. */
function writeSample() {
  const s = {}
  for (const st of list) {
    const status = readJson(path.join(st.runDir, 'status.json'), {})
    const restarts = st.units.reduce((a, u) => a + (Number(show(u, 'NRestarts')) || 0), 0)
    const e = { ok: !problems[st.id], rough: !!roughSince[st.id], pid: status.pid ?? null, underruns: status.underruns ?? 0, restarts }
    const v = yt.at === now ? yt.view?.[st.id] : null // only fresh numbers, so each is counted once
    if (v) e.yt = v
    s[st.id] = e
  }
  const read = (f) => {
    try {
      return readFileSync(f, 'utf8')
    } catch {
      return ''
    }
  }
  const egress = readJson(path.join(STATE_DIR, 'egress.json'))?.total ?? null
  const line = { t: Math.round(now), s, cpu: metrics.cpuFromStat(read('/proc/stat')), mem: metrics.memFromMeminfo(read('/proc/meminfo')), egress }
  if (yt.at === now && typeof yt.subs === 'number') line.subs = yt.subs
  if (sites && Object.keys(sites).length) line.sites = sites
  mkdirSync(METRICS_DIR, { recursive: true })
  appendFileSync(path.join(METRICS_DIR, new Date(now * 1000).toISOString().slice(0, 10) + '.jsonl'), JSON.stringify(line) + '\n')
  const oldest = new Date((now - KEEP_DAYS * 86400) * 1000).toISOString().slice(0, 10)
  for (const f of readdirSync(METRICS_DIR)) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < oldest) unlinkSync(path.join(METRICS_DIR, f))
}
const metrics = await import('../src/host/metrics.js')

/** Whether each website answers (one more try before it counts as down): { name: { ok, ms, why } }. */
async function checkSites() {
  const ask = async (url) => {
    const t = Date.now()
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'uptime-check' } })
      await r.arrayBuffer()
      return r.ok ? { ok: true, ms: Date.now() - t } : { ok: false, why: `HTTP ${r.status}` }
    } catch (e) {
      return { ok: false, why: e.name === 'TimeoutError' ? 'timed out' : 'no answer' }
    }
  }
  const sites = Object.entries(readJson(path.join(STATE_DIR, 'sites.json'), {})).filter(([, u]) => typeof u === 'string' && /^https?:/.test(u))
  return Object.fromEntries(await Promise.all(sites.map(async ([n, u]) => [n, (await ask(u).then((r) => (r.ok ? r : ask(u))))])))
}
const sitesDue = now - (prev.sitesAt ?? 0) >= metrics.SITES_EVERY_S - 5
const sites = sitesDue ? await checkSites() : null
if (dryRun && sites && Object.keys(sites).length) console.log('websites:', JSON.stringify(sites))

if (!dryRun) {
  try {
    writeSample()
  } catch (e) {
    console.error(`heartbeat: couldn't write the metrics sample (${e.message})`)
  }
  writeFileSync(STATE, JSON.stringify({ at: now, healthy, pinged, lastPing: pinged ? now : lastPing, lastBad, sitesAt: sitesDue ? now : prev.sitesAt, problems, roughSince, rough, streams: list.map((s) => s.id), last, youtube: yt }, null, 2) + '\n')
}
