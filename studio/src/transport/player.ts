// The transport's player (STUDIO-SPEC.md section 7): plays a version of the
// project as 3 s chunks rendered by the engine (POST /api/chunk), scheduled
// back to back on the Web Audio clock.
//
// Chunks sit on a fixed 3 s grid of the spec's time (multiples of 3 s), and
// rendered chunks are kept in the browser: seeking or replaying reuses them,
// and only what hasn't been heard (for that version and seed) renders. A seek
// starts part-way into its grid chunk.
//
// Switching versions (an edit, A/B, a held step) takes effect at the next
// chunk that hasn't started: those are dropped and come from the new version,
// with a 50 ms crossfade. The engine is stateless, so sounds that span the
// switch carry on as the new version plans them.
//
// Loudness is measured per chunk (100 ms sub-blocks, before the limiter) and
// read back by play time, so the meter shows what is heard now and each
// version's own level (for matching).
import { LoudnessMeter, integratedOf, windowOf } from './loudness'

export type What =
  | { mode: 'solo'; layer: string; keys: [number, number][]; sets?: string[] }
  | { mode: 'mix'; solo?: string[]; mute?: string[] }

export interface Spec {
  what: What
  seed: string
  /** Seconds along the shape (solo) or absolute time (mix). */
  from: number
  /** Where to stop (solo: the shape's end); none plays on. */
  to?: number
}

/** Which version a chunk plays, its gain, and a label for the meter and UI. */
export interface Pick { version: string; label: string; gain: number }

export interface Status {
  playing: boolean
  /** Nothing sounding yet: waiting for a chunk to render. */
  waiting: boolean
  pos: number | null
  label: string | null
  renderMs: number | null
  stalls: number
  momentary: number
  shortTerm: number
  integrated: number
  /** Integrated loudness of what each version has played (by label). */
  byLabel: Record<string, number>
  /** The gain each version's latest chunk plays with (loudness matching), in dB. */
  gainDb: Record<string, number>
  error: string | null
}

interface Chunk { buffer: AudioBuffer; subs: number[] }

interface Item {
  pos: number // spec time of the buffer's first sample
  len: number // buffer length, seconds
  at: number // AudioContext time the buffer's first sample plays (earlier than now if started part-way)
  skip: number // seconds of the buffer not played (a seek into it)
  src: AudioBufferSourceNode
  gain: GainNode
  pick: Pick
  subs: number[] // raw mean squares per 100 ms (before `pick.gain`)
}

export const GRID = 3
const XFADE = 0.05
const AHEAD = 7 // seconds rendered ahead of what plays
const PARALLEL = 2
const KEEP = 0.6 // on a switch, chunks starting within this many seconds still play
const CACHED = 90 // chunks kept (~1 MB each)

const round = (x: number) => Math.round(x * 100) / 100
const gridStart = (pos: number) => round(Math.floor(pos / GRID + 1e-6) * GRID)

export class Player {
  private ctx: AudioContext | null = null
  private out: GainNode | null = null
  private spec: Spec | null = null
  private pick: (pos: number) => Promise<Pick> = async () => ({ version: 'saved', label: 'Saved', gain: 1 })
  private gen = 0
  private items: Item[] = []
  private played: Item[] = []
  private fetchPos = 0
  /** Where the next chunk starts on the clock; null: as soon as it's ready, `skip` seconds into it. */
  private nextAt: number | null = null
  private skip = 0
  private lastPick: Pick | null = null
  private pending: Promise<Item | null>[] = []
  private draining = -1 // the generation a drain loop is running for
  private halted = false // a chunk failed: wait for a refresh or seek
  private renderMs: number | null = null
  private stalls = 0
  private error: string | null = null
  private timer: number | null = null
  private listeners = new Set<(s: Status) => void>()
  private cache = new Map<string, Promise<Chunk>>()

