/**
 * Handover: a new process takes a stream over from the one running it, with only YouTube's
 * reconnect as a gap (a plain restart is off air for the lead and the wait for the grid).
 *
 * Both processes share the stream's run folder (out/stream/<project>/<stream>/):
 *   1. The new process finds the old one live (status.json: its pid, alive, written in the last
 *      20 s, and `handover: true`, which says the old one understands this). It picks a time T on
 *      the grid far enough ahead to render its start-up buffer, and writes handover.json
 *      { from, to, at: T, state: "preparing" }.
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
 * The process streaming from this run folder now, if any: { pid, handover } (handover: whether it
 * can hand over). Null when there is none (no status, stopped, stale, or this process).
 */
export function liveRun(runDir, { now = Date.now() / 1000, self = process.pid, isAlive = alive } = {}) {
  const s = readJson(path.join(runDir, 'status.json'))
  if (!s || s.pid === self || !['live', 'buffering'].includes(s.state)) return null
  if (!(now - s.updated < 20) || !isAlive(s.pid)) return null
  return { pid: s.pid, handover: s.handover === true }
}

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
