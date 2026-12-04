// The draft: every edit across project files, kept in the browser until Save
// (STUDIO-SPEC.md section 13). Edits are immer recipes; each records its patches,
// so undo/redo work across files and the Changes drawer can list them.
import { create } from 'zustand'
import { produceWithPatches, applyPatches, enablePatches, type Patch } from 'immer'

enablePatches()

export type Files = Record<string, unknown> // path (e.g. "layers/annc.json") → parsed JSON

interface Step {
  label: string
  at: number
  patches: Patch[]
  inverse: Patch[]
}

interface DraftState {
  saved: Files
  draft: Files
  /** The files on disk as last seen (after a load, a sync or a save). */
  disk: Files
  /** Drafted files changed on disk by something else since they were loaded. */
  outside: string[]
  past: Step[]
  future: Step[]
  /** Replace everything with what's on disk (after a load or a save). */
  load: (files: Files) => void
  /** Apply one edit; `recipe` mutates the draft (immer). */
  edit: (label: string, recipe: (draft: Files) => void) => void
  undo: () => void
  redo: () => void
  /** Files whose draft differs from the saved version. */
  dirty: () => string[]
  /**
   * The files on disk now (polled): files without drafts follow them; drafted
   * files changed outside go to `outside` for "reload / keep mine".
   */
  syncDisk: (disk: Files) => void
  /** Keep the draft of a file changed outside (it will save over the new disk version). */
  keepMine: (path: string) => void
  /** Drop the draft of a file and take what is on disk. */
  reload: (path: string) => void
  /** Undo all of one file's changes (an undoable edit). */
  revert: (path: string) => void
  /** These files were saved as drafted. */
  markSaved: (paths: string[]) => void
  /**
   * Bring back a draft kept from an earlier visit (after `load`): its files
   * whose base still matches the disk come back as drafts; those changed on
   * disk since also go to `outside` (reload / keep mine).
   */
  restore: (kept: KeptDraft) => void
}

/** What survives a page reload: the drafted files with their bases, and the history. */
export interface KeptDraft {
  v: 1
  base: Files
  draft: Files
  past: Step[]
  future: Step[]
}

/** The part of the state worth keeping: only drafted files (null: nothing to keep). */
export function keepOf(s: Pick<DraftState, 'saved' | 'draft' | 'past' | 'future' | 'dirty'>): KeptDraft | null {
  const dirty = s.dirty()
  if (!dirty.length) return null
  const base: Files = {}
  const draft: Files = {}
  for (const p of dirty) {
    if (p in s.saved) base[p] = s.saved[p]
    if (p in s.draft) draft[p] = s.draft[p]
  }
  return { v: 1, base, draft, past: s.past.slice(-200), future: s.future.slice(0, 200) }
}

// Undo steps that touch a file whose base changed under them can't apply any more.
const touches = (step: Step, path: string) => step.patches.some((p) => p.path[0] === path) || step.inverse.some((p) => p.path[0] === path)

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const MERGE_MS = 1500

