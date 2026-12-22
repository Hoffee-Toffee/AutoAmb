/**
 * Handover: a new process takes a stream over from the one running it, with only YouTube's
 * reconnect as a gap (a plain restart is off air for the lead and the wait for the grid).
 *
 * Both processes share the stream's run folder (out/stream/<project>/<stream>/):
 *   1. The new process finds the old one live (status.json: its pid, alive, written in the last
 *      20 s, and `handover: true`, which says the old one understands this). It picks a time T on
 *      the grid far enough ahead to render its start-up buffer, at a quiet moment if one comes
 *      within stream.json render.handoverWindow (pickHandoverTime), and writes handover.json
 *      { from, to, at: T, state: "preparing" }. It waits until shortly before T to render.
 *   2. With its buffer rendered, it sets state "ready" if T is still at least READY_NOTICE s away.
 *      If not, it gives up ("abandoned", exit 3); systemd tries again with a new T.
 *   3. The old process sees "ready" (it checks every second) and ends its stream exactly at T, on
 *      a chunk boundary, then closes its encoder as soon as that audio is out.
 *   4. The old process sets "released" once its encoder has closed (it may still be finishing
 *      chunks it rendered ahead; that doesn't matter). The new process waits for that (or for the
 *      old one to exit), then connects and sends from T: the audio carries on exactly where the old
 *      stream stopped.
 * Until step 3 nothing changes for viewers, so a new version that fails while preparing costs
 * nothing: the old stream keeps going.
 */
import { existsSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { createGlobalIntensity } from '../director/globalIntensity.js'

/** How far ahead a handover is planned at least (s): no one is off air while it renders. */
export const HANDOVER_LEAD = 60
/** The old process must hear "ready" this long before T (s): it checks every second. */
export const READY_NOTICE = 3
/** How long the new process waits for the old one to let go, after T, before stopping it (s). */
export const RELEASE_WAIT = 15

export const handoverFile = (runDir) => path.join(runDir, 'handover.json')

/** True if a process with this pid exists (EPERM: it does, as another user). */
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

function readJson(file) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  } catch {
    return null // half-written: as if absent
  }
}

/**
 * The process streaming from this run folder now, if any: { pid, handover, ingest } (handover: whether it
 * can hand over; ingest: which of YouTube's ingests it sends to, "primary" unless it says "backup"). Null when
 * there is none (no status, stopped, stale, or this process).
 */
export function liveRun(runDir, { now = Date.now() / 1000, self = process.pid, isAlive = alive } = {}) {
  const s = readJson(path.join(runDir, 'status.json'))
  if (!s || s.pid === self || !['live', 'buffering'].includes(s.state)) return null
  if (!(now - s.updated < 20) || !isAlive(s.pid)) return null
  return { pid: s.pid, handover: s.handover === true, ingest: s.ingest === 'backup' ? 'backup' : 'primary' }
}

/** The ingest a takeover comes in on, given the running stream's (render.handoverIngest "alternate"). */
export const otherIngest = (ingest) => (ingest === 'backup' ? 'primary' : 'backup')

export const readHandover = (runDir) => readJson(handoverFile(runDir))

export function writeHandover(runDir, h) {
  writeFileSync(handoverFile(runDir), JSON.stringify({ ...h, updated: Date.now() / 1000 }, null, 2))
}

/** For the old process: the time to stop at, once a handover from it is ready; else null. */
export function handoverAt(runDir, self = process.pid) {
  const h = readHandover(runDir)
  return h && h.from === self && h.state === 'ready' && Number.isFinite(h.at) ? h.at : null
}

/**
 * For the new process: wait (polling every 50 ms) until `pid` has let go of the stream: its
 * encoder closed ("released" in handover.json, when given a run folder) or it has exited. Up to
 * `seconds`; true if it did.
 */
export async function waitForRelease(pid, seconds, { runDir = null, isAlive = alive } = {}) {
  const until = Date.now() + seconds * 1000
  const released = () => runDir && readHandover(runDir)?.from === pid && readHandover(runDir)?.state === 'released'
  while (isAlive(pid) && !released()) {
    if (Date.now() > until) return false
    await new Promise((r) => setTimeout(r, 50))
  }
  return true
}

// ── when: a quiet moment ──

/**
 * What a picker needs from one config's plan (pure functions of T, as the engine is stateless):
 * the global intensity and its base level (director v2; null otherwise), its highs, and whether
 * a music layer (tag `music`) plays in [t0, t1).
 */
export function quietPlan(soundscape, mainConfig) {
  const d = mainConfig.director ?? {}
  const g = d.mode === 'v2' ? createGlobalIntensity(d.global, soundscape.seed) : null
  const layers = soundscape.layers
  const music = Object.keys(layers).filter((n) => (layers[n].tags ?? []).includes('music'))
  const constant = music.some((n) => layers[n].isConstant)
  return {
    level: g?.at ?? null,
    base: g?.baseAt ?? null,
    highs: g?.highsInRange ?? (() => []),
    music: (t0, t1) => constant || soundscape.director.activationsInRange(t0, t1).some((a) => music.includes(a.layer) && a.activationTime < t1 && a.retirement > t0),
  }
}

/**
 * Whether [T, T + span) is a quiet moment in a plan: the global intensity stays at its base
 * level (no high on top) or at or below `threshold` when given, no high is rising or holding,
 * and no music plays.
 */
export function isQuiet(plan, T, span, { threshold = null, step = 5 } = {}) {
  if (plan.music(T, T + span)) return false
  if (!plan.level) return true
  if (plan.highs(T, T + span).some((h) => h.start < T + span && h.holdEnd > T)) return false
  for (let t = T; t <= T + span + 1e-9; t += step) {
    if (plan.level(t) > (threshold ?? plan.base(t) + 0.02)) return false
  }
  return true
}

/**
 * The handover time: the first time on the grid from `earliest` to `earliest + window` that is
 * quiet in every plan (the new config's first, then the old one's), else quiet in the first
 * plan alone, else the earliest. { at, quiet, why }.
 */
export function pickHandoverTime({ earliest, grid, window = 0, span = 20, plans = [], threshold = null, step = 5 }) {
  const first = Math.ceil(earliest / grid - 1e-9) * grid
  if (!(window > 0) || !plans.length) return { at: first, quiet: false, why: 'at once' }
  const times = []
  for (let T = first; T <= earliest + window + 1e-9; T += grid) times.push(T)
  const tries = plans.length > 1 ? [[plans, 'quiet in the old and new plans'], [plans.slice(0, 1), 'quiet in the new plan']] : [[plans, 'quiet']]
  for (const [need, why] of tries) {
    const at = times.find((T) => need.every((p) => isQuiet(p, T, span, { threshold, step })))
    if (at != null) return { at, quiet: true, why }
  }
  return { at: first, quiet: false, why: `no quiet moment in the next ${Math.round(window / 60)} min` }
}
