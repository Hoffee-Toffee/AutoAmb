// The director's forecast for the version playing (Saved, Draft, a variant):
// shares of time, the global curve, highs, cuts. Recomputed as the draft
// changes (debounced), so edits show their effect on share of time.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from './draft'
import { filesOf, useTransport, versionFor } from '../transport/transport'

export interface Forecast {
  from: number; to: number; hours: number; times: number[]; global: number[]
  highs: { start: number; end: number; level: number; cut: boolean }[]
  cuts: { time: number; level: number }[]
  stats: { highsPerHour: number; above15: number; cutsPerHour: number; stingersPerHour: number; lanes: number }
  shares: Record<string, number>
  expected: Record<string, number>
  tags: Record<string, { layer: string; share: number }[]>
}

/** The files of the version playing, as a stable key (changes settle for 600 ms). */
export function useVersionFiles() {
  const label = useTransport((s) => s.version)
  const draft = useDraft((s) => s.draft)
  const now = useMemo(() => JSON.stringify(filesOf(label)), [label, draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const [settled, setSettled] = useState(now)
  useEffect(() => {
    const t = setTimeout(() => setSettled(now), 600)
    return () => clearTimeout(t)
  }, [now])
  return { label, filesKey: settled, pending: settled !== now }
}

// One forecast start for the session (on a 10-minute grid), so results are comparable as you edit.
const FROM = Math.floor(Date.now() / 1000 / 600) * 600

export function useForecast(hours = 24) {
  const { filesKey, pending } = useVersionFiles()
  const seed = useTransport((s) => s.seed)
  const q = useQuery({
    queryKey: ['forecast', filesKey, seed, hours],
    queryFn: async () => api<Forecast>('/api/forecast', { method: 'POST', body: { version: await versionFor(JSON.parse(filesKey)), seed, from: FROM, hours } }),
    placeholderData: (prev) => prev,
    staleTime: Infinity,
  })
  return { ...q, pending: pending || q.isFetching }
}

export const pct = (x: number | undefined | null) => (x == null ? '–' : x >= 0.995 ? '100%' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`)
export { FROM as FORECAST_FROM }
