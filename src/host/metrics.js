// The box's own numbers over time, for the weekly report: the pure part of scripts/heartbeat.js (which writes a
// sample a minute) and scripts/report.js (which sums up a week and sends it).
//
// A sample is one line of JSON in ~/.autoamb/metrics/<UTC date>.jsonl:
//   { t, cpu: { total, idle }, mem: { total, available }, egress: <bytes this month>, subs,
//     s: { "<project>/<stream>": { ok, pid, underruns, restarts, yt: { status, health, video, viewers, views, likes, checks } } } }
// checks (heartbeat.js videoChecks): { privacy, blocked, onlyIn, rejected, kids, embeddable }.
// sites: { "<name>": { ok, ms, why } }, only there when the websites were asked (every 5 min; ~/.autoamb/sites.json).
// t is in seconds. cpu holds /proc/stat's counters (jiffies since boot), so two samples give the busy share
// between them. yt is only there when YouTube was asked (every 5 min); a stream's ok is the heartbeat's verdict.

export const SAMPLE_S = 60
/** A gap between samples longer than this is time with no checks (the box or the heartbeat was off). */
export const GAP_S = 150
/** How often the websites are asked (heartbeat.js). */
export const SITES_EVERY_S = 300

/** /proc/stat's first line as { total, idle } (idle includes iowait). */
export function cpuFromStat(text) {
  const f = text.split('\n')[0].trim().split(/\s+/).slice(1).map(Number)
  const total = f.slice(0, 8).reduce((a, b) => a + (b || 0), 0)
  return { total, idle: (f[3] || 0) + (f[4] || 0) }
}

/** /proc/meminfo as { total, available } in bytes. */
export function memFromMeminfo(text) {
  const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0) * 1024
  return { total: kb('MemTotal'), available: kb('MemAvailable') }
}

/** The JSONL files (by UTC date, YYYY-MM-DD.jsonl) that can hold samples from `from` to `to` (seconds). */
export function filesFor(from, to) {
  const out = []
  const day = 86400
  for (let d = Math.floor(from / day) - 1; d <= Math.floor(to / day); d++) out.push(new Date(d * day * 1000).toISOString().slice(0, 10) + '.jsonl')
  return out
}

/** Parse JSONL text into samples (bad lines skipped). */
export function parseLines(text) {
  const out = []
  for (const l of text.split('\n')) {
    if (!l.trim()) continue
    try {
      const j = JSON.parse(l)
      if (typeof j.t === 'number') out.push(j)
    } catch {}
  }
  return out
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0)

/**
 * A week (or any window) summed up: { from, to, streams: { id: {...} }, box: {...}, subs }.
 * Per stream: seconds on air (ok), down spells [{ from, to }] (not ok), seconds with no checks, underruns,
 * restarts (systemd's count going up), process changes (a new pid: a restart or a deploy's handover),
 * viewers (average and peak, from YouTube's concurrent viewers), and views / likes gained.
 */
