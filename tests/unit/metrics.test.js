import { describe, expect, test } from 'vitest'
import { cpuFromStat, duration, filesFor, memFromMeminfo, parseLines, renderReport, summarise } from '../../src/host/metrics.js'

const T0 = Date.UTC(2026, 11, 12, 0, 0, 0) / 1000 // Sat 12 Dec 13:00 NZDT

/** A minute-by-minute run of samples for one stream; `at(i)` gives the stream's entry for minute i (or null). */
function run(minutes, at, extra = () => ({})) {
  const out = []
  for (let i = 0; i < minutes; i++) {
    const e = at(i)
    out.push({ t: T0 + i * 60, s: e ? { 'deadspace/debug': e } : {}, ...extra(i) })
  }
  return out
}

describe('metrics: reading /proc', () => {
  test('cpu and memory', () => {
    expect(cpuFromStat('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3')).toEqual({ total: 1000, idle: 850 })
    expect(memFromMeminfo('MemTotal:       12000000 kB\nMemFree: 1 kB\nMemAvailable:    9000000 kB\n')).toEqual({ total: 12000000 * 1024, available: 9000000 * 1024 })
  })
  test('files for a window cover the day before (UTC dates)', () => {
    expect(filesFor(T0, T0 + 86400)).toEqual(['2026-12-11.jsonl', '2026-12-12.jsonl', '2026-12-13.jsonl'])
  })
  test('bad lines are skipped', () => {
    expect(parseLines('{"t":1}\nnot json\n\n{"x":2}\n{"t":3}')).toEqual([{ t: 1 }, { t: 3 }])
  })
})

describe('metrics: a week summed up', () => {
  test('time on air and off, in spells', () => {
    const xs = run(100, (i) => ({ ok: !(i >= 10 && i < 13) && i !== 50, pid: 1, underruns: 0, restarts: 0 }))
    const s = summarise(xs, T0, T0 + 6000).streams['deadspace/debug']
    expect(s.down).toBe(4 * 60)
    expect(s.spells).toEqual([
      { from: T0 + 600, to: T0 + 780 },
      { from: T0 + 3000, to: T0 + 3060 },
    ])
    expect(s.onAir).toBe(96 * 60)
    expect(s.noChecks).toBe(0)
  })
  test('a gap in the samples is time not checked, not time off', () => {
    const xs = run(60, (i) => ({ ok: true, pid: 1 })).filter((x, i) => i < 20 || i >= 40)
    const s = summarise(xs, T0, T0 + 3600).streams['deadspace/debug']
    expect(s.noChecks).toBe(20 * 60)
    expect(s.down).toBe(0)
  })
  test('underruns per process, restarts from systemd, other new processes are handovers', () => {
    const xs = run(6, (i) => [
      { ok: true, pid: 1, underruns: 0, restarts: 0 },
      { ok: true, pid: 1, underruns: 2, restarts: 0 },
      { ok: true, pid: 2, underruns: 1, restarts: 1 }, // restarted by systemd, 1 underrun since
      { ok: true, pid: 2, underruns: 1, restarts: 1 },
      { ok: true, pid: 3, underruns: 0, restarts: 1 }, // a deploy's handover
      { ok: true, pid: 3, underruns: 3, restarts: 1 },
    ][i])
    const s = summarise(xs, T0, T0 + 360).streams['deadspace/debug']
    expect(s.underruns).toBe(2 + 1 + 3)
    expect(s.restarts).toBe(1)
    expect(s.pidChanges).toBe(2)
  })
  test('viewers, views and likes from YouTube, a new broadcast counted on its own', () => {
    const yt = { 0: { video: 'a', viewers: 1, views: 100, likes: 5 }, 5: { video: 'a', viewers: 4, views: 130, likes: 6 }, 10: { video: 'b', viewers: 2, views: 0, likes: 0 }, 15: { video: 'b', viewers: 1, views: 20, likes: 1 } }
    const xs = run(20, (i) => ({ ok: true, pid: 1, ...(yt[i] ? { yt: yt[i] } : {}) }))
    const s = summarise(xs, T0, T0 + 1200).streams['deadspace/debug']
    expect(s.viewers).toEqual({ average: 2, peak: 4, peakAt: T0 + 300 })
    expect(s.views).toBe(30 + 20)
    expect(s.likes).toBe(1 + 1)
  })
  test('the box: CPU between samples, memory, data out across a new month', () => {
    const xs = run(
      4,
      () => ({ ok: true, pid: 1 }),
      (i) => ({ cpu: { total: 1000 * i, idle: 900 * i - (i === 3 ? 100 : 0) }, mem: { total: 10e9, available: 10e9 - (i + 1) * 1e9 }, egress: [5e9, 6e9, 1e9, 3e9][i] }),
    )
    const b = summarise(xs, T0, T0 + 240).box
    expect(b.cpu.average).toBeCloseTo((0.1 + 0.1 + 0.2) / 3)
    expect(b.cpu.peak).toBeCloseTo(0.2)
    expect(b.mem).toEqual({ average: 2.5e9, peak: 4e9, total: 10e9 })
    expect(b.egressWeek).toBe(1e9 + 1e9 + 2e9)
    expect(b.egressMonth).toBe(3e9)
  })
})

