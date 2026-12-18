// The Soundscape place (SOUNDSCAPE-SPEC.md): Listen, Rules and Streams in one.
// What the middle shows, what is selected (its editor is in the right
// sidebar), the stream the Picture shows, and the Picture's view settings.
import { scopedKey } from './scope'
import { create } from 'zustand'

export type View = 'timeline' | 'forecast' | 'picture' | 'runs' | 'audits'
export type Selection =
  | { kind: 'director' }
  | { kind: 'tag'; tag: string }
  | { kind: 'defaults' }
  | { kind: 'stream'; stream: string }
  | { kind: 'box' }
  | { kind: 'visuals' }
  | null
export type Overlay = 'none' | 'desktop' | 'mobile' | 'thumbnail'
export type PlayerSize = 'default' | 'theatre' | 'fullscreen'
export type Zoom = 'fit' | '100'

interface SoundscapeState {
  view: View
  selected: Selection
  stream: string
  overlay: Overlay
  player: PlayerSize
  safeArea: boolean
  zoom: Zoom
  /** Unsaved visuals from the editor: the Picture draws them (approximate) until they're saved. */
  draftVisuals: unknown | null
  setView: (v: View) => void
  select: (s: Selection) => void
  set: (patch: Partial<Pick<SoundscapeState, 'stream' | 'overlay' | 'player' | 'safeArea' | 'zoom' | 'draftVisuals'>>) => void
}

const KEY = scopedKey('soundscape')
const kept = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return v && typeof v === 'object' ? (v as Partial<SoundscapeState>) : {}
  } catch {
    return {}
  }
})()

// The address can set the view (linkable, and for screenshots):
// ?place=soundscape&view=picture&stream=debug&overlay=desktop&player=theatre&safe=1&zoom=fit
const q = new URLSearchParams(location.search)
const pick = <T extends string>(k: string, ok: readonly T[]): T | undefined => (ok.includes(q.get(k) as T) ? (q.get(k) as T) : undefined)
const qStream = q.get('stream') && /^[a-z0-9_-]+$/i.test(q.get('stream')!) ? q.get('stream')! : undefined

export const useSoundscape = create<SoundscapeState>((set) => ({
  view: pick('view', ['timeline', 'forecast', 'picture', 'runs', 'audits'] as const) ?? kept.view ?? 'timeline',
  selected: qStream ? { kind: 'stream', stream: qStream } : (kept.selected ?? null),
  stream: qStream ?? kept.stream ?? 'main',
  // Default: the desktop picture with no overlay (the user, 2026-12-09).
  overlay: pick('overlay', ['none', 'desktop', 'mobile', 'thumbnail'] as const) ?? 'none',
  player: pick('player', ['default', 'theatre', 'fullscreen'] as const) ?? 'fullscreen',
  safeArea: q.get('safe') === '1',
  zoom: pick('zoom', ['fit', '100'] as const) ?? 'fit',
  draftVisuals: null,
  setView: (view) => set({ view }),
  select: (selected) => set((s) => (selected?.kind === 'stream' ? { selected, stream: selected.stream } : { selected, stream: s.stream })),
  set: (patch) => set(patch),
}))

useSoundscape.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ view: s.view, selected: s.selected, stream: s.stream }))
  } catch {
    /* storage blocked */
  }
})
