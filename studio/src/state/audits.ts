// Audits (AUDIT-SPEC.md): the server keeps them (<project>/audits.json); the
// page works out their state live against the unsaved draft with the same
// engine module (src/project/audits.js), so an edit shows at once which audits
// it will reset.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'
import { layerAudits, kindsFor } from '@engine/project/audits.js'
import { api } from '../api'
import { useDraft } from './draft'

export type AuditState = 'todo' | 'flagged' | 'passed' | 'changed' | 'waived'
export interface AuditKind { id: string; label: string; version: number; listen: string }
export interface AuditFlag { note: string; set: string | null; file: string | null; state: 'open' | 'fixed' | 'wont-fix'; reason?: string; at?: string }
export interface Audit { kind: string; state: AuditState; changes: string[]; flags: AuditFlag[]; at: string | null; note: string; reason: string }
export type Gaps = Record<string, { kind: string; state: AuditState; changes: string[] }[]>
interface AuditsResponse {
  kinds: AuditKind[]
  layers: Record<string, Audit[]>
  stored: { layers?: Record<string, Record<string, unknown>>; waivers?: unknown[] }
  fileIds: Record<string, string>
}

export const AUDIT_COLOR: Record<AuditState, string> = {
  passed: 'var(--mantine-color-green-6)',
  waived: 'var(--mantine-color-blue-5)',
  changed: 'var(--mantine-color-orange-5)',
  flagged: 'var(--mantine-color-red-6)',
  todo: 'transparent',
}
export const AUDIT_TEXT: Record<AuditState, string> = {
  passed: 'Passed',
  waived: 'Waived (with a reason)',
  changed: 'Changed since passed',
  flagged: 'Flagged: open flags to resolve',
  todo: 'Not done',
}
/** Most behind first, for sorting. */
export const AUDIT_RANK: Record<AuditState, number> = { flagged: 0, changed: 1, todo: 2, waived: 3, passed: 4 }

export const useAudits = () => useQuery({ queryKey: ['audits'], queryFn: () => api<AuditsResponse>('/api/audits') })

/**
 * A layer's audits, live: against the draft (unsaved edits included). `saved`
 * is the state against the saved layer (what a pass is recorded against).
 */
export function useLayerAudits(name: string): { kinds: AuditKind[]; live: Audit[]; saved: Audit[]; dirty: boolean } {
  const q = useAudits()
  const path = `layers/${name}.json`
  const { layer, project, dirty } = useDraft(useShallow((s) => ({ layer: s.draft[path], project: s.draft['project.json'], dirty: s.dirty().includes(path) })))
  const data = q.data
  if (!data || !layer) return { kinds: data?.kinds ?? [], live: [], saved: data?.layers[name] ?? [], dirty }
  const live = layerAudits(name, layer, { project: project ?? {}, fileIds: data.fileIds }, data.stored) as unknown as Audit[]
  return { kinds: data.kinds, live, saved: data.layers[name] ?? [], dirty }
}

/** The kinds that apply to a layer (as drafted). */
export const kindsOf = (layer: unknown) => kindsFor(layer) as string[]

/** Record a decision (on the saved layer), then refresh. */
export function useRecordAudit() {
  const qc = useQueryClient()
  return async (body: { layer: string; kind: string; state?: 'passed' | 'waived' | 'todo'; note?: string; reason?: string; flag?: unknown }) => {
    const r = await api<Audit>('/api/audits/record', { method: 'POST', body })
    await qc.invalidateQueries({ queryKey: ['audits'] })
    return r
  }
}