export function summarise(samples, from, to) {
  const xs = samples.filter((x) => x.t >= from && x.t < to).sort((a, b) => a.t - b.t)
  const ids = [...new Set(xs.flatMap((x) => Object.keys(x.s ?? {})))].sort()
  const streams = {}
  for (const id of ids) {
    let onAir = 0
    let noChecks = 0
    const spells = []
    let underruns = 0
    let restarts = 0
    let pidChanges = 0
    let prev = null
    let cur = null // the current down spell
    const viewers = []
    const counts = new Map() // video → { first, last } of views / likes
    let checks = null // the latest
    const flagged = new Set() // every problem the checks showed this week
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i]
      const v = x.s?.[id]
      const next = xs[i + 1]?.t ?? Math.min(to, x.t + SAMPLE_S)
      const gap = next - x.t
      const span = gap > GAP_S ? SAMPLE_S : gap // a sample stands for the time to the next, or its own minute
      if (gap > GAP_S) noChecks += gap - span
      if (!v) continue
      if (v.ok) {
        onAir += span
        if (cur) cur = null
      } else {
        if (!cur) spells.push((cur = { from: x.t, to: x.t + span }))
        else cur.to = x.t + span
      }
      if (prev) {
        if (v.pid === prev.pid) underruns += Math.max(0, (v.underruns ?? 0) - (prev.underruns ?? 0))
        else {
          pidChanges++
          underruns += v.underruns ?? 0
        }
        restarts += Math.max(0, (v.restarts ?? 0) - (prev.restarts ?? 0))
      }
      prev = v
      const yt = v.yt
      if (yt && typeof yt.viewers === 'number') viewers.push({ t: x.t, n: yt.viewers })
      if (yt?.checks) {
        checks = yt.checks
        for (const p of checkProblems(yt.checks)) flagged.add(p)
      }
      if (yt?.video) {
        const c = counts.get(yt.video) ?? { first: yt, last: yt }
        c.last = yt
        counts.set(yt.video, c)
      }
    }
    const gain = (k) => sum([...counts.values()].map((c) => Math.max(0, (c.last[k] ?? 0) - (c.first[k] ?? 0))))
    const peak = viewers.reduce((a, b) => (!a || b.n > a.n ? b : a), null)
    const down = sum(spells.map((s) => s.to - s.from))
    streams[id] = {
      onAir,
      down,
      noChecks,
      spells,
      underruns,
      restarts,
      pidChanges,
      viewers: viewers.length ? { average: sum(viewers.map((v) => v.n)) / viewers.length, peak: peak.n, peakAt: peak.t } : null,
      views: counts.size ? gain('views') : null,
      likes: counts.size ? gain('likes') : null,
      checks,
      flagged: [...flagged],
    }
  }
  // Websites: each check stands for the time to the next one.
  const sites = {}
  const asked = xs.filter((x) => x.sites)
  asked.forEach((x, i) => {
    const gap = (asked[i + 1]?.t ?? x.t + SITES_EVERY_S) - x.t
    const span = gap > SITES_EVERY_S * 2.5 ? SITES_EVERY_S : gap
    for (const [name, v] of Object.entries(x.sites)) {
      const s = (sites[name] ??= { up: 0, down: 0, spells: [], times: [], cur: null })
      if (v.ok) {
        s.up += span
        s.cur = null
        if (typeof v.ms === 'number') s.times.push(v.ms)
      } else {
        s.down += span
        if (!s.cur) s.spells.push((s.cur = { from: x.t, to: x.t + span, why: v.why ?? null }))
        else s.cur.to = x.t + span
      }
    }
  })
  for (const s of Object.values(sites)) {
    const ms = s.times.sort((a, b) => a - b)
    s.ms = ms.length ? { usual: ms[Math.floor((ms.length - 1) / 2)], slow: ms[Math.floor((ms.length - 1) * 0.95)] } : null
    delete s.times
    delete s.cur
  }
  // The box: CPU busy share between samples, memory in use, egress sent.
  const busy = []
  for (let i = 1; i < xs.length; i++) {
    const a = xs[i - 1].cpu
    const b = xs[i].cpu
    if (!a || !b || b.total <= a.total || xs[i].t - xs[i - 1].t > GAP_S) continue
    busy.push(1 - (b.idle - a.idle) / (b.total - a.total))
  }
  const mem = xs.filter((x) => x.mem?.total).map((x) => x.mem.total - x.mem.available)
  let egressWeek = 0
  let egressMonth = null
  let egressFrom = null
  let egressTo = null
  for (let i = 0; i < xs.length; i++) {
    const e = xs[i].egress
    if (typeof e !== 'number') continue
    egressFrom ??= xs[i].t
    egressTo = xs[i].t
    if (egressMonth !== null) egressWeek += e >= egressMonth ? e - egressMonth : e // a new month starts again from 0
    egressMonth = e
  }
  const sorted = [...busy].sort((a, b) => a - b)
  const subs = xs.filter((x) => typeof x.subs === 'number')
  return {
    from,
    to,
    streams,
    sites,
    box: {
      cpu: busy.length ? { average: sum(busy) / busy.length, p95: sorted[Math.floor((sorted.length - 1) * 0.95)], peak: sorted.at(-1) } : null,
      mem: mem.length ? { average: sum(mem) / mem.length, peak: Math.max(...mem), total: xs.findLast((x) => x.mem?.total)?.mem.total } : null,
      egressWeek: egressMonth === null ? null : egressWeek,
      egressMonth,
      egressSpan: egressFrom === null ? 0 : egressTo - egressFrom,
    },
    subs: subs.length ? { now: subs.at(-1).subs, gained: subs.at(-1).subs - subs[0].subs } : null,
  }
}

/** What's wrong in a video's checks (heartbeat.js videoChecks), in words; [] if nothing. */
export function checkProblems(c) {
  const out = []
  if (c.rejected) out.push(`rejected by YouTube (${c.rejected})`)
  if (c.blocked) out.push(`blocked in ${c.blocked} countr${c.blocked > 1 ? 'ies' : 'y'} (likely a copyright claim)`)
  if (c.onlyIn !== null && c.onlyIn !== undefined) out.push(`only allowed in ${c.onlyIn} countr${c.onlyIn === 1 ? 'y' : 'ies'} (likely a copyright claim)`)
  if (c.kids) out.push('marked made for kids (chat and comments are off)')
  if (c.embeddable === false) out.push("can't be embedded")
  return out
}

