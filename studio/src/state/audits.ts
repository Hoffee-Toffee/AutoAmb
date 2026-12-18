// Audits (AUDIT-SPEC.md): the server keeps them (<project>/audits.json); the
// page works out their state live against the unsaved draft with the same
// engine module (src/project/audits.js), so an edit shows at once which audits
// it will reset.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'
import { layerAudits, kindsFor } from '@engine/project/audits.js'
import { api } from '../api'
import { versionHeard } from '../transport/transport'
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
  waived: 'Skipped (with a reason)',
  changed: 'Changed since passed',
  flagged: 'Problem noted',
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

// ── reels and automatic checks (AUDIT-SPEC.md §1; src/studio/reels.js) ──
/** An automatic warning: never blocks, never passes; `clip` is the clip it relates to. */
export interface AuditWarning { kind: string; clip: string; set: string | null; file: string | null; text: string }
export interface Checks {
  layer: string
  levels: (number | null)[] | null
  level: { tag: string; median: (number | null)[]; reference: string | null; defaultReference: string | null; candidates: { name: string; levels: (number | null)[] | null }[] } | null
  warnings: AuditWarning[]
  counts: Record<string, number>
  bed: string[]
}
export interface ReelClip {
  id: string
  label: string
  what: string
  detail: string
  set: string | null
  file: string | null
  seconds: number
  warn: string[]
  measure?: boolean
}
export interface Reel { layer: string; kind: string; listen: string; clips: ReelClip[]; note: string | null }
export interface ClipAudio { url: string; type: string; lufs: number | null }

// Under ['audits', …], so a save or a recorded decision refreshes them too.
/** A layer's automatic warnings (measured; never blocking), each with the clip it relates to. */
export const useAuditWarnings = (name: string) =>
  useQuery({ queryKey: ['audits', 'checks', name], queryFn: () => api<Checks>(`/api/audits/checks?layer=${encodeURIComponent(name)}`), staleTime: 30_000, retry: false })
export const useReel = (name: string, kind: string) =>
  useQuery({ queryKey: ['audits', 'reel', name, kind], queryFn: () => api<Reel>(`/api/audits/reel?layer=${encodeURIComponent(name)}&kind=${kind}`), staleTime: 30_000, retry: false })
/** Warning counts per layer and kind, for the matrix (measured in the background on first ask). */
export const useCheckCounts = () =>
  useQuery({
    queryKey: ['audits', 'counts'],
    queryFn: () => api<{ counts: Record<string, Record<string, number>>; measuring: boolean; error: string | null }>('/api/audits/checks'),
    refetchInterval: (q) => (q.state.data?.measuring ? 4000 : false),
  })
/** A clip's audio, of the version being heard (the saved one when the draft has no such clip). */
export async function clipAudio(name: string, kind: string, id: string): Promise<ClipAudio> {
  const base = `/api/audits/clip?layer=${encodeURIComponent(name)}&kind=${kind}&id=${encodeURIComponent(id)}`
  const v = await versionHeard().catch(() => 'saved')
  if (v === 'saved') return api<ClipAudio>(base)
  return api<ClipAudio>(`${base}&version=${v}`).catch(() => api<ClipAudio>(base))
}

/** Set (or clear, null) the Level reference for a tag. */
export function useSetReference() {
  const qc = useQueryClient()
  return async (tag: string, layer: string | null) => {
    await api('/api/audits/reference', { method: 'POST', body: { tag, layer } })
    await qc.invalidateQueries({ queryKey: ['audits'] })
  }
}