export const useDraft = create<DraftState>((set, get) => ({
  saved: {},
  draft: {},
  disk: {},
  outside: [],
  past: [],
  future: [],
  load: (files) => set({ saved: files, draft: files, disk: files, outside: [], past: [], future: [] }),
  edit: (label, recipe) => {
    const [next, patches, inverse] = produceWithPatches(get().draft, recipe)
    if (!patches.length) return
    const now = Date.now()
    set((s) => {
      // Typing or dragging makes many small edits: same label within 1.5 s → one undo step.
      const last = s.past.at(-1)
      if (last && last.label === label && now - last.at < MERGE_MS) {
        const merged = { label, at: now, patches: [...last.patches, ...patches], inverse: [...inverse, ...last.inverse] }
        return { draft: next, past: [...s.past.slice(0, -1), merged], future: [] }
      }
      return { draft: next, past: [...s.past, { label, at: now, patches, inverse }], future: [] }
    })
  },
  undo: () => {
    const { past, draft } = get()
    const step = past.at(-1)
    if (!step) return
    set((s) => ({ draft: applyPatches(draft, step.inverse), past: past.slice(0, -1), future: [step, ...s.future] }))
  },
  redo: () => {
    const { future, draft } = get()
    const step = future[0]
    if (!step) return
    set((s) => ({ draft: applyPatches(draft, step.patches), past: [...s.past, step], future: future.slice(1) }))
  },
  dirty: () => {
    const { saved, draft } = get()
    const paths = new Set([...Object.keys(saved), ...Object.keys(draft)])
    return [...paths].filter((p) => !same(saved[p], draft[p])).sort()
  },
  syncDisk: (disk) => {
    const s = get()
    const changed = [...new Set([...Object.keys(s.disk), ...Object.keys(disk)])].filter((p) => !same(s.disk[p], disk[p]))
    if (!changed.length) return
    const dirty = new Set(s.dirty())
    const saved = { ...s.saved }
    const draft = { ...s.draft }
    const outside = new Set(s.outside)
    let { past, future } = s
    for (const p of changed) {
      if (dirty.has(p) && !same(draft[p], disk[p])) {
        outside.add(p)
        continue
      }
      // No draft (or the draft now equals the disk): follow the disk.
      if (disk[p] === undefined) {
        delete saved[p]
        delete draft[p]
      } else {
        saved[p] = disk[p]
        draft[p] = disk[p]
      }
      outside.delete(p)
      past = past.filter((st) => !touches(st, p))
      future = future.filter((st) => !touches(st, p))
    }
    set({ disk, saved, draft, outside: [...outside].sort(), past, future })
  },
  keepMine: (path) => {
    const s = get()
    const saved = { ...s.saved }
    if (s.disk[path] === undefined) delete saved[path]
    else saved[path] = s.disk[path]
    set({ saved, outside: s.outside.filter((p) => p !== path) })
  },
  reload: (path) => {
    const s = get()
    const saved = { ...s.saved }
    const draft = { ...s.draft }
    if (s.disk[path] === undefined) {
      delete saved[path]
      delete draft[path]
    } else {
      saved[path] = s.disk[path]
      draft[path] = s.disk[path]
    }
    set({ saved, draft, outside: s.outside.filter((p) => p !== path), past: s.past.filter((st) => !touches(st, path)), future: s.future.filter((st) => !touches(st, path)) })
  },
  revert: (path) => {
    const base = get().saved[path]
    get().edit(`revert ${path}`, (d) => {
      if (base === undefined) delete d[path]
      else d[path] = base as never
    })
  },
  markSaved: (paths) => {
    const s = get()
    const saved = { ...s.saved }
    const disk = { ...s.disk }
    for (const p of paths) {
      if (s.draft[p] === undefined) {
        delete saved[p]
        delete disk[p]
      } else {
        saved[p] = s.draft[p]
        disk[p] = s.draft[p]
      }
    }
    set({ saved, disk, outside: s.outside.filter((p) => !paths.includes(p)) })
  },
  restore: (kept) => {
    if (kept?.v !== 1) return
    const s = get()
    const saved = { ...s.saved }
    const draft = { ...s.draft }
    const outside = new Set(s.outside)
    const paths = [...new Set([...Object.keys(kept.base), ...Object.keys(kept.draft)])]
    for (const p of paths) {
      if (kept.draft[p] === undefined) delete draft[p]
      else draft[p] = kept.draft[p]
      if (!same(kept.base[p], s.disk[p])) {
        // Changed on disk since: the draft stays on its old base, flagged.
        if (kept.base[p] === undefined) delete saved[p]
        else saved[p] = kept.base[p]
        outside.add(p)
      }
    }
    // History steps are patches of the draft: they still apply to the kept
    // files. Steps that touched other files (since undone or reverted) can't be trusted.
    const ok = (st: Step) => [...st.patches, ...st.inverse].every((x) => paths.includes(String(x.path[0])))
    set({ saved, draft, outside: [...outside].sort(), past: kept.past.filter(ok), future: kept.future.filter(ok) })
  },
}))
