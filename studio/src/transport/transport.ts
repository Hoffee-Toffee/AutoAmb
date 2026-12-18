// The transport's state (STUDIO-SPEC.md section 7): what is heard (a layer
// alone along a test shape, or the mix from a moment), which version (Saved,
// Draft or a named variant), held-step A/B, loudness matching and the seed.
// One Player plays it; edits to the draft while playing are heard from the
// next chunk.
import { useMemo } from 'react'
import { create } from 'zustand'
import { useDraft, type Files } from '../state/draft'
import { Player, type Pick, type Status } from './player'
import { levelAt, shapeOf, type ShapeId } from './shapes'
import { configurePreview, stopPreview } from './preview'

export interface Variant { name: string; files: Files }
export type Moment = 'now' | 'next-high' | 'next-cut'

interface TransportState {
  hearing: 'alone' | 'mix'
  shape: ShapeId
  holdAt: number
  moment: Moment
  seed: string
  version: string // 'Saved', 'Draft' or a variant's name
  variants: Variant[]
  held: { on: boolean; every: number; labels: string[] }
  matched: boolean
  status: Status
  /** What is playing: the layer (alone), the shape's keys and the sets heard (all: null), for the response view. */
  playing: { layer: string | null; keys: [number, number][] | null; from: number; sets: string[] | null } | null
  /** The layer on screen (the transport bar's), for editors that play it (stems). */
  onScreen: string | null
  /** The sounds scheduled for the layer playing alone (seconds along its shape), from the transport bar. */
  scheduled: { layer: string; events: { set: string; file: string; start: number; duration: number }[] } | null
  set: (patch: Partial<Omit<TransportState, 'set' | 'play' | 'seek' | 'playMixAt' | 'stop' | 'addVariant' | 'removeVariant' | 'newTake' | 'setSeed'>>) => void
  /** Play; a layer alone can start part-way along its shape (`start` seconds), and play only some of its sets. */
  play: (layer: string | null, start?: number, opts?: { sets?: string[] }) => Promise<void>
  /** Move the playhead along the shape (starts playing the layer alone if stopped). */
  seek: (layer: string | null, at: number) => void
  /** Play the mix from an absolute time (Listen); seeks if the mix is already playing nearby. */
  playMixAt: (t: number) => void
  stop: () => void
  addVariant: (name: string) => void
  removeVariant: (name: string) => void
  /** A new random seed (a new take). */
  newTake: () => void
  /** Use this seed ('' = the project's); what is playing restarts with it. */
  setSeed: (seed: string) => void
}

export const player = new Player()

// Lanes soloed / muted in Listen: they apply to the mix wherever it plays.
export const useLanes = create<{ solo: string[]; mute: string[] }>(() => ({ solo: [], mute: [] }))
const mixWhat = () => {
  const { solo, mute } = useLanes.getState()
  return { mode: 'mix' as const, ...(solo.length ? { solo } : {}), ...(mute.length ? { mute } : {}) }
}
useLanes.subscribe(() => {
  if (player.playing && player.mode === 'mix') player.setWhat(mixWhat())
})
const IDLE: Status = { playing: false, waiting: false, pos: null, label: null, renderMs: null, stalls: 0, momentary: -Infinity, shortTerm: -Infinity, integrated: -Infinity, byLabel: {}, gainDb: {}, error: null }
const randomSeed = () => Math.random().toString(36).slice(2, 8)

/** The draft's changed files (what a "Draft" version sends). */
function draftFiles(): Files {
  const d = useDraft.getState()
  return Object.fromEntries(d.dirty().map((p) => [p, d.draft[p] ?? null]))
}

