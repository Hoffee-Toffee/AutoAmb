// Files in the library by path (LIBRARY-SPEC.md): 'nec/roar 01.ogg', relative
// to the library root. Helpers for names, audio URLs and what the server
// knows about each listed file (length, loudness, whether it moved).
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { dropSettings, rekeySettings } from './sets'

export interface FileInfo {
  path: string
  /** On disk at its listed path. */
  exists: boolean
  /** Not at its listed path, but found (by fingerprint) here. */
  movedTo: string | null
  duration: number | null
  loudness: number | null
  /** How many other files in the library are the same sound (npm run duplicates). */
  copies: number
  /** Its copy group, if any. */
  group: number | null
  /** The copy kept when copies are hidden (null: this is the one kept, or it has no copies). */
  copyOf: string | null
}

export const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export const folderOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
/** The URL a library file plays from. */
export const audioUrl = (p: string) => `/audio/${p.split('/').map(encodeURIComponent).join('/')}`

/** Facts about listed files, keyed by path (one request for all of them). */
export function useFileInfo(paths: string[]) {
  const key = [...new Set(paths)].sort()
  return useQuery({
    queryKey: ['lib-info', key],
    enabled: key.length > 0,
    queryFn: () => api<Record<string, FileInfo>>('/api/lib/info', { method: 'POST', body: { paths: key } }),
    staleTime: 30_000,
  })
}

/** Every path the layers list, with the layer/set lists using it. */
export function usersOf(layers: Record<string, { sets?: Record<string, unknown> } | null | undefined>) {
  const out = new Map<string, { layer: string; set: string }[]>()
  for (const [name, l] of Object.entries(layers)) {
    for (const [set, def] of Object.entries(l?.sets ?? {})) {
      for (const p of (def as { files?: string[] }).files ?? []) (out.get(p) ?? out.set(p, []).get(p)!).push({ layer: name, set })
    }
  }
  return out
}

/** Replace moved paths in every layer of a draft (in place): { old: new }. Returns how many lists changed. */
export function applyMoves(draft: Record<string, unknown>, moved: Record<string, string>) {
  let n = 0
  for (const [p, j] of Object.entries(draft)) {
    if (!p.startsWith('layers/') || !j) continue
    for (const def of Object.values((j as { sets?: Record<string, { files?: string[] }> }).sets ?? {})) {
      if (!def.files?.some((f) => moved[f])) continue
      def.files = [...new Set(def.files.map((f) => moved[f] ?? f))]
      rekeySettings(def, moved)
      n++
    }
  }
  return n
}

/** Remove paths from every set of every layer in a draft (in place). Returns how many lists changed. */
export function removeEverywhere(draft: Record<string, unknown>, paths: string[]) {
  let n = 0
  for (const [p, j] of Object.entries(draft)) {
    if (!p.startsWith('layers/') || !j) continue
    for (const def of Object.values((j as { sets?: Record<string, { files?: string[] }> }).sets ?? {})) {
      if (!def.files?.some((f) => paths.includes(f))) continue
      def.files = def.files.filter((f) => !paths.includes(f))
      dropSettings(def, paths)
      n++
    }
  }
  return n
}
