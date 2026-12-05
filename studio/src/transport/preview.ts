// The one preview player (audit 3.1–3.3): every file preview (Library, a
// set's files, Listen's "▶ the file" and "As heard") plays here, so only one
// sounds at a time. Starting a preview stops the transport and starting the
// transport stops the preview (transport.ts wires both ways). Esc stops it.
//
// A file in a layer plays at the level the layer would play it (3.2): its
// normalisation gain × the set's volume × the master volume, from the
// server's /api/preview-levels. Without a layer (a library file no layer
// uses) or with "raw" on, it plays as the file is. The level goes through a
// Web Audio GainNode, so boosts work as well as cuts, then the same safety
// limiter as the transport.
import { create } from 'zustand'

/** A file in a layer: where its level comes from. `candidate`: not in the set yet (being picked), level as if it were. */
export interface LevelOf { layer: string; set?: string; file: string; candidate?: boolean }

export interface PreviewState {
  /** What is loaded (the caller's key, e.g. "file:folder/name"), null: nothing. */
  key: string | null
  label: string | null
  /** Sounding (not paused). */
  playing: boolean
  pos: number | null
  duration: number | null
  /** Play files as they are, not at their layer's level. */
  raw: boolean
  /** The level this preview plays at (dB) and where it came from; null: as the file is. */
  level: { db: number; note: string } | null
  error: string | null
}

const IDLE = { key: null, label: null, playing: false, pos: null, duration: null, level: null, error: null }
export const usePreview = create<PreviewState>(() => ({ ...IDLE, raw: false }))

// Hooks the transport fills in (no import cycle): stop it, and which version's levels to use.
let hooks: { onStart: () => void; version: () => Promise<string> } = { onStart: () => {}, version: async () => 'saved' }
export function configurePreview(h: typeof hooks) {
  hooks = h
}

let ctx: AudioContext | null = null
let el: HTMLAudioElement | null = null
let gain: GainNode | null = null
let ended: (() => void) | null = null
let current: { url: string; level: LevelOf | null } | null = null
let token = 0

function graph() {
  if (!ctx) {
    ctx = new AudioContext()
    el = new Audio()
    el.preload = 'auto'
    const src = ctx.createMediaElementSource(el)
    gain = new GainNode(ctx, { gain: 1 })
    const limiter = new DynamicsCompressorNode(ctx, { threshold: -1, knee: 0, ratio: 20, attack: 0.003, release: 0.1 })
    src.connect(gain).connect(limiter).connect(ctx.destination)
    el.ontimeupdate = () => usePreview.setState({ pos: el!.currentTime })
    el.onloadedmetadata = () => usePreview.setState({ duration: Number.isFinite(el!.duration) ? el!.duration : null })
    el.onplay = () => usePreview.setState({ playing: true })
    el.onpause = () => usePreview.setState({ playing: false })
    el.onended = () => {
      const then = ended
      stopPreview()
      then?.()
    }
    el.onerror = () => usePreview.setState({ playing: false, error: "the file couldn't be played" })
  }
  return { ctx, el: el!, gain: gain! }
}

// Levels per (version, layer), fetched once.
const levels = new Map<string, Promise<{ master: number; sets: Record<string, { volume: number; files: Record<string, number> }> }>>()
export function levelsOf(version: string, layer: string, candidate?: { set: string; file: string }) {
  const k = `${version}|${layer}${candidate ? `|${candidate.set}|${candidate.file}` : ''}`
  let p = levels.get(k)
  if (!p) {
    const body = { version, layer, ...(candidate ? { set: candidate.set, candidates: [candidate.file] } : {}) }
    p = fetch('/api/preview-levels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
      const data = await r.json()
      if (!r.ok) throw new Error(data.error ?? r.statusText)
      return data
    })
    p.catch(() => levels.delete(k))
    levels.set(k, p)
    while (levels.size > 40) levels.delete(levels.keys().next().value!)
  }
  return p
}