// Versions the server knows, by their files (it compiles each once).
const registered = new Map<string, string>()
export async function versionFor(files: Files): Promise<string> {
  if (!Object.keys(files).length) return 'saved'
  const k = JSON.stringify(files)
  const hit = registered.get(k)
  if (hit) return hit
  const res = await fetch('/api/version', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  if (data.error) throw new Error(`This version doesn't compile: ${data.error}`)
  registered.set(k, data.version)
  return data.version
}
/** The version being heard (Saved, Draft or a variant), as the server knows it. */
export const versionHeard = () => versionFor(filesOf(useTransport.getState().version))
export const filesOf = (label: string): Files =>
  label === 'Saved' ? {} : label === 'Draft' ? draftFiles() : (useTransport.getState().variants.find((v) => v.name === label)?.files ?? {})

/** dB → gain, matching each version to the first one measured (±12 dB). */
function matchGain(label: string): number {
  const { matched, status, held, version } = useTransport.getState()
  if (!matched) return 1
  const labels = held.on ? held.labels : [version]
  const ref = labels.map((l) => status.byLabel[l]).find((v) => Number.isFinite(v))
  const own = status.byLabel[label]
  if (ref === undefined || !Number.isFinite(own)) return 1
  return 10 ** (Math.max(-12, Math.min(12, ref - own)) / 20)
}

async function startOf(moment: Moment, seed: string): Promise<number> {
  const now = Math.floor(Date.now() / 1000)
  if (moment === 'now') return now
  const t = await (await fetch(`/api/timeline?from=${now}&to=${now + 6 * 3600}&step=3600&seed=${encodeURIComponent(seed)}`)).json()
  const times: number[] = moment === 'next-cut' ? (t.cuts ?? []).map((c: { time: number }) => c.time) : (t.highs ?? []).map((h: { start?: number; time?: number }) => h.start ?? h.time ?? NaN)
  const next = times.filter((x) => Number.isFinite(x) && x > now + 20).sort((a, b) => a - b)[0]
  if (next === undefined) throw new Error(`No ${moment === 'next-cut' ? 'cut' : 'high'} in the next 6 hours for this seed.`)
  return Math.floor(next - 20) // a little before, to hear it arrive
}

export const useTransport = create<TransportState>((set, get) => ({
  hearing: 'alone',
  shape: 'steps',
  holdAt: 1,
  moment: 'now',
  seed: '', // the project's own seed (its plan is warmed when the server starts)
  version: 'Draft',
  variants: [],
  held: { on: false, every: 6, labels: ['Saved', 'Draft'] },
  matched: false,
  status: IDLE,
  playing: null,
  onScreen: null,
  scheduled: null,
  set: (patch) => {
    set(patch)
    // Changes to which version plays (or its level) apply from the next chunk.
    if (player.playing && ('version' in patch || 'held' in patch || 'matched' in patch)) player.refresh()
  },
  playMixAt: (t) => {
    set({ hearing: 'mix' })
    if (player.playing && player.mode === 'mix' && get().playing?.layer === null && Math.abs((get().status.pos ?? -1e9) - t) < 900) player.seek(t)
    else void get().play(null, t)
  },
  seek: (layer, at) => {
    const p = get().playing
    if (player.playing && p?.layer && p.layer === layer) player.seek(at)
    else void get().play(layer, at)
  },
  play: async (layer, start, opts) => {
    stopPreview()
    const s = get()
    const alone = s.hearing === 'alone' && layer
    try {
      const shape = shapeOf(s.shape, s.holdAt)
      const from = alone ? Math.max(0, Math.min(shape.length - 0.5, Math.round((start ?? 0) * 100) / 100)) : (start ?? (await startOf(s.moment, s.seed)))
      const sets = alone && opts?.sets?.length ? opts.sets : null
      const what = alone ? ({ mode: 'solo' as const, layer, keys: shape.keys, ...(sets ? { sets } : {}) }) : mixWhat()
      const pick = async (pos: number): Promise<Pick> => {
        const st = get()
        const label = st.held.on && st.held.labels.length ? st.held.labels[Math.floor(pos / st.held.every + 1e-6) % st.held.labels.length] : st.version
        return { version: await versionFor(filesOf(label)), label, gain: matchGain(label) }
      }
      await player.play({ what, seed: s.seed, from, to: alone ? shape.length : undefined }, pick)
      // After play(): its own stop() of what was playing clears this.
      set({ playing: { layer: alone ? layer : null, keys: alone ? shape.keys : null, from, sets } })
    } catch (err) {
      set({ status: { ...IDLE, error: err instanceof Error ? err.message : String(err) } })
    }
  },
  stop: () => {
    player.stop()
    set({ playing: null })
  },
  addVariant: (name) => {
    const files = draftFiles()
    set({ variants: [...get().variants.filter((v) => v.name !== name), { name, files }], version: name })
    if (player.playing) player.refresh()
  },
  removeVariant: (name) => {
    const s = get()
    set({ variants: s.variants.filter((v) => v.name !== name), version: s.version === name ? 'Draft' : s.version, held: { ...s.held, labels: s.held.labels.filter((l) => l !== name) } })
    if (player.playing) player.refresh()
  },
  newTake: () => get().setSeed(randomSeed()),
  setSeed: (seed) => {
    set({ seed })
    const p = get().playing
    if (player.playing) void get().play(p?.layer ?? null, p?.layer ? (get().status.pos ?? 0) : undefined, { sets: p?.sets ?? undefined })
  },
}))

// One thing sounds at a time: a file preview stops the transport (and play() stops a preview).
configurePreview({
  onStart: () => { if (player.playing) useTransport.getState().stop() },
  version: () => versionFor(filesOf(useTransport.getState().version)),
})

player.subscribe((status) => {
  useTransport.setState({ status, ...(status.playing ? {} : { playing: null }) })
})

/** The sets and files of `layer` sounding now (it playing alone), so what plays can light up. */
export function useSounding(layer: string | null): { sets: Set<string>; files: Set<string> } {
  const key = useTransport((s) => {
    const pos = s.status.pos
    if (!layer || s.playing?.layer !== layer || pos === null || s.scheduled?.layer !== layer) return ''
    // a tenth of a second is enough, and keeps renders down
    const now = s.scheduled.events.filter((e) => e.start <= pos && pos < e.start + e.duration)
    return JSON.stringify([[...new Set(now.map((e) => e.set))].sort(), [...new Set(now.map((e) => e.file))].sort()])
  })
  return useMemo(() => {
    const [sets, files] = key ? (JSON.parse(key) as [string[], string[]]) : [[], []]
    return { sets: new Set(sets), files: new Set(files) }
  }, [key])
}

/** The intensity the layer alone is playing at now (for the response view). */
export function intensityNow(): number | null {
  const s = useTransport.getState()
  if (!s.playing?.keys || s.status.pos === null) return null
  return levelAt(s.playing.keys, s.status.pos)
}

// Edits to the draft while the Draft plays: heard from the next chunk (debounced).
let timer: ReturnType<typeof setTimeout> | null = null
useDraft.subscribe((now, before) => {
  if (now.draft === before.draft || !player.playing) return
  const s = useTransport.getState()
  const uses = s.held.on ? s.held.labels.includes('Draft') : s.version === 'Draft'
  if (!uses) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => player.refresh(), 400)
})