const TZ = 'Pacific/Auckland'
const when = (t, opts) => new Date(t * 1000).toLocaleString('en-NZ', { timeZone: TZ, ...opts })
const day = (t) => when(t, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')
const clock = (t) => when(t, { hour: '2-digit', minute: '2-digit', hour12: false })
/** 3725 → "1 h 2 min"; under a minute → "<1 min". */
export function duration(s) {
  if (s < 60) return s > 0 ? '<1 min' : '0 min'
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}
const gb = (b) => (b / 1e9 >= 100 ? (b / 1e9).toFixed(0) : (b / 1e9).toFixed(1)) + ' GB'
const pct = (x, digits = 0) => (x * 100).toFixed(digits) + '%'

/**
 * The report as plain text (an email body). `names`: id → a display name. `egressCap`: the free allowance in bytes.
 * `monthEnd` (seconds): when the egress month ends, for the forecast.
 */
export function renderReport(sum_, { names = {}, egressCap = 10e12, monthEnd = null } = {}) {
  const { from, to, streams, sites = {}, box, subs } = sum_
  const lines = [`${day(from)} ${clock(from)} – ${day(to)} ${clock(to)} (NZ time)`, '']
  const ids = Object.keys(streams)
  if (!ids.length) lines.push('No streams were checked this week.', '')
  for (const id of ids) {
    const s = streams[id]
    const checked = s.onAir + s.down
    lines.push(names[id] ? `${names[id]} (${id})` : id)
    const share = checked ? s.onAir / checked : 0
    lines.push(`  On air ${pct(share, share < 1 && share >= 0.995 ? 2 : 1)}${s.down ? `, off ${duration(s.down)} in ${s.spells.length} spell${s.spells.length > 1 ? 's' : ''}` : ''}${s.noChecks ? ` (and ${duration(s.noChecks)} not checked)` : ''}`)
    const worst = [...s.spells].sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 3)
    for (const w of worst) lines.push(`    ${day(w.from)} ${clock(w.from)}, ${duration(w.to - w.from)}`)
    lines.push(`  Underruns ${s.underruns}, restarts ${s.restarts}${s.pidChanges > s.restarts ? ` (+${s.pidChanges - s.restarts} handover${s.pidChanges - s.restarts > 1 ? 's' : ''})` : ''}`)
    if (s.viewers) lines.push(`  Viewers ${s.viewers.average.toFixed(1)} on average, peak ${s.viewers.peak} (${day(s.viewers.peakAt)} ${clock(s.viewers.peakAt)})`)
    else lines.push('  Viewers: no numbers from YouTube')
    if (s.views !== null) lines.push(`  Views +${s.views}, likes +${s.likes}`)
    if (s.checks) {
      const now = checkProblems(s.checks)
      const gone = (s.flagged ?? []).filter((p) => !now.includes(p))
      lines.push(`  YouTube checks: ${s.checks.privacy ?? '?'}, ${now.length ? now.join('; ') : 'no blocks or rejections'}`)
      if (gone.length) lines.push(`    earlier this week: ${gone.join('; ')}`)
    } else lines.push('  YouTube checks: no numbers from YouTube')
    lines.push('')
  }
  if (Object.keys(sites).length) {
    lines.push('Websites')
    for (const [name, s] of Object.entries(sites)) {
      const share = s.up / (s.up + s.down)
      lines.push(`  ${name}: up ${pct(share, share < 1 && share >= 0.995 ? 2 : 1)}${s.down ? `, down ${duration(s.down)} in ${s.spells.length} spell${s.spells.length > 1 ? 's' : ''}` : ''}${s.ms ? `; answers in ${(s.ms.usual / 1000).toFixed(1)} s, ${(s.ms.slow / 1000).toFixed(1)} s at its slowest 5%` : ''}`)
      for (const w of [...s.spells].sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 3)) lines.push(`    ${day(w.from)} ${clock(w.from)}, ${duration(w.to - w.from)}${w.why ? ` (${w.why})` : ''}`)
    }
    lines.push('')
  }
  lines.push('Box')
  if (box.cpu) lines.push(`  CPU ${pct(box.cpu.average)} on average, ${pct(box.cpu.p95)} at the busiest 5% of minutes, peak ${pct(box.cpu.peak)}`)
  if (box.mem) lines.push(`  Memory ${gb(box.mem.average)} on average (${pct(box.mem.average / box.mem.total)}), peak ${gb(box.mem.peak)} of ${gb(box.mem.total)}`)
  // Oracle may reclaim an Always Free box idle for 7 days: CPU (95th percentile), network and memory all under 20%.
  // The network is always far under (a few Mbit/s of the shape's Gbit/s), so CPU and memory decide.
  if (box.cpu && box.mem && box.cpu.p95 < 0.2 && box.mem.average / box.mem.total < 0.2) lines.push('  Warning: Oracle could count the box as idle (CPU and memory under 20%) and reclaim it.')
  if (box.egressMonth !== null) {
    // Per day over the time it was measured (a new box has less than the week).
    const perDay = box.egressWeek / (Math.max(box.egressSpan || 0, 3600) / 86400)
    const left = monthEnd ? Math.max(0, (monthEnd - to) / 86400) : 0
    const forecast = box.egressMonth + perDay * left
    lines.push(`  Data out: ${gb(box.egressWeek)} this week; ${gb(box.egressMonth)} so far this month, ~${gb(forecast)} by its end (${pct(forecast / egressCap, 1)} of the ${egressCap / 1e12} TB free)`)
    lines.push(`  Oracle: $0 expected (Always Free)${forecast > egressCap ? ' — but data out is heading over the free amount' : ''}`)
  }
  if (subs) lines.push('', `Channel: ${subs.now} subscribers (${subs.gained >= 0 ? '+' : ''}${subs.gained} this week)`)
  lines.push('', 'Copyright claims are emailed by YouTube and listed in YouTube Studio (they are not in its API); a block or rejection above is what a claim would do to a stream.')
  return lines.join('\n') + '\n'
}