/** The gain a file plays at in its layer, and a note on where it comes from. */
export async function levelFor(of: LevelOf): Promise<{ gain: number; note: string }> {
  const v = await hooks.version()
  const l = await levelsOf(v, of.layer, of.candidate && of.set ? { set: of.set, file: of.file } : undefined)
  const set = of.set && l.sets[of.set]?.files[of.file] !== undefined ? of.set : Object.keys(l.sets).find((s) => l.sets[s].files[of.file] !== undefined)
  if (!set) throw new Error(`${of.file} isn't in ${of.layer}`)
  const norm = l.sets[set].files[of.file]
  const vol = l.sets[set].volume
  const db = (x: number) => (x > 0 ? `${(20 * Math.log10(x)).toFixed(1)} dB` : '−∞ dB')
  return { gain: norm * vol * l.master, note: `as ${of.layer}/${set} would play it at its loudest${of.candidate ? ' once added' : ''}: file ${db(norm)}, layer ${db(vol)}, master ${db(l.master)}` }
}

async function applyLevel(mine: number) {
  const { gain: g } = graph()
  const of = current?.level
  if (!of || usePreview.getState().raw) {
    g.gain.value = 1
    usePreview.setState({ level: null })
    return
  }
  try {
    const { gain: x, note } = await levelFor(of)
    if (mine !== token) return
    g.gain.value = x
    usePreview.setState({ level: { db: x > 0 ? 20 * Math.log10(x) : -Infinity, note }, error: null })
  } catch (err) {
    if (mine !== token) return
    // Unknown level: play it as it is, and say so.
    g.gain.value = 1
    usePreview.setState({ level: null, error: `played raw: ${err instanceof Error ? err.message : String(err)}` })
  }
}

/**
 * Play a file (or a render) from `at` seconds, stopping the transport and any
 * other preview. `level`: the file's layer (null: as the file is).
 */
export async function playPreview(url: string, opts: { key?: string; label?: string; at?: number; level?: LevelOf | null; onEnded?: () => void } = {}) {
  hooks.onStart()
  const { ctx: c, el: a } = graph()
  const mine = ++token
  ended = null
  a.pause()
  current = { url, level: opts.level ?? null }
  usePreview.setState({ ...IDLE, key: opts.key ?? url, label: opts.label ?? url.split('/').pop() ?? url })
  // The level first, so a file never starts at full level before its gain lands.
  await Promise.all([c.resume(), applyLevel(mine)])
  if (mine !== token) return
  ended = opts.onEnded ?? null
  if (!a.src.endsWith(url)) a.src = url
  const at = opts.at ?? 0
  if (a.readyState >= 1) a.currentTime = at
  else if (at > 0) a.addEventListener('loadedmetadata', () => { if (mine === token) a.currentTime = at }, { once: true })
  a.play().catch(() => {}) // interrupted by the next preview: fine
}

export function stopPreview() {
  token++
  ended = null
  current = null
  if (el) {
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
  usePreview.setState({ ...IDLE })
}

/** Pause or resume what is loaded. */
export function togglePreview() {
  if (!el || !current) return
  if (el.paused) {
    hooks.onStart()
    void ctx?.resume()
    el.play().catch(() => {})
  } else el.pause()
}

export function seekPreview(t: number) {
  if (!el || !current) return
  el.currentTime = Math.max(0, Math.min(Number.isFinite(el.duration) ? el.duration : t, t))
}

export function setPreviewRaw(raw: boolean) {
  usePreview.setState({ raw })
  if (current) void applyLevel(token)
}

/** Whether `key` is loaded (playing or paused). */
export const isPreview = (s: PreviewState, key: string) => s.key === key

// Esc stops a preview (before a drawer or dialog sees it).
if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !usePreview.getState().key) return
      e.stopImmediatePropagation()
      e.preventDefault()
      stopPreview()
    },
    true,
  )
}
