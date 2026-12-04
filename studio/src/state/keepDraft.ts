// Unsaved changes survive a reload: the draft is kept in localStorage (per
// Studio address) as you edit, brought back after the first load, and leaving
// the page with unsaved changes asks first.
import { useDraft, keepOf, type KeptDraft } from './draft'

const KEY = `autoamb.draft:${location.host}`

export function readKept(): KeptDraft | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as KeptDraft) : null
  } catch {
    return null
  }
}

let started = false
/** Start keeping the draft (call once, after the first load and restore). */
export function keepDraft() {
  if (started) return
  started = true
  let timer: ReturnType<typeof setTimeout> | null = null
  const write = () => {
    timer = null
    const kept = keepOf(useDraft.getState())
    try {
      if (kept) localStorage.setItem(KEY, JSON.stringify(kept))
      else localStorage.removeItem(KEY)
    } catch {
      // Over quota: keep the files without their history.
      const k = keepOf(useDraft.getState())
      if (k) localStorage.setItem(KEY, JSON.stringify({ ...k, past: [], future: [] }))
    }
  }
  useDraft.subscribe((s, prev) => {
    if (s.draft === prev.draft && s.saved === prev.saved && s.past === prev.past) return
    if (!timer) timer = setTimeout(write, 300)
  })
  addEventListener('pagehide', () => timer && write())
  addEventListener('beforeunload', (e) => {
    if (!useDraft.getState().dirty().length) return
    if (timer) write()
    e.preventDefault()
    e.returnValue = ''
  })
}
