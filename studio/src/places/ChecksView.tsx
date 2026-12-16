// Checks (the redesign plan, step 7): one list of what needs attention in the project, from three sources:
//   setup      the project's and each layer's own checks (on the draft: a change shows at once)
//   measured   automatic warnings from listening to the layer's clips (levels, joins, quiet): with the clip
//   listening  audits: flags not resolved, audits changed since they passed, audits not done
// Each says where it is (layer › set › file) and links there; a measured warning plays its clip, a flag can
// be marked fixed. A layer's readiness (LayerReadiness) counts the same issues.
import { useMemo, useState } from 'react'
import { Anchor, Badge, Button, Checkbox, Group, SegmentedControl, Stack, Table, Text, Tooltip } from '@mantine/core'
import { useQueries } from '@tanstack/react-query'
import { api, useProject } from '../api'
import { useDraft } from '../state/draft'
import { useChecks } from '../state/checks'
import { clipAudio, useAudits, useCheckCounts, useRecordAudit, type Checks } from '../state/audits'
import { layerChecks } from '../model/checks'
import { membersOf } from '../model/sets'
import { useFileInfo } from '../model/library'
import type { LayerJson } from '../model/kinds'
import { playPreview, stopPreview, usePreview } from '../transport/preview'

export type IssueLevel = 'error' | 'warning' | 'listen' | 'note'
export type IssueSource = 'setup' | 'measured' | 'listening'
export interface Issue {
  id: string
  level: IssueLevel
  source: IssueSource
  layer: string | null
  set: string | null
  file: string | null
  text: string
  /** A measured warning's clip: play it. */
  clip?: { kind: string; id: string }
  /** An open audit flag: it can be marked fixed. */
  flag?: { kind: string; i: number }
}

const LEVEL_COLOR: Record<IssueLevel, string> = { error: 'red', warning: 'yellow', listen: 'orange', note: 'gray' }
const LEVEL_TEXT: Record<IssueLevel, string> = { error: 'Error', warning: 'Warning', listen: 'Listen', note: 'Note' }
const SOURCE_TEXT: Record<IssueSource, string> = { setup: 'Setup', measured: 'Measured', listening: 'Listening' }
const RANK: Record<IssueLevel, number> = { error: 0, warning: 1, listen: 2, note: 3 }
const layerOfPath = (p: string) => (p.startsWith('layers/') ? p.slice(7, -5) : null)

