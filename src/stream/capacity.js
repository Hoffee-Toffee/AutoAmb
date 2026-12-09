/**
 * How far ahead a stream must render to stay on the clock (the user's rule,
 * 2026-12-09: what is played at wall time T is what was generated for T).
 *
 * A real-time stream starts at a future T on the grid. Rendering begins
 * `lead` seconds before T, the encoder starts at T, and chunk i is due at
 * T + i × chunk (less the writer's own small lead). With `workers` chunks
 * rendering at once and at most `buffer` chunks rendered ahead of the one
 * being written (as in streamer.js), a chunk that isn't ready when due stalls
 * the stream, and everything after it then plays late.
 *
 *   simulate(took, o)   replay measured render times through that schedule
 *   recommend(took, o)  the smallest buffer, and the lead it needs, that keep
 *                       every chunk ready at least `safety` seconds early
 *   summarize(took, o)  speed and spread of the measured times
 *
 * `took` is each chunk's measured render time in seconds, in stream order, as
 * a capacity run records them (with `workers` rendering at once, so contention
 * is included; a real-time run with idle workers renders a little faster).
 * Pure maths, no I/O: the Studio and the tests use it too.
 */

/**
 * @param {number[]} took  render time of each chunk (s)
 * @param {{ chunk: number, workers: number, buffer: number, lead: number, sliceLead?: number }} o
 * @returns {{ lateStart: number, underruns: number, stalled: number, minMargin: number, margins: number[], ready: number[], due: number[] }}
 *   Times are seconds from the stream's start T (rendering starts at −lead).
 *   lateStart: how long after T the start-up buffer was ready (0 = on time).
 */
export function simulate(took, { chunk, workers, buffer, lead, sliceLead = 1 }) {
  const n = took.length
  const ready = new Array(n).fill(Infinity)
  const inflight = [] // { i, f } finish times
  let next = 0
  let writeIndex = 0
  const start = (t) => {
    while (inflight.length < workers && next < n && next < writeIndex + buffer + 1) {
      inflight.push({ i: next, f: t + took[next] })
      next++
    }
  }
  const pop = () => {
    let k = 0
    for (let j = 1; j < inflight.length; j++) if (inflight[j].f < inflight[k].f) k = j
    return inflight.splice(k, 1)[0]
  }
  const advanceTo = (t) => {
    while (inflight.length) {
      let k = 0
      for (let j = 1; j < inflight.length; j++) if (inflight[j].f < inflight[k].f) k = j
      if (inflight[k].f > t) break
      const e = inflight.splice(k, 1)[0]
      ready[e.i] = e.f
      start(e.f)
    }
  }
  const waitFor = (i) => {
    while (ready[i] === Infinity) {
      if (!inflight.length) start(Math.max(...ready.filter(Number.isFinite), -lead))
      const e = pop()
      ready[e.i] = e.f
      start(e.f)
    }
    return ready[i]
  }

  start(-lead)
  // Start-up: the encoder waits for the first `buffer` chunks, then for T.
  let startup = -lead
  for (let i = 0; i < Math.min(buffer, n); i++) startup = Math.max(startup, waitFor(i))
  const live = Math.max(0, startup)
  let stalled = 0
  let underruns = 0
  const margins = []
  const due = []
  for (let i = 0; i < n; i++) {
    const d = live + stalled + i * chunk - sliceLead
    advanceTo(d)
    writeIndex = i
    start(d)
    const r = waitFor(i)
    due.push(d)
    margins.push(d - r)
    if (r > d + 0.005) {
      underruns++
      stalled += r - d
    }
  }
  return { lateStart: live, underruns, stalled, minMargin: margins.length ? Math.min(...margins) : Infinity, margins, ready, due }
}

/**
 * The smallest buffer (in chunks, up to `maxBuffer`) that keeps every chunk at
 * least `safety` seconds early, and the lead it needs (start-up buffer ready
 * `safety` seconds before T), rounded up to `round` seconds.
 * @returns {{ buffer: number, lead: number, minMargin: number } | null}  null if none does
 */
export function recommend(took, { chunk, workers, safety = chunk, maxBuffer = 40, round = 15, sliceLead = 1 }) {
  for (let buffer = 1; buffer <= maxBuffer; buffer++) {
    // With no lead, lateStart is how long the start-up buffer takes to render.
    const startup = simulate(took, { chunk, workers, buffer, lead: 0, sliceLead }).lateStart
    const lead = Math.ceil((startup + safety) / round) * round
    const r = simulate(took, { chunk, workers, buffer, lead, sliceLead })
    if (r.underruns === 0 && r.lateStart === 0 && r.minMargin >= safety) return { buffer, lead, minMargin: r.minMargin }
  }
  return null
}

/** Speed (s of audio per s of wall time, all workers together) and the spread of render times. */
export function summarize(took, { chunk, workers }) {
  if (!took.length) return { chunks: 0 }
  const sorted = [...took].sort((a, b) => a - b)
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  const mean = took.reduce((a, b) => a + b, 0) / took.length
  // The worst stretch: the most a run of consecutive chunks falls behind the clock.
  let behind = 0
  let worst = 0
  for (const t of took) {
    behind = Math.max(0, behind + t / workers - chunk)
    worst = Math.max(worst, behind)
  }
  return {
    chunks: took.length,
    mean,
    median: q(0.5),
    p95: q(0.95),
    max: sorted.at(-1),
    speed: (chunk * workers) / mean,
    worstBehind: worst,
  }
}
