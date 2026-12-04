// What Listen shows: a window of the mix (start, length) and, when opened from
// a mark, that mark. Shared so the Marks drawer can open Listen at a mark.
import { create } from 'zustand'

export interface Mark {
  id: string
  streamTime: number
  wallTime: string
  pack: string
  seed: string
  engine: string
  note: string
  state: 'open' | 'fixed' | 'file-problem' | 'wont-fix'
  comment: string
  fixedIn: string | null
  asHeard: { pack: string; exact: boolean; why: string } | null
}

interface ListenState {
  from: number
  length: number
  mark: Mark | null
  /** Open a window (seconds since 1970) of `length` seconds. */
  show: (from: number, length?: number) => void
  /** Open a mark: a window with the mark a third of the way in. */
  openMark: (m: Mark) => void
}

export const useListen = create<ListenState>((set, get) => ({
  from: Math.floor(Date.now() / 1000 / 10) * 10,
  length: 180,
  mark: null,
  show: (from, length = get().length) => set({ from: Math.floor(from), length, mark: null }),
  openMark: (m) => set({ from: Math.floor(m.streamTime - get().length / 3), mark: m }),
}))