/** Every issue in the project, worst first. */
export function useIssues(): { issues: Issue[]; measuring: boolean } {
  const draft = useDraft((s) => s.draft)
  const server = useChecks((s) => s.server)
  const project = useProject()
  const audits = useAudits()
  const counts = useCheckCounts()
  const names = useMemo(() => Object.keys(draft).filter((p) => p.startsWith('layers/') && draft[p]).map((p) => p.slice(7, -5)).sort(), [draft])
  const listed = useMemo(() => names.flatMap((n) => Object.values((draft[`layers/${n}.json`] as LayerJson).sets ?? {}).flatMap((d) => membersOf(d as never))), [names, draft])
  const info = useFileInfo(listed)
  // measured warnings: only for layers whose counts say they have some
  const warned = useMemo(() => Object.entries(counts.data?.counts ?? {}).filter(([, k]) => Object.values(k).some((n) => n > 0)).map(([n]) => n).sort(), [counts.data])
  const warnings = useQueries({
    queries: warned.map((n) => ({
      queryKey: ['audits', 'checks', n],
      queryFn: () => api<Checks>(`/api/audits/checks?layer=${encodeURIComponent(n)}`),
      staleTime: 30_000,
      retry: false,
    })),
  })

  const issues = useMemo(() => {
    const out: Issue[] = []
    const seen = new Set<string>()
    const add = (i: Omit<Issue, 'id'>) => {
      const id = `${i.source}|${i.layer}|${i.set}|${i.file}|${i.text}`
      if (seen.has(id)) return
      seen.add(id)
      out.push({ ...i, id })
    }
    // setup: the project's problems on disk, the server's checks of the draft, the Studio's checks of every layer
    for (const p of (project.data?.problems ?? []) as unknown[]) {
      const msg = typeof p === 'string' ? p : String((p as { message?: string }).message ?? p)
      const file = typeof p === 'string' ? '' : String((p as { file?: string }).file ?? '')
      add({ level: 'error', source: 'setup', layer: layerOfPath(file), set: null, file: null, text: msg })
    }
    for (const c of server) add({ level: c.level === 'note' ? 'note' : c.level, source: 'setup', layer: layerOfPath(c.file), set: c.set ?? null, file: null, text: c.message })
    for (const n of names) {
      for (const c of layerChecks(n, draft[`layers/${n}.json`] as LayerJson, info.data)) {
        add({ level: c.level === 'note' ? 'note' : c.level, source: 'setup', layer: n, set: c.set ?? null, file: null, text: c.message })
      }
    }
    // measured
    warnings.forEach((q, k) => {
      for (const w of q.data?.warnings ?? []) add({ level: 'warning', source: 'measured', layer: warned[k], set: w.set, file: w.file, text: w.text, clip: { kind: w.kind, id: w.clip } })
    })
    // listening
    const kinds = new Map((audits.data?.kinds ?? []).map((k) => [k.id, k.label]))
    for (const [n, list] of Object.entries(audits.data?.layers ?? {})) {
      if (!names.includes(n)) continue
      let todo = 0
      for (const a of list) {
        const label = kinds.get(a.kind) ?? a.kind
        a.flags.forEach((f, i) => {
          if (f.state === 'open') add({ level: 'listen', source: 'listening', layer: n, set: f.set, file: f.file, text: `${label}: ${f.note}`, flag: { kind: a.kind, i } })
        })
        if (a.state === 'changed') add({ level: 'listen', source: 'listening', layer: n, set: null, file: null, text: `${label}: changed since it passed${a.changes.length ? ` (${a.changes.slice(0, 2).join('; ')}${a.changes.length > 2 ? '…' : ''})` : ''}` })
        if (a.state === 'todo') todo++
      }
      if (todo) add({ level: 'note', source: 'listening', layer: n, set: null, file: null, text: `${todo} audit${todo > 1 ? 's' : ''} not done yet` })
    }
    return out.sort((a, b) => RANK[a.level] - RANK[b.level] || (a.layer ?? '').localeCompare(b.layer ?? ''))
    // warnings' data changes without the array identity changing: key on their update times
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.data, server, names, draft, info.data, audits.data, warned, warnings.map((q) => q.dataUpdatedAt).join()])
  return { issues, measuring: Boolean(counts.data?.measuring) || warnings.some((q) => q.isLoading) }
}

/**
 * A layer's readiness, from the same issues: errors, setup warnings and listening to do, by the worst, or ✓.
 * Measured warnings are advice (they never block), so they're named in the tip, not counted.
 */
export function LayerReadiness({ issues, layer }: { issues: Issue[]; layer: string }) {
  const mine = issues.filter((i) => i.layer === layer && i.level !== 'note' && i.source !== 'measured')
  const measured = issues.filter((i) => i.layer === layer && i.source === 'measured').length
  const todo = issues.filter((i) => i.layer === layer && i.source === 'listening' && i.level === 'note').map((i) => ` ${i.text}.`).join('')
  const advice = (measured ? ` ${measured} measured warning${measured > 1 ? 's' : ''} to look at (Soundscape › Checks).` : '') + todo
  if (!mine.length) return <Tooltip label={`Ready.${advice}`} multiline w={260} openDelay={400}><Text size="xs" c="green">✓</Text></Tooltip>
  const worst = mine.reduce((w, i) => (RANK[i.level] < RANK[w] ? i.level : w), 'note' as IssueLevel)
  return (
    <Tooltip label={mine.slice(0, 4).map((i) => i.text).join(' · ') + (mine.length > 4 ? ` · and ${mine.length - 4} more (Soundscape › Checks)` : '') + advice} multiline w={300} openDelay={300}>
      <Badge size="xs" variant="light" color={LEVEL_COLOR[worst]}>{mine.length}</Badge>
    </Tooltip>
  )
}

