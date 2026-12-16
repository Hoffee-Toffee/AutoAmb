// The Studio server's API (src/studio/server.js), as TanStack Query hooks.
import { useQuery } from '@tanstack/react-query'
import type { LayerJson } from './model/kinds'

export interface ProjectResponse {
  dir: string
  project: Record<string, unknown>
  tags: Record<string, { limit?: number; excludes?: string[]; notes?: string }>
  layers: Record<string, LayerJson>
  /** Each file's own settings (fileSettings.json: library path → trim, fades, level); null: none. */
  fileSettings: Record<string, Record<string, number>> | null
  problems: string[]
  error: string | null
  library: string | null
  schemas: Record<string, unknown>
  now: number
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const res = await fetch(path, {
    signal: init?.signal,
    method: init?.method ?? 'GET',
    headers: init?.body ? { 'Content-Type': 'application/json' } : {},
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw Object.assign(new Error(data.error ?? res.statusText), { status: res.status, data })
  return data as T
}

/** An API error's status and body (e.g. a 409 listing audits not passed). */
export const errorData = (err: unknown) => (err as { status?: number; data?: Record<string, unknown> }) ?? {}

export const useProject = () => useQuery({ queryKey: ['project'], queryFn: () => api<ProjectResponse>('/api/project') })
