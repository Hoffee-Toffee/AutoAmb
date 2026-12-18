// Where the Studio is: the place, and the layer, set and file open in it. Every one has an address
// (?place=layer&layer=whispers&set=soft&file=…), so any name shown anywhere can link to it, a link can be
// shared, and Back / Forward step through where you've been.
import { create } from 'zustand'

export type Place = 'layer' | 'soundscape' | 'library'
export interface Where {
  place: Place
  layer: string | null
  set: string | null
  /** A file (library path) open in the editor: in the set when there is one, else from the Library. */
  file: string | null
}

const PLACES: Place[] = ['layer', 'soundscape', 'library']
const KEYS = ['layer', 'set', 'file'] as const

/** An address (a location's search part) as a Where; values it doesn't say are null. */
export function parseWhere(search: string, fallback: Partial<Where> = {}): Where {
  const q = new URLSearchParams(search)
  const p = q.get('place')
  // old addresses: the places Listen, Rules and Streams are in the Soundscape now
  const place: Place = PLACES.includes(p as Place) ? (p as Place) : p === 'listen' || p === 'rules' || p === 'streams' ? 'soundscape' : fallback.place ?? 'layer'
  const get = (k: (typeof KEYS)[number]) => q.get(k) ?? (p ? null : fallback[k] ?? null)
  return { place, layer: get('layer'), set: get('set'), file: get('file') }
}

/** The address of a Where, keeping the other things in `search` (a view, a stream, an overlay). */
export function addressOf(w: Where, search = ''): string {
  const q = new URLSearchParams(search)
  q.set('place', w.place)
  for (const k of KEYS) {
    const v = w[k]
    if (v) q.set(k, v)
    else q.delete(k)
  }
  return `?${q.toString()}`
}

interface NavState extends Where {
  /**
   * Go somewhere. A new layer clears the set and file, a new set or place clears the file, unless they are given.
   * `replace`: no new Back step (for corrections, such as a layer that went away).
   */
  go: (to: Partial<Where>, opts?: { replace?: boolean }) => void
}

export const useNav = create<NavState>((set, get) => ({
  ...parseWhere(typeof location === 'undefined' ? '' : location.search),
  go: (to, opts) => {
    const cur = get()
    const next: Where = { place: to.place ?? cur.place, layer: cur.layer, set: cur.set, file: cur.file }
    if (to.layer !== undefined && to.layer !== cur.layer) {
      next.layer = to.layer
      next.set = null
      next.file = null
    }
    if (to.set !== undefined && to.set !== next.set) {
      next.set = to.set
      next.file = null
    }
    if (next.place !== cur.place) next.file = null // a file is open in one place
    if (to.file !== undefined) next.file = to.file
    if (KEYS.every((k) => next[k] === cur[k]) && next.place === cur.place) return
    set(next)
    if (typeof history !== 'undefined') {
      const url = addressOf(next, location.search)
      if (opts?.replace) history.replaceState(null, '', url)
      else history.pushState(null, '', url)
    }
  },
}))

// Back / Forward: the address says where.
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    const cur = useNav.getState()
    useNav.setState(parseWhere(location.search, cur))
  })
}

/** The words for a Where, for breadcrumbs: [label, where it goes][]. */
export function crumbs(w: Where): { label: string; to: Partial<Where> }[] {
  const out: { label: string; to: Partial<Where> }[] = []
  if (w.place === 'layer') {
    out.push({ label: 'Layers', to: { place: 'layer', set: null, file: null } })
    if (w.layer) out.push({ label: w.layer, to: { place: 'layer', layer: w.layer, set: null, file: null } })
    if (w.layer && w.set) out.push({ label: w.set, to: { place: 'layer', layer: w.layer, set: w.set, file: null } })
  } else if (w.place === 'library') out.push({ label: 'Library', to: { place: 'library', file: null } })
  else out.push({ label: 'Soundscape', to: { place: 'soundscape' } })
  if (w.file) out.push({ label: w.file.split('/').pop() ?? w.file, to: {} })
  return out
}