describe('metrics: the report', () => {
  test('durations', () => {
    expect(duration(0)).toBe('0 min')
    expect(duration(30)).toBe('<1 min')
    expect(duration(3725)).toBe('1 h 2 min')
    expect(duration(7200)).toBe('2 h')
  })
  test('plain text with each stream and the box', () => {
    const xs = run(
      7 * 1440,
      (i) => ({ ok: i < 100 || i >= 175, pid: 1, underruns: 0, restarts: 0, ...(i % 5 === 0 ? { yt: { video: 'a', viewers: i === 500 ? 7 : 1, views: Math.floor(i / 10), likes: 0 } } : {}) }),
      (i) => ({ cpu: { total: 1000 * i, idle: 940 * i }, mem: { total: 12e9, available: 10e9 }, egress: 1e9 + i * 1e7 }),
    )
    xs[0].subs = 10
    xs.at(-1).subs = 12
    const text = renderReport(summarise(xs, T0, T0 + 7 * 86400), { names: { 'deadspace/debug': 'Dead Space · debug' }, monthEnd: Date.UTC(2027, 0, 1) / 1000 })
    expect(text).toMatch(/^Sat 12 Dec 13:00 – Sat 19 Dec 13:00 \(NZ time\)/)
    expect(text).toContain('Dead Space · debug (deadspace/debug)')
    expect(text).toContain('On air 99.3%, off 1 h 15 min in 1 spell')
    expect(text).toContain('Sat 12 Dec 14:40, 1 h 15 min')
    expect(text).toMatch(/Viewers 1\.0 on average, peak 7 \(Sat 12 Dec 21:20\)/)
    expect(text).toContain('CPU 6% on average')
    expect(text).toContain('Memory 2.0 GB on average (17%), peak 2.0 GB of 12.0 GB')
    expect(text).toContain('Oracle could count the box as idle')
    expect(text).toMatch(/Data out: 101 GB this week; 102 GB so far this month/)
    expect(text).toContain('Channel: 12 subscribers (+2 this week)')
    expect(text).toContain('YouTube checks: no numbers from YouTube')
  })

  test('YouTube checks: the latest, and a problem from earlier in the week', () => {
    const ok = { privacy: 'unlisted', blocked: 0, onlyIn: null, rejected: null, kids: false, embeddable: true }
    const yt = { 0: { video: 'a', checks: ok }, 5: { video: 'a', checks: { ...ok, blocked: 3 } }, 10: { video: 'a', checks: ok } }
    const xs = run(15, (i) => ({ ok: true, pid: 1, ...(yt[i] ? { yt: yt[i] } : {}) }))
    const sum = summarise(xs, T0, T0 + 900)
    expect(sum.streams['deadspace/debug'].flagged).toEqual(['blocked in 3 countries (likely a copyright claim)'])
    const text = renderReport(sum)
    expect(text).toContain('YouTube checks: unlisted, no blocks or rejections')
    expect(text).toContain('earlier this week: blocked in 3 countries (likely a copyright claim)')
    expect(text).toContain('Copyright claims are emailed by YouTube')
    const bad = renderReport(summarise(run(2, () => ({ ok: true, pid: 1, yt: { video: 'a', checks: { ...ok, kids: true, rejected: 'copyright' } } })), T0, T0 + 120))
    expect(bad).toContain('YouTube checks: unlisted, rejected by YouTube (copyright); marked made for kids')
  })
})

describe('websites', () => {
  const at = (i, a, b) => ({ t: 1_000_000 + i * 300, s: {}, sites: { one: a, two: b } })
  const up = { ok: true, ms: 200 }
  const down = { ok: false, why: 'HTTP 502' }
  const xs = [at(0, up, up), at(1, down, up), at(2, down, up), at(3, up, up), { t: 1_000_000 + 1000, s: {} }, at(4, up, up)]
  test('time up and down, in spells; samples without website checks change nothing', () => {
    const { sites } = summarise(xs, 0, 2_000_000)
    expect(sites.one).toMatchObject({ up: 900, down: 600, ms: { usual: 200, slow: 200 } })
    expect(sites.one.spells).toEqual([{ from: 1_000_300, to: 1_000_900, why: 'HTTP 502' }])
    expect(sites.two).toMatchObject({ up: 1500, down: 0, spells: [] })
  })
  test('time with no checks counts as neither', () => {
    expect(summarise([at(0, up, up), at(100, up, up)], 0, 2_000_000).sites.one).toMatchObject({ up: 600, down: 0 })
  })
  test('in the report, and left out when none are checked', () => {
    const text = renderReport(summarise(xs, 0, 2_000_000))
    expect(text).toMatch(/one: up 60\.0%, down 10 min in 1 spell; answers in 0\.2 s/)
    expect(text).toMatch(/10 min \(HTTP 502\)/)
    expect(renderReport(summarise([{ t: 1_000_000, s: {} }], 0, 2_000_000))).not.toContain('Websites')
  })
})
