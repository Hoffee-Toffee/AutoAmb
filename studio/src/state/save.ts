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

/** Save every changed file, or only `only` (with an optional note). The caller refetches the project on success or conflicts. */
export async function saveDraft(qc: QueryClient, note = '', only?: string[]): Promise<SaveResult> {
  const d = useDraft.getState()
  const dirty = d.dirty().filter((p) => !only || only.includes(p))
  if (!dirty.length) return { saved: true, unchanged: true }
  const files = Object.fromEntries(dirty.map((p) => [p, d.draft[p] ?? null]))
  const base = Object.fromEntries(dirty.map((p) => [p, d.saved[p] ?? null]))
  try {
    const r = await api<SaveResult>('/api/save', { method: 'POST', body: { files, base, note } })
    if (r.saved) {
      d.markSaved(dirty)
      qc.invalidateQueries({ queryKey: ['history'] })
      qc.invalidateQueries({ queryKey: ['audits'] })
      qc.invalidateQueries({ queryKey: ['lib-info'] })
    }
    return r
  } catch (err) {
    return { saved: false, error: String(err) }
  }
}

/**
 * A layer's status light (as in Statamic): 'published' (green: published and
 * saved), 'changed' (orange: unsaved changes), 'unpublished' (no light).
 */
export type Light = 'published' | 'changed' | 'unpublished'
export function lightOf(json: { status?: unknown } | undefined, dirty: boolean): Light {
  if (dirty) return 'changed'
  return json?.status === 'published' ? 'published' : 'unpublished'
}
export const LIGHT_COLOR: Record<Light, string | null> = { published: 'var(--mantine-color-green-6)', changed: 'var(--mantine-color-orange-6)', unpublished: null }
export const LIGHT_TEXT: Record<Light, string> = {
  published: 'Published and saved: plays in packs, streams and the mix.',
  changed: 'Unsaved changes.',
  unpublished: 'Unpublished: left out of packs, streams and the mix (you can still play it alone).',
}