  subscribe(fn: (s: Status) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  /** Start playing (stopping anything playing). `pick` chooses each chunk's version. */
  async play(spec: Spec, pick: (pos: number) => Promise<Pick>) {
    this.stop()
    this.ctx ??= new AudioContext({ sampleRate: 44100 })
    if (!this.out) {
      // A safety limiter only: the mix is made to peak under -1 dBFS.
      const limiter = new DynamicsCompressorNode(this.ctx, { threshold: -1, knee: 0, ratio: 20, attack: 0.003, release: 0.1 })
      this.out = new GainNode(this.ctx)
      this.out.connect(limiter).connect(this.ctx.destination)
    }
    await this.ctx.resume()
    this.spec = spec
    this.pick = pick
    this.stalls = 0
    this.played = []
    this.timer = window.setInterval(() => this.tick(), 200)
    this.seek(spec.from)
  }

  /** Jump to `pos` (spec time): queued chunks are dropped and playing restarts there. */
  seek(pos: number) {
    if (!this.ctx || !this.spec) return
    this.gen++
    this.pending = []
    for (const it of this.items) this.kill(it)
    this.items = []
    const p = round(Math.max(0, Math.min((this.spec.to ?? Infinity) - 0.5, pos)))
    this.fetchPos = gridStart(p)
    this.skip = round(p - this.fetchPos)
    this.nextAt = null
    this.lastPick = null
    this.halted = false
    this.error = null
    this.pump()
    this.emit()
  }

  stop() {
    this.gen++
    for (const it of this.items) this.kill(it)
    this.items = []
    this.pending = []
    this.lastPick = null
    this.spec = null
    if (this.timer !== null) window.clearInterval(this.timer)
    this.timer = null
    this.emit()
  }

  get playing() { return this.spec !== null }
  get mode() { return this.spec?.what.mode ?? null }

  /** Change what plays (e.g. lanes muted in the mix) from the next unstarted chunk. */
  setWhat(what: What) {
    if (!this.spec) return
    this.spec = { ...this.spec, what }
    this.refresh()
  }

  /**
   * The version (or its gain) changed: drop chunks that haven't started and
   * fetch them again. What is playing now finishes as it was.
   */
  refresh() {
    if (!this.ctx || !this.spec) return
    const now = this.ctx.currentTime
    // Chunks about to start stay too: a re-render couldn't arrive in time.
    const keep = this.items.filter((it) => it.at + it.skip <= now + KEEP)
    const drop = this.items.filter((it) => it.at + it.skip > now + KEEP)
    const last = keep.at(-1)
    if (!last) {
      this.seek(this.position() ?? drop[0]?.pos ?? this.spec.from)
      return
    }
    this.gen++
    this.pending = []
    for (const it of drop) this.kill(it)
    this.items = keep
    // Undo a crossfade-out planned toward a chunk that is now dropped.
    last.gain.gain.cancelScheduledValues(0)
    last.gain.gain.setValueAtTime(last.pick.gain, now)
    this.fetchPos = round(last.pos + last.len)
    this.nextAt = last.at + last.len
    this.lastPick = last.pick
    this.halted = false
    this.error = null
    this.pump()
  }

  private kill(it: Item) {
    try { it.src.stop() } catch { /* not started */ }
    it.src.disconnect()
    it.gain.disconnect()
  }

  /** Keep up to AHEAD seconds ready, PARALLEL requests at a time, scheduled in order. */
  private pump() {
    const spec = this.spec
    if (!spec || !this.ctx || this.halted) return
    const gen = this.gen
    const playingPos = this.position() ?? this.fetchPos
    while (this.pending.length < PARALLEL && this.fetchPos - playingPos < AHEAD && (spec.to === undefined || this.fetchPos < spec.to - 1e-6)) {
      const pos = this.fetchPos
      const len = round(Math.min(GRID, (spec.to ?? Infinity) - pos))
      this.fetchPos = round(pos + len)
      const before = this.pending.at(-1) ?? Promise.resolve(null)
      this.pending.push(this.fetchChunk(gen, pos, len, before))
    }
    if (this.draining !== gen && this.pending.length) void this.drain(gen)
  }

  private async drain(gen: number) {
    this.draining = gen
    while (this.pending.length && gen === this.gen) {
      const item = await this.pending[0].catch((err) => (this.fail(err), null))
      if (gen !== this.gen) return // a newer drain (or none) owns the queue
      this.pending.shift()
      if (item) this.schedule(item)
      this.pump()
    }
    if (this.draining === gen) this.draining = -1
  }

  /** A rendered chunk: from the cache, else from the server (and then cached). */
  private chunk(pick: Pick, from: number, seconds: number): Promise<Chunk> {
    const spec = this.spec!
    const key = JSON.stringify([pick.version, spec.what, spec.seed, from, seconds])
    const hit = this.cache.get(key)
    if (hit) {
      this.cache.delete(key) // most recent last
      this.cache.set(key, hit)
      return hit
    }
    const ctx = this.ctx!
    const p = (async () => {
      const t0 = performance.now()
      const res = await fetch('/api/chunk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: pick.version, what: spec.what, seed: spec.seed, from, seconds }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText)
      const buffer = await ctx.decodeAudioData(await res.arrayBuffer())
      this.renderMs = Number(res.headers.get('X-Render-Ms')) || Math.round(performance.now() - t0)
      const meter = new LoudnessMeter(buffer.sampleRate, buffer.numberOfChannels)
      meter.push(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)))
      return { buffer, subs: meter.subs }
    })()
    p.catch(() => this.cache.delete(key))
    this.cache.set(key, p)
    while (this.cache.size > CACHED) this.cache.delete(this.cache.keys().next().value!)
    return p
  }