export function ChecksView({ onOpenLayer }: { onOpenLayer: (n: string, set?: string | null, file?: string | null) => void }) {
  const { issues, measuring } = useIssues()
  const draft = useDraft((s) => s.draft)
  const record = useRecordAudit()
  const playing = usePreview((s) => s.key)
  const [show, setShow] = useState<'all' | IssueSource>('all')
  const [liveOnly, setLiveOnly] = useState(true)
  const [notes, setNotes] = useState(false)
  const live = (n: string | null) => n === null || (draft[`layers/${n}.json`] as { status?: string } | undefined)?.status === 'published'
  const list = issues.filter((i) => (show === 'all' || i.source === show) && (!liveOnly || live(i.layer)) && (notes || i.level !== 'note'))
  const count = (s: IssueSource) => issues.filter((i) => i.source === s && (!liveOnly || live(i.layer)) && (notes || i.level !== 'note')).length

  const playClip = async (i: Issue) => {
    if (!i.clip || !i.layer) return
    const key = `check:${i.id}`
    if (playing === key) return stopPreview()
    const a = await clipAudio(i.layer, i.clip.kind, i.clip.id)
    void playPreview(a.url, { key, label: `${i.layer}: ${i.text}` })
  }

  return (
    <Stack gap="sm">
      <Group gap="sm">
        <SegmentedControl size="xs" value={show} onChange={(v) => setShow(v as typeof show)}
          data={[{ value: 'all', label: 'All' }, ...(['setup', 'measured', 'listening'] as IssueSource[]).map((s) => ({ value: s, label: `${SOURCE_TEXT[s]} ${count(s)}` }))]} />
        <Checkbox size="xs" label="Live layers only" checked={liveOnly} onChange={(e) => setLiveOnly(e.currentTarget.checked)} />
        <Checkbox size="xs" label="Notes too" checked={notes} onChange={(e) => setNotes(e.currentTarget.checked)} />
        {measuring && <Text size="xs" c="dimmed">Measuring…</Text>}
      </Group>
      {!list.length ? (
        <Text size="sm" c="green">Nothing to check{liveOnly ? ' in the live layers' : ''}.</Text>
      ) : (
        <Table fz="xs" striped highlightOnHover>
          <Table.Tbody>
            {list.map((i) => (
              <Table.Tr key={i.id}>
                <Table.Td w={18}>
                  <Tooltip label={`${LEVEL_TEXT[i.level]} · ${SOURCE_TEXT[i.source]}`}>
                    <span aria-label={LEVEL_TEXT[i.level]} style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 9, background: `var(--mantine-color-${LEVEL_COLOR[i.level]}-6)` }} />
                  </Tooltip>
                </Table.Td>
                <Table.Td style={{ minWidth: 200, maxWidth: 260, overflowWrap: 'anywhere' }}>
                  {i.layer ? (
                    <Anchor size="xs" onClick={() => onOpenLayer(i.layer!, i.set, i.file)}>
                      {i.layer}{i.set ? ` › ${i.set}` : ''}{i.file ? ` › ${i.file.split('/').pop()}` : ''}
                    </Anchor>
                  ) : <Text size="xs" c="dimmed">project</Text>}
                </Table.Td>
                <Table.Td>{i.text}</Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap', width: 1 }}>
                  <Group gap={4} wrap="nowrap" justify="flex-end">
                    {i.clip && <Button size="compact-xs" variant={playing === `check:${i.id}` ? 'light' : 'subtle'} onClick={() => void playClip(i)}>{playing === `check:${i.id}` ? '■' : '▶'} Clip</Button>}
                    {i.flag && i.layer && <Button size="compact-xs" variant="default" onClick={() => void record({ layer: i.layer!, kind: i.flag!.kind, flag: { resolve: i.flag!.i, as: 'fixed' } })}>Fixed</Button>}
                    {i.layer && <Button size="compact-xs" variant="light" onClick={() => onOpenLayer(i.layer!, i.set, i.file)}>{i.file ? 'Open file' : i.set ? 'Open set' : 'Open'}</Button>}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  )
}
