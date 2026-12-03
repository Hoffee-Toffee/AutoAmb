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
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const MERGE_MS = 1500

export const useDraft = create<DraftState>((set, get) => ({
  saved: {},
  draft: {},
  past: [],
  future: [],
  load: (files) => set({ saved: files, draft: files, past: [], future: [] }),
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
}))