  private async fetchChunk(gen: number, pos: number, len: number, before: Promise<Item | null>): Promise<Item | null> {
    // Picks go in order (the previous chunk's pick decides the crossfade).
    await before.catch(() => null)
    if (gen !== this.gen) return null
    const pick = await this.pick(pos)
    if (gen !== this.gen) return null
    // Into a different version mid-play: 50 ms more before the boundary, to crossfade.
    const xfade = this.lastPick && this.lastPick.version !== pick.version ? XFADE : 0
    this.lastPick = pick
    const from = round(pos - xfade)
    const { buffer, subs } = await this.chunk(pick, from, round(len + xfade))
    if (gen !== this.gen || !this.ctx || !this.out) return null
    const src = new AudioBufferSourceNode(this.ctx, { buffer })
    const gain = new GainNode(this.ctx, { gain: pick.gain })
    src.connect(gain).connect(this.out)
    return { pos: from, len: round(len + xfade), at: 0, skip: 0, src, gain, pick, subs }
  }

  private schedule(it: Item) {
    const ctx = this.ctx!
    const now = ctx.currentTime
    if (this.nextAt === null) {
      // The first chunk after a seek: start part-way in, as soon as it's here.
      const start = now + 0.03
      it.skip = Math.min(this.skip, it.len - 0.01)
      it.at = start - it.skip
      it.src.start(start, it.skip)
    } else {
      const prev = this.items.at(-1)
      const xfade = prev && prev.pick.version !== it.pick.version ? XFADE : 0
      let at = this.nextAt - xfade
      if (at < now + 0.01) {
        // Late: a gap now, and everything after moves along.
        this.stalls++
        at = now + 0.03
      } else if (xfade && prev) {
        const end = prev.at + prev.len
        prev.gain.gain.setValueAtTime(prev.pick.gain, end - XFADE)
        prev.gain.gain.linearRampToValueAtTime(0, end)
        it.gain.gain.setValueAtTime(0, at)
        it.gain.gain.linearRampToValueAtTime(it.pick.gain, at + XFADE)
      }
      it.at = at
      it.src.start(at)
    }
    this.items.push(it)
    this.nextAt = it.at + it.len
  }

  /** Where the playhead is, in the spec's time (null before anything sounds). */
  position(): number | null {
    if (!this.ctx) return null
    const now = this.ctx.currentTime
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i]
      if (it.at + it.skip <= now) return Math.min(it.pos + it.len, it.pos + (now - it.at))
    }
    return null
  }

  private tick() {
    const ctx = this.ctx
    if (!ctx || !this.spec) return
    const now = ctx.currentTime
    // Retire finished chunks into the played history (for the meter).
    while (this.items.length && this.items[0].at + this.items[0].len <= now) {
      const it = this.items.shift()!
      it.src.disconnect()
      it.gain.disconnect()
      this.played.push(it)
    }
    if (this.played.length > 400) this.played.splice(0, this.played.length - 400)
    const ended = this.spec.to !== undefined && this.fetchPos >= this.spec.to - 1e-6
    if (ended && !this.items.length && !this.pending.length) {
      this.stop()
      return
    }
    this.pump()
    this.emit()
  }

  /** Stop fetching (what is scheduled plays out); the next refresh or seek retries. */
  private fail(err: unknown) {
    this.error = err instanceof Error ? err.message : String(err)
    this.halted = true
    this.pending = []
    this.emit()
  }

  /** Sub-blocks heard so far (with each chunk's gain unless by label), oldest first. */
  private heard(label?: string) {
    const ctx = this.ctx
    if (!ctx) return []
    const now = ctx.currentTime
    const out: number[] = []
    for (const it of [...this.played, ...this.items]) {
      if (label && it.pick.label !== label) continue
      // Sub-blocks start after a crossfade lead-in's own offset; skip what a seek skipped.
      const lead = it.len - it.subs.length * 0.1
      const first = Math.max(0, Math.ceil((it.skip - lead) / 0.1 - 1e-6))
      const n = Math.min(it.subs.length, Math.floor((now - (it.at + lead)) / 0.1))
      const g = label ? 1 : it.pick.gain ** 2
      for (let i = first; i < n; i++) out.push(it.subs[i] * g)
    }
    return out
  }

  status(): Status {
    const all = this.heard()
    const byLabel: Record<string, number> = {}
    const gainDb: Record<string, number> = {}
    for (const it of [...this.played, ...this.items]) gainDb[it.pick.label] = 20 * Math.log10(it.pick.gain)
    for (const l of Object.keys(gainDb)) byLabel[l] = integratedOf(this.heard(l))
    const now = this.ctx?.currentTime ?? 0
    const sounding = this.items.find((it) => it.at + it.skip <= now && it.at + it.len > now)
    return {
      playing: this.spec !== null,
      waiting: this.spec !== null && !sounding && !this.error,
      pos: this.position(),
      label: sounding?.pick.label ?? null,
      renderMs: this.renderMs,
      stalls: this.stalls,
      momentary: windowOf(all, 4),
      shortTerm: windowOf(all, 30),
      integrated: integratedOf(all),
      byLabel,
      gainDb,
      error: this.error,
    }
  }

  private emit() {
    const s = this.status()
    for (const fn of this.listeners) fn(s)
  }
}
