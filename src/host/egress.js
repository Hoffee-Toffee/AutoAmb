// Outbound data for the month, and where it's heading: the pure part of scripts/egress-watch.js.
//
// Oracle's free outbound allowance is 10 TB per calendar month (counted here in UTC). The watcher samples
// the network interface's transmit counter every few minutes and keeps a running total for the month,
// carried across reboots (the kernel's counter starts from 0 at each boot). It counts everything the VM
// sends, a little more than Oracle bills (traffic inside Oracle's network is free), so it errs high.
//
// The forecast assumes a month of FORECAST_DAYS (32): one day longer than any real month, as wiggle room
// for spikes. It projects the faster of the last hour's and the last day's rate over what's left of that
// month, so a newly started stream shows up within the hour.
//
// For now it only measures and notifies. The plan for acting on it (HOSTING-SPEC §6, egress): above the
// forecast limit, lower the quality of streams from the lowest priority up, then stop streams the same way;
// at a hard limit on actual use, hold every stream until the month turns over.

export const TB = 1e12 // decimal terabytes: smaller than TiB, so the safer reading of "10 TB"
export const HOUR = 3600e3
export const DAY = 24 * HOUR
export const FORECAST_DAYS = 32

export const DEFAULTS = {
  capBytes: 10 * TB,
  forecastDays: FORECAST_DAYS,
  // Alerts, each sent once a month: forecast reaching a share of the cap, and actual use reaching one.
  forecastAlerts: [0.9, 1.0],
  usedAlerts: [0.9, 0.95, 0.99],
  keepSamplesMs: 25 * HOUR,
  minRateWindowMs: 15 * 60e3, // need this much history before forecasting
}

export function monthKey(ms) {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function monthStart(ms) {
  const d = new Date(ms)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}

export function emptyState(t) {
  return { month: monthKey(t), total: 0, last: null, samples: [], sent: {}, history: {} }
}

// Bytes sent since the last sample. Same boot and a counter that went up: the difference. A new boot (or a
// counter that went down, e.g. the interface was reset): everything the counter holds now was sent since.
export function delta(last, sample) {
  if (!last) return 0 // the first sample only sets the baseline (what came before isn't this watcher's)
  if (last.bootId === sample.bootId && sample.tx >= last.tx) return sample.tx - last.tx
  return sample.tx
}

// Rate (bytes/ms) over the window ending now: from the oldest kept sample at least `window` old, or the
// oldest one at all if the history is shorter. null if there's less than minWindow of history.
export function rateOver(samples, t, total, window, minWindow) {
  if (!samples.length) return null
  let from = samples[0]
  for (const s of samples) {
    if (t - s.t >= window) from = s
    else break
  }
  const span = t - from.t
  if (span < minWindow) return null
  return (total - from.total) / span
}

export function forecast(state, t, opts = DEFAULTS) {
  const r1 = rateOver(state.samples, t, state.total, HOUR, opts.minRateWindowMs)
  const r24 = rateOver(state.samples, t, state.total, DAY, opts.minRateWindowMs)
  const rates = [r1, r24].filter((r) => r != null)
  const end = monthStart(t) + opts.forecastDays * DAY
  const leftMs = Math.max(0, end - t)
  if (!rates.length) return { rate: null, rate1h: r1, rate24h: r24, leftMs, bytes: null }
  const rate = Math.max(...rates)
  return { rate, rate1h: r1, rate24h: r24, leftMs, bytes: state.total + rate * leftMs }
}

// One sample in, the new state out, with the report and any alerts newly due.
export function step(prev, sample, opts = DEFAULTS) {
  const t = sample.t
  let state = prev ? structuredClone(prev) : emptyState(t)
  const d = delta(state.last, sample)
  const month = monthKey(t)
  if (state.month !== month) {
    // A new month: close the old one. This sample's delta goes to the new month (at most one interval's
    // worth of the old month's traffic, counted against the new one: the safe side).
    state.history[state.month] = state.total
    state = { ...state, month, total: 0, samples: [], sent: {} }
  }
  state.total += d
  state.last = { tx: sample.tx, bootId: sample.bootId, t }
  state.samples.push({ t, total: state.total })
  state.samples = state.samples.filter((s) => t - s.t <= opts.keepSamplesMs)

  const f = forecast(state, t, opts)
  const report = {
    t,
    month,
    usedBytes: state.total,
    usedShare: state.total / opts.capBytes,
    capBytes: opts.capBytes,
    rateBytesPerSec: f.rate == null ? null : f.rate * 1000,
    rate1hBytesPerSec: f.rate1h == null ? null : f.rate1h * 1000,
    rate24hBytesPerSec: f.rate24h == null ? null : f.rate24h * 1000,
    forecastBytes: f.bytes,
    forecastShare: f.bytes == null ? null : f.bytes / opts.capBytes,
    forecastDays: opts.forecastDays,
    daysLeft: f.leftMs / DAY,
  }

  const alerts = []
  for (const share of opts.usedAlerts) {
    const key = `used-${Math.round(share * 100)}`
    if (report.usedShare >= share && !state.sent[key]) {
      state.sent[key] = t
      alerts.push({ key, kind: 'used', share })
    }
  }
  for (const share of opts.forecastAlerts) {
    const key = `forecast-${Math.round(share * 100)}`
    if (report.forecastShare != null && report.forecastShare >= share && !state.sent[key]) {
      state.sent[key] = t
      alerts.push({ key, kind: 'forecast', share })
    }
  }
  return { state, report, alerts }
}

export function fmtBytes(b) {
  if (b == null) return '?'
  if (b >= TB) return `${(b / TB).toFixed(2)} TB`
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`
  return `${(b / 1e6).toFixed(0)} MB`
}

export function fmtRate(bps) {
  if (bps == null) return '?'
  return `${((bps * 8) / 1e6).toFixed(2)} Mbps (${fmtBytes(bps * 30 * 86400)}/30 days)`
}

export function describe(report) {
  const pct = (x) => (x == null ? '?' : `${(x * 100).toFixed(1)}%`)
  return [
    `${report.month}: ${fmtBytes(report.usedBytes)} sent (${pct(report.usedShare)} of ${fmtBytes(report.capBytes)})`,
    `rate ${fmtRate(report.rateBytesPerSec)} [1 h ${fmtRate(report.rate1hBytesPerSec)}, 24 h ${fmtRate(report.rate24hBytesPerSec)}]`,
    `forecast ${fmtBytes(report.forecastBytes)} (${pct(report.forecastShare)}) by the end of a ${report.forecastDays}-day month, ${report.daysLeft.toFixed(1)} days left`,
  ].join('\n')
}

export function alertText(alert, report) {
  const pct = (x) => `${(x * 100).toFixed(0)}%`
  if (alert.kind === 'used') {
    return {
      title: `AutoAmb: ${pct(alert.share)} of the month's outbound data used`,
      body: `${fmtBytes(report.usedBytes)} of ${fmtBytes(report.capBytes)} sent in ${report.month}. Forecast: ${fmtBytes(report.forecastBytes)}. Past the cap Oracle bills outbound data.`,
    }
  }
  return {
    title: `AutoAmb: outbound data forecast at ${pct(report.forecastShare)} of the cap`,
    body: `At ${fmtRate(report.rateBytesPerSec)}, ${report.month} ends near ${fmtBytes(report.forecastBytes)} (cap ${fmtBytes(report.capBytes)}, ${fmtBytes(report.usedBytes)} so far). Lower quality or stop a stream to stay under.`,
  }
}
