// The Studio server's API (src/studio/server.js), as TanStack Query hooks.
import { useQuery } from '@tanstack/react-query'
import type { LayerJson } from './model/kinds'

export interface ProjectResponse {
  dir: string
  project: Record<string, unknown>
  tags: Record<string, { limit?: number; excludes?: string[]; notes?: string }>
  layers: Record<string, LayerJson>
  problems: string[]
  error: string | null
  library: string | null
  schemas: Record<string, unknown>
  now: number
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    headers: init?.body ? { 'Content-Type': 'application/json' } : {},
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data as T
}

export const useProject = () => useQuery({ queryKey: ['project'], queryFn: () => api<ProjectResponse>('/api/project') })
