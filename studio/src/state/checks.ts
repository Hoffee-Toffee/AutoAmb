// Checks on the draft (STUDIO-SPEC.md section 13), kept in one store so the
// Changes drawer, the inspector and the set cards read the same results.
// The server checks the schema, cross-checks and that the project compiles
// (errors: they block a save); the Studio's own layer checks add warnings and
// notes. Run (debounced) on every change by <ChecksRunner />.
import { useEffect } from 'react'
import { create } from 'zustand'
import { useQueries } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from './draft'
import { layerChecks, type Check } from '../model/checks'
import type { LayerJson } from '../model/kinds'

interface ChecksState { server: Check[]; studio: Check[]; checking: boolean }
export const useChecks = create<ChecksState>(() => ({ server: [], studio: [], checking: false }))

/** All checks for one file, errors first. */
export const checksFor = (s: ChecksState, file: string) =>
  [...s.server, ...s.studio].filter((c) => c.file === file).sort((a, b) => rank(a) - rank(b))
const rank = (c: Check) => (c.level === 'error' ? 0 : c.level === 'warning' ? 1 : 2)

/** Runs the checks for the drafted files and the open layer. */
export function ChecksRunner({ open }: { open: string | null }) {
  const draft = useDraft((s) => s.draft)
  const dirty = useDraft((s) => s.dirty)()
  const layerPaths = [...new Set([...dirty, ...(open ? [`layers/${open}.json`] : [])])].filter((p) => p.startsWith('layers/') && draft[p])
  const folders = [...new Set(layerPaths.map((p) => String((draft[p] as LayerJson).folder ?? '')))].filter(Boolean)
  const listings = useQueries({
    queries: folders.map((f) => ({
      queryKey: ['folder', f],
      queryFn: () => api<{ files: { name: string }[] }>(`/api/folder?folder=${encodeURIComponent(f)}`),
    })),
  })
  const namesOf = new Map(folders.map((f, i) => [f, listings[i]?.data?.files.map((x) => x.name)]))
  const listed = listings.map((l) => l.dataUpdatedAt).join()

  // The Studio's own checks: cheap, run on every change.
  useEffect(() => {
    const studio = layerPaths.flatMap((p) => {
      const json = draft[p] as LayerJson
      return layerChecks(p.slice(7, -5), json, namesOf.get(String(json.folder ?? '')))
    })
    useChecks.setState({ studio })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, layerPaths.join(), listed])

  // The server's: debounced.
  useEffect(() => {
    if (!dirty.length) {
      useChecks.setState({ server: [], checking: false })
      return
    }
    useChecks.setState({ checking: true })
    const files = Object.fromEntries(dirty.map((p) => [p, draft[p] ?? null]))
    let gone = false
    const t = setTimeout(async () => {
      try {
        const r = await api<{ problems: { file: string; message: string }[]; error: string | null }>('/api/check', { method: 'POST', body: { files } })
        if (gone) return
        const server: Check[] = r.problems.map((p) => ({ file: p.file, level: 'error', message: p.message }))
        if (r.error) server.push({ file: 'project', level: 'error', message: `The project doesn't compile: ${r.error}` })
        useChecks.setState({ server, checking: false })
      } catch (err) {
        if (!gone) useChecks.setState({ server: [{ file: 'project', level: 'error', message: `Couldn't check: ${String(err)}` }], checking: false })
      }
    }, 500)
    return () => {
      gone = true
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])
  return null
}
