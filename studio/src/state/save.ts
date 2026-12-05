// Saving the draft, shared by the Changes drawer's Save button and Ctrl+S.
import type { QueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from './draft'
import { useChecks } from './checks'

export interface SaveResult { saved: boolean; id?: string; unchanged?: boolean; problems?: { file: string; message: string }[]; error?: string | null; conflicts?: string[] }

/** Why the draft can't be saved now, or null (nothing to save counts as a reason too). */
export function whyNotSave(): string | null {
  const d = useDraft.getState()
  const dirty = d.dirty()
  const checks = useChecks.getState()
  if (!dirty.length) return 'Nothing to save.'
  if (checks.checking) return 'Still checking the changes.'
  if ([...checks.server, ...checks.studio].some((c) => c.level === 'error' && (c.file === 'project' || dirty.includes(c.file)))) return 'Fix the errors to save.'
  if (d.outside.some((p) => dirty.includes(p))) return 'Some files changed on disk: reload or keep yours first.'
  return null
}

/** Save every changed file (with an optional note). The caller refetches the project on success or conflicts. */
export async function saveDraft(qc: QueryClient, note = ''): Promise<SaveResult> {
  const d = useDraft.getState()
  const dirty = d.dirty()
  const files = Object.fromEntries(dirty.map((p) => [p, d.draft[p] ?? null]))
  const base = Object.fromEntries(dirty.map((p) => [p, d.saved[p] ?? null]))
  try {
    const r = await api<SaveResult>('/api/save', { method: 'POST', body: { files, base, note } })
    if (r.saved) {
      d.markSaved(dirty)
      qc.invalidateQueries({ queryKey: ['history'] })
      qc.invalidateQueries({ queryKey: ['lib-info'] })
    }
    return r
  } catch (err) {
    return { saved: false, error: String(err) }
  }
}
